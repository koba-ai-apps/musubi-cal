package io.github.kobaaiapps.musubi;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;

import io.github.kobaaiapps.musubi.core.Opts;

/**
 * ウィジェットが描く元の控え。頁が橋で渡した予定表の写し（feed.json）と、前の版の頁が渡す「今から先の5件」（items.json）、
 * ウィジェットごとの設定と月送りの控え。どれもこのアプリの中だけ（機種変更の写しからも除く＝res/xml/backup_rules.xml・自分だけの予定が入るため）。
 *
 * 書き込みは1つの鍵（LOCK）の中で、一時ファイルへ書いてから名前を替える（途中で切れた JSON を読ませない）。
 * 頁からの写し（Bridge）と、通知から1件足す（FamilyDelegation）は別の thread から同時に来うる。
 * 完全な写し（feed.json）は、写しを持たない古い頁の「5件」（items.json）では上書きしない＝別のファイルに置き、feed.json が無い時だけ読む。
 */
final class Store {
    private Store() {}

    private static final Object LOCK = new Object();
    private static final String KEY_FEED_AT = "feed_at", KEY_ITEMS_AT = "items_at";
    private static final String FEED = "feed.json", ITEMS = "items.json";
    /** 前の版（次の予定だけのウィジェット）が「今から先の5件」を置いていた控え。更新直後も前の予定で描くために読む。 */
    private static final String LEGACY_PREFS = "widget", LEGACY_ITEMS = "items", LEGACY_SAVED = "savedAt";

    private static SharedPreferences p(Context c) {
        return c.getSharedPreferences("widget_opts", Context.MODE_PRIVATE);
    }

    // ---- 予定表の写し

    /** 頁の写し（Feed.parse が読める JSON）を置く。頁から受け取った時刻も覚える（頭の時刻・通知から足した時は進めない）。 */
    static void saveFeed(Context c, String json) throws IOException {
        synchronized (LOCK) {
            write(c, FEED, json);
            p(c).edit().putLong(KEY_FEED_AT, System.currentTimeMillis()).commit();
        }
    }

    static String feed(Context c) {
        synchronized (LOCK) { return read(new File(c.getFilesDir(), FEED)); }
    }

    /** 古い頁の「5件」（JSON の配列）を置く。 */
    static void saveItems(Context c, String json) throws IOException {
        synchronized (LOCK) {
            write(c, ITEMS, json);
            p(c).edit().putLong(KEY_ITEMS_AT, System.currentTimeMillis()).commit();
        }
    }

    /** 5件の控え: items.json か、無ければ前の版の控え（SharedPreferences "widget"）。 */
    static String items(Context c) {
        synchronized (LOCK) {
            String s = read(new File(c.getFilesDir(), ITEMS));
            return s != null ? s : c.getSharedPreferences(LEGACY_PREFS, Context.MODE_PRIVATE).getString(LEGACY_ITEMS, null);
        }
    }

    /**
     * 頭に出す時刻＝描いている控えを最後に頁から受け取った時（ミリ秒・0＝まだ）。
     * 写し（feed.json）がある時は、それを頁から受け取った時刻（Widgets.feed が写しを先に使うのと同じ）。通知から1件足した時（addEvent）や、
     * 写しを作れない間に古い頁の「5件」だけが新しく来た時は進めない＝写しが古ければ頭の時刻も古いまま（古いと分かる）。
     * 写しが無い時は5件の控え（前の版の控えを含む）を受け取った時。
     */
    static long receivedAt(Context c) {
        synchronized (LOCK) {
            if (new File(c.getFilesDir(), FEED).isFile()) return p(c).getLong(KEY_FEED_AT, 0);
            if (new File(c.getFilesDir(), ITEMS).isFile()) return p(c).getLong(KEY_ITEMS_AT, 0);
            return c.getSharedPreferences(LEGACY_PREFS, Context.MODE_PRIVATE).getLong(LEGACY_SAVED, 0);
        }
    }

    /**
     * 通知の本文から読んだ予定を1件、今の控えへ足す（頁を閉じている間に家族の変更が届いた時）。同じ題・同じ日・同じ開始は足さない。
     * 写し（feed.json）があればその events へ、無ければ5件の控えへ。足したら true。頁を次に開けば頁の写しで置き換わる。
     * date＝端末の日付・time＝"HH:MM"（終日は null）。
     */
    static boolean addEvent(Context c, String title, java.time.LocalDate date, String time) {
        synchronized (LOCK) {
            try {
                File ff = new File(c.getFilesDir(), FEED);
                String cur = read(ff);
                if (cur != null) {
                    JSONObject f = new JSONObject(cur);
                    JSONArray evs = f.optJSONArray("events");
                    if (evs == null) evs = new JSONArray();
                    for (int i = 0; i < evs.length(); i++) {
                        JSONObject e = evs.optJSONObject(i);
                        if (e != null && title.equals(e.optString("title")) && date.toString().equals(e.optString("date"))
                                && (time == null ? !e.has("start_time") : time.equals(e.optString("start_time")))) return false;
                    }
                    JSONObject add = new JSONObject().put("id", "note~" + date + "~" + time + "~" + title.hashCode())
                            .put("title", title).put("date", date.toString()).put("end_date", date.toString())
                            .put("members", new JSONArray());
                    if (time != null) add.put("start_time", time);
                    evs.put(add);
                    f.put("events", evs);
                    write(c, FEED, f.toString());
                    return true;
                }
                // 写しがまだ無い（頁を一度も開いていない・前の版から入れ替えた直後）: 5件の控えへ
                String old = items(c);
                JSONArray items = old == null ? new JSONArray() : new JSONArray(old);
                String start = (time == null ? date.atStartOfDay() : date.atTime(java.time.LocalTime.parse(time)))
                        .atZone(java.time.ZoneId.systemDefault()).toInstant().toString();
                for (int i = 0; i < items.length(); i++) {
                    JSONObject e = items.optJSONObject(i);
                    if (e != null && title.equals(e.optString("title")) && start.equals(e.optString("start"))) return false;
                }
                items.put(new JSONObject().put("title", title).put("start", start));
                write(c, ITEMS, items.toString());
                return true;
            } catch (JSONException | IOException | RuntimeException e) {
                return false;       // 本文の形・控えが読めない時は足さない（頁を開いた時に直る）
            }
        }
    }

    // ---- ウィジェットごとの設定・月送り

    static Opts opts(Context c, int id) {
        return Opts.load(p(c).getString("w." + id, null));
    }

    /** 保存はその場で書く（commit）＝すぐ後の描き直しが必ず新しい設定を読む。 */
    static void setOpts(Context c, int id, Opts o) {
        p(c).edit().putString("w." + id, o.save()).commit();
    }

    /** 月の暦の見ている月（core/Month.saveView の形）。 */
    static String monthView(Context c, int id) { return p(c).getString("mo." + id, null); }

    static void setMonthView(Context c, int id, String v) { p(c).edit().putString("mo." + id, v).commit(); }

    static void forget(Context c, int id) {
        p(c).edit().remove("w." + id).remove("mo." + id).apply();
    }

    // ---- ファイル

    private static String read(File f) {
        try {
            return f.isFile() ? new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8) : null;
        } catch (IOException ex) {
            return null;
        }
    }

    /** 一時ファイルへ書いて同期し、名前を替える（途中で止まっても前の控えか新しい控えのどちらかが残る）。 */
    private static void write(Context c, String name, String text) throws IOException {
        File dir = c.getFilesDir();
        File tmp = new File(dir, name + ".tmp");
        try (FileOutputStream o = new FileOutputStream(tmp)) {
            o.write(text.getBytes(StandardCharsets.UTF_8));
            o.getFD().sync();
        }
        File to = new File(dir, name);
        try {
            Files.move(tmp.toPath(), to.toPath(), StandardCopyOption.ATOMIC_MOVE);
        } catch (AtomicMoveNotSupportedException ex) {
            Files.move(tmp.toPath(), to.toPath(), StandardCopyOption.REPLACE_EXISTING);
        }
    }
}
