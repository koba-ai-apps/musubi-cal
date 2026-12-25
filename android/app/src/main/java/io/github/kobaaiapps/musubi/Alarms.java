package io.github.kobaaiapps.musubi;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Iterator;

/**
 * 予定のリマインダー（版5）。頁が橋で送ってきた「今から先のリマインダーの一覧」を SharedPreferences に持ち、
 * 一番早い1つだけを AlarmManager に予約する。鳴ったら（AlarmReceiver）時刻の来た分の通知を出し、次の1つを予約し直す。
 * 端末の再起動・アプリの入れ替えで予約は消えるので、BootReceiver が保存した一覧から予約し直す。
 *
 * 頁からの形: {type:'alarms', items:[{key, at（ミリ秒）, title, text}], at}。一覧は毎回まるごと置き換える（頁の一覧が正）。
 * 頁が閉じている間に家族が予定を変えても、この一覧は次に頁を開くまで変わらない（頁が開いた時に送り直す）。
 *
 * 正確な時刻の許可（minSdk 30・targetSdk 34）:
 *  - Android 11（30）… 許可は要らない。setExactAndAllowWhileIdle
 *  - Android 12・12L（31・32）… SCHEDULE_EXACT_ALARM（maxSdkVersion 32・入れた時に許可済み。設定で切られうる）
 *  - Android 13 以上（33〜）… USE_EXACT_ALARM（予定表のアプリに認められた許可・入れた時に許可済みで、利用者は切れない）
 *  - それでも canScheduleExactAlarms() が false・SecurityException の時は、正確でない setAndAllowWhileIdle に落とす（数分遅れうるが鳴る）
 * 頁と同じく、秘密は記録しない（題と日時の文字だけ）。
 */
final class Alarms {
    private static final String PREFS = "alarms";
    private static final String KEY_ITEMS = "items";
    private static final String KEY_FIRED = "fired";
    static final String ACTION_RING = "io.github.kobaaiapps.musubi.action.RING";
    private static final String CHANNEL = "reminders";
    private static final String TAG = "remind";
    /** 1 回に持つ件数の上限（頁は 30 日・この件数まで送る。AlarmManager に予約するのは次の1つだけ） */
    private static final int MAX_ITEMS = 500;
    /** 鳴らす時に「時刻が来た」とみなす前倒し（AlarmManager の小さな早まりを拾う） */
    private static final long EARLY_MS = 30_000;
    /** 電源が切れていた等で過ぎてしまった知らせを、遅れて出す上限（これより古い物は出さずに捨てる） */
    private static final long LATE_MS = 6 * 3600_000L;
    /** 鳴らした印を覚えておく長さ（頁が同じ知らせを送り直しても二重に鳴らさない） */
    private static final long FIRED_KEEP_MS = 3 * 24 * 3600_000L;

    private Alarms() {}

    /** 頁からの {type:'alarms', items:[...]} を保存して予約し直す。主スレッドで呼ぶ。 */
    static boolean save(Context ctx, String message) {
        try {
            JSONArray in = new JSONObject(message).optJSONArray("items");
            if (in == null) in = new JSONArray();
            SharedPreferences sp = prefs(ctx);
            JSONObject fired = new JSONObject(sp.getString(KEY_FIRED, "{}"));
            JSONArray keep = new JSONArray();
            for (int i = 0; i < in.length() && keep.length() < MAX_ITEMS; i++) {
                JSONObject it = in.optJSONObject(i);
                if (it == null) continue;
                String key = it.optString("key", "");
                long at = it.optLong("at", 0);
                if (key.isEmpty() || at <= 0 || fired.has(key)) continue;
                keep.put(new JSONObject().put("key", key).put("at", at)
                        .put("title", it.optString("title", "")).put("text", it.optString("text", "")));
            }
            sp.edit().putString(KEY_ITEMS, keep.toString()).apply();
            schedule(ctx);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /** 通知で知った変更・削除の予定のリマインダーを取り下げる（key の頭が prefix の物を一覧から外して予約し直す）。頁を次に開けば頁の一覧が正。 */
    static void dropByPrefix(Context ctx, String prefix) {
        try {
            SharedPreferences sp = prefs(ctx);
            JSONArray items = new JSONArray(sp.getString(KEY_ITEMS, "[]"));
            JSONArray keep = new JSONArray();
            for (int i = 0; i < items.length(); i++) {
                JSONObject it = items.optJSONObject(i);
                if (it != null && !it.optString("key", "").startsWith(prefix)) keep.put(it);
            }
            if (keep.length() == items.length()) return;
            sp.edit().putString(KEY_ITEMS, keep.toString()).apply();
            schedule(ctx);
        } catch (Exception ignored) {
            // 一覧が読めない時は何もしない（頁を開いた時に直る）
        }
    }

    /** 保存した一覧から、まだ鳴らしていない一番早い1つを予約する（無ければ予約を消す）。 */
    static void schedule(Context ctx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        PendingIntent pi = ringIntent(ctx);
        long next = Long.MAX_VALUE;
        try {
            JSONArray items = new JSONArray(prefs(ctx).getString(KEY_ITEMS, "[]"));
            for (int i = 0; i < items.length(); i++) next = Math.min(next, items.getJSONObject(i).optLong("at", Long.MAX_VALUE));
        } catch (Exception e) {
            next = Long.MAX_VALUE;
        }
        am.cancel(pi);
        if (next == Long.MAX_VALUE) return;
        long at = Math.max(next, System.currentTimeMillis() + 1000);
        boolean exact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms();
        if (exact) {
            try {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
                return;
            } catch (SecurityException ignored) {
                // 許可が切られていた: 下の正確でない予約に落とす
            }
        }
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
    }

    /** 予約の時刻が来た（AlarmReceiver から）。時刻の来た分を通知して一覧から外し、次を予約する。 */
    static void ring(Context ctx) {
        long now = System.currentTimeMillis();
        SharedPreferences sp = prefs(ctx);
        try {
            JSONArray items = new JSONArray(sp.getString(KEY_ITEMS, "[]"));
            JSONObject fired = new JSONObject(sp.getString(KEY_FIRED, "{}"));
            JSONArray rest = new JSONArray();
            for (int i = 0; i < items.length(); i++) {
                JSONObject it = items.getJSONObject(i);
                long at = it.optLong("at", 0);
                String key = it.optString("key", "");
                if (at > now + EARLY_MS) { rest.put(it); continue; }
                if (fired.has(key)) continue;
                fired.put(key, at);
                if (at >= now - LATE_MS) show(ctx, key, it.optString("title", ""), it.optString("text", ""), at);
            }
            // 古い印は捨てる
            for (Iterator<String> k = fired.keys(); k.hasNext(); ) {
                if (fired.optLong(k.next(), 0) < now - FIRED_KEEP_MS) k.remove();
            }
            sp.edit().putString(KEY_ITEMS, rest.toString()).putString(KEY_FIRED, fired.toString()).apply();
        } catch (Exception ignored) {
            // 保存の形が壊れていた: 次に頁が送ってきた一覧で直る
        }
        schedule(ctx);
    }

    private static void show(Context ctx, String key, String title, String text, long at) {
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return;
        if (nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, ctx.getString(R.string.remind_channel), NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription(ctx.getString(R.string.remind_channel_description));
            nm.createNotificationChannel(ch);
        }
        if (!nm.areNotificationsEnabled()) return;
        int id = key.hashCode();
        PendingIntent open = PendingIntent.getActivity(ctx, id, new Intent(ctx, Main.class),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification n = new Notification.Builder(ctx, CHANNEL)
                .setSmallIcon(R.drawable.ic_notify)
                .setContentTitle(title.isEmpty() ? "（タイトルなし）" : title)
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setCategory(Notification.CATEGORY_REMINDER)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setPublicVersion(publicVersion(ctx, CHANNEL))
                .setWhen(at)
                .setShowWhen(true)
                .setAutoCancel(true)
                .setContentIntent(open)
                .build();
        nm.notify(TAG, id, n);
    }

    /** ロック画面で内容を隠す設定の時に出る、題の無い版。 */
    static Notification publicVersion(Context ctx, String channel) {
        return new Notification.Builder(ctx, channel)
                .setSmallIcon(R.drawable.ic_notify)
                .setContentTitle(ctx.getString(R.string.app_name))
                .setContentText("新しいお知らせがあります")
                .build();
    }

    private static PendingIntent ringIntent(Context ctx) {
        Intent i = new Intent(ctx, AlarmReceiver.class).setAction(ACTION_RING);
        return PendingIntent.getBroadcast(ctx, 0, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }
}
