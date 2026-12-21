package io.github.kobaaiapps.musubi;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProviderInfo;
import android.content.ComponentName;
import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import io.github.kobaaiapps.musubi.core.Feed;
import io.github.kobaaiapps.musubi.core.Plan;

/**
 * 置いてあるウィジェットを全部、今の控えで描き直す（ウィジェットごと＝大きさ・設定・見ている月が違う）。
 * 通信はしない。控えは頁が橋で渡した予定表の写し（Store）。今日・今の時刻は端末の今（Plan.today・Plan.now）＝頁を開かなくても
 * 日付が変わった後・予定が終わった後に正しく描ける（描き直しの時刻は Tick が予約する）。
 */
final class Widgets {
    private Widgets() {}

    static final Class<?>[] PROVIDERS = {WList.class, WToday.class, NextWidget.class, WMonth.class};
    static final int[] KINDS = {Render.LIST, Render.TODAY, Render.NEXT, Render.MONTH};
    static final String[] NAMES = {"予定の一覧", "今日の予定", "次の予定", "月のカレンダー"};

    /** 頁からの受け取りと通知からの追記を、来た順に1本で処理する（Store の書き込みの順番が入れ替わらないように）。 */
    private static final ExecutorService SERIAL = Executors.newSingleThreadExecutor();

    static Feed parse(String s) {
        if (s == null) return null;
        try {
            return Feed.parse(s);
        } catch (RuntimeException ex) {
            return null;
        }
    }

    /** 今描く元: 写し（feed.json）→ 無ければ古い頁の「5件」から作った簡易の写し → 何も無ければ null。 */
    static Feed feed(Context c) {
        Feed f = parse(Store.feed(c));
        if (f != null) return f;
        String items = Store.items(c);
        if (items == null) return null;
        try {
            return Feed.fromItems(items, Plan.today(), ZoneId.systemDefault());
        } catch (RuntimeException ex) {
            return null;
        }
    }

    /** そのウィジェットの種類（Render.LIST など・分からなければ -1）。 */
    static int kindOf(AppWidgetManager m, int id) {
        AppWidgetProviderInfo info = m.getAppWidgetInfo(id);
        if (info == null) return -1;
        for (int i = 0; i < PROVIDERS.length; i++)
            if (info.provider.getClassName().equals(PROVIDERS[i].getName())) return KINDS[i];
        return -1;
    }

    static void updateAll(Context c) {
        refresh(c, null);
    }

    /** 渡された id のウィジェットだけ描き直す（ホーム画面から onUpdate で来た時）。描き直しの予約は置いてある全部を見て組み直す。 */
    static void updateIds(Context c, int[] ids) {
        refresh(c, ids);
    }

    private static void refresh(Context c, int[] only) {
        AppWidgetManager m = AppWidgetManager.getInstance(c);
        Feed f = feed(c);
        LocalDate today = Plan.today();
        LocalTime now = Plan.now();
        int n = 0;
        for (int i = 0; i < PROVIDERS.length; i++) {
            int[] ids = m.getAppWidgetIds(new ComponentName(c, PROVIDERS[i]));
            for (int id : ids) {
                if (only == null || contains(only, id)) draw(c, m, KINDS[i], f, today, now, id);
            }
            n += ids.length;
        }
        Tick.schedule(c, n > 0 ? f : null, n > 0);
    }

    private static boolean contains(int[] a, int v) {
        for (int x : a) if (x == v) return true;
        return false;
    }

    /**
     * 受け口（BroadcastReceiver）で描く仕事を、1本の裏の thread で（頁からの受け取りと来た順に）。主 thread で月の絵を描かない。
     * pr＝goAsync() の返り値（終わったら finish する・null なら何もしない）。
     */
    static void runAsync(android.content.BroadcastReceiver.PendingResult pr, Runnable r) {
        SERIAL.execute(() -> {
            try {
                r.run();
            } catch (RuntimeException ex) {
                android.util.Log.w("Widgets", "async failed", ex);
            } finally {
                if (pr != null) pr.finish();
            }
        });
    }

    /** ↻ の待ち（Refresh）が付ける。頁から新しい写しを受け取って描き直した後に呼ぶ（呼ぶのは裏の thread）。null で外す。 */
    private static volatile Runnable onFeedSaved;

    static void onFeedSaved(Runnable r) {
        onFeedSaved = r;
    }

    /** 1つ描く。1つの描き損ねで残りのウィジェットを止めない・主 thread で落とさない。 */
    private static void draw(Context c, AppWidgetManager m, int kind, Feed f, LocalDate today, LocalTime now, int id) {
        try {
            m.updateAppWidget(id, Render.build(c, kind, f, today, now, id, m.getAppWidgetOptions(id)));
            if (kind == Render.LIST || kind == Render.TODAY) m.notifyAppWidgetViewDataChanged(id, R.id.list);
        } catch (RuntimeException ex) {
            android.util.Log.w("Widgets", "draw " + id + " failed", ex);
        }
    }

    /** 1つだけ描き直す（設定を変えた時・月を送った時・置いた直後）。 */
    static void update(Context c, int id) {
        AppWidgetManager m = AppWidgetManager.getInstance(c);
        int kind = kindOf(m, id);
        if (kind < 0) return;
        draw(c, m, kind, feed(c), Plan.today(), Plan.now(), id);
    }

    // ---- 頁・通知から

    /**
     * 頁からの {type:'widget', v:2, items, feed?, at} を置いて描き直す（1本の裏の thread で・来た順に）。
     * 写し（feed）が無い・読めない時は前の写しを残す（古い頁の「5件」では上書きしない）。写しがあれば5件の控えは要らないが、前の写しが無い時のために置く。
     */
    static void saveAsync(Context c, String message) {
        Context app = c.getApplicationContext();
        SERIAL.execute(() -> {
            try {
                save(app, message);
            } catch (RuntimeException ex) {
                android.util.Log.w("Widgets", "save failed", ex);
            }
        });
    }

    static boolean save(Context c, String message) {
        try {
            JSONObject in = new JSONObject(message);
            JSONObject feed = in.optJSONObject("feed");
            boolean fed = false;
            if (feed != null && feed.optInt("v", 1) == 1) {
                String text = feed.toString();
                Feed.parse(text);                       // 読めない写しは置かない（前の写しを残す）
                Store.saveFeed(c, text);
                fed = true;
            }
            JSONArray items = in.optJSONArray("items");
            if (items != null) Store.saveItems(c, items.toString());
            updateAll(c);
            Runnable r = onFeedSaved;
            if (fed && r != null) r.run();              // ↻ を待っている Refresh へ（写しを受け取った時刻が進んだ）
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * アプリが閉じている間に家族の変更が届いた時（Chrome が通知をこのアプリへ委任して FamilyDelegation が呼ばれた時）、
     * 通知（題＝追加／変更／削除・本文＝「題\n12月16日(水) 22:32〜23:32」・tag＝'ev-{予定の id}'）から控えの予定を足す・直す・消して描き直す。
     * 直した予定のリマインダーも取り下げる（消した予定・日や時刻が変わった予定の分）。頁を次に開けば頁の写しで置き換わる。読めない本文は何もしない。
     * action＝NoticeEdit.actionOf・platformTag＝Chrome が渡す tag（NoticeEdit.eventIdOf で予定の id を読む）。
     */
    static void applyNotification(Context c, String action, String platformTag, CharSequence text) {
        Context app = c.getApplicationContext();
        SERIAL.execute(() -> {
            try {
                String[] parsed = NoticeText.parse(text, System.currentTimeMillis(), ZoneId.systemDefault());
                if (parsed == null) return;
                java.time.ZonedDateTime z = java.time.Instant.parse(parsed[1]).atZone(ZoneId.systemDefault());
                String time = z.toLocalTime().equals(LocalTime.MIDNIGHT) ? null : String.format("%02d:%02d", z.getHour(), z.getMinute());
                java.util.List<String> drop = Store.applyNotice(app, action, io.github.kobaaiapps.musubi.core.NoticeEdit.eventIdOf(platformTag), parsed[0], z.toLocalDate(), time);
                if (drop == null) return;
                for (String prefix : drop) Alarms.dropByPrefix(app, prefix);
                updateAll(app);
            } catch (RuntimeException ex) {
                android.util.Log.w("Widgets", "notice failed", ex);
            }
        });
    }
}
