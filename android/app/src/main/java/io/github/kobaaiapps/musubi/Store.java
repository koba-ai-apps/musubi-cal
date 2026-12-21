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

import io.github.kobaaiapps.musubi.core.NoticeEdit;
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
     * 写し（feed.json）がある時は、それを頁から受け取った時刻（Widgets.feed が写しを先に使うのと同じ）。通知から直した時（applyNotice）や、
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
     * 通知（頁を閉じている間に家族の変更が届いた時）から、今の控えを直す: 追加＝足す・変更＝同じ予定を新しい題・日・時刻に・削除＝消す（core/NoticeEdit が決める）。
     * 写し（feed.json）があればその events を、無ければ5件の控え（id が無い＝題と開始で当てる）を直す。頁を次に開けば頁の写しで置き換わる。
     * date＝端末の日付・time＝"HH:MM"（終日は null）・id＝通知の tag の予定の id（読めなければ null）。
     * 戻り値: 何か直した時は、リマインダーを取り下げる予定の鍵の頭の一覧（消した予定・日や時刻が変わった予定・Alarms.dropByPrefix へ）。何も直さなければ null。
     */
    static java.util.List<String> applyNotice(Context c, String action, String id, String title, java.time.LocalDate date, String time) {
        synchronized (LOCK) {
            try {
                File ff = new File(c.getFilesDir(), FEED);
                String cur = read(ff);
                if (cur != null) {
                    JSONObject f = new JSONObject(cur);
                    JSONArray evs = f.optJSONArray("events");
                    if (evs == null) evs = new JSONArray();
                    java.util.List<NoticeEdit.Row> rows = new java.util.ArrayList<>();
                    for (int i = 0; i < evs.length(); i++) {
                        JSONObject e = evs.optJSONObject(i);
                        java.time.LocalDate d = null;
                        try { d = e == null ? null : java.time.LocalDate.parse(e.optString("date")); } catch (RuntimeException ignored) { /* 読めない行は当てない */ }
                        rows.add(new NoticeEdit.Row(e == null ? "" : e.optString("id"), e == null ? "" : e.optString("title"),
                                d == null ? java.time.LocalDate.MIN : d, e == null || !e.has("start_time") ? null : e.optString("start_time")));
                    }
                    java.util.List<NoticeEdit.Op> ops = NoticeEdit.decide(rows, action, id, title, date, time);
                    if (ops.isEmpty()) return null;
                    java.util.List<String> drop = new java.util.ArrayList<>();
                    java.util.List<Integer> remove = new java.util.ArrayList<>();
                    for (NoticeEdit.Op op : ops) {
                        if (op.remove) { remove.add(op.index); drop.add(NoticeEdit.alarmKeyPrefix(op.id)); continue; }
                        if (op.index < 0) {
                            JSONObject add = new JSONObject().put("id", op.id).put("title", op.title).put("date", op.date.toString())
                                    .put("end_date", op.date.toString()).put("members", new JSONArray());
                            if (op.time != null) add.put("start_time", op.time);
                            evs.put(add);
                            continue;
                        }
                        JSONObject e = evs.getJSONObject(op.index);
                        java.time.LocalDate old = rows.get(op.index).date, oldEnd = old;
                        try { oldEnd = java.time.LocalDate.parse(e.optString("end_date", old.toString())); } catch (RuntimeException ignored) { /* 長さは 0 日 */ }
                        long span = Math.max(0, java.time.temporal.ChronoUnit.DAYS.between(old, oldEnd));
                        boolean moved = !op.date.equals(old) || (op.time == null ? e.has("start_time") : !op.time.equals(e.optString("start_time", null)));
                        e.put("title", op.title).put("date", op.date.toString()).put("end_date", op.date.plusDays(span).toString());
                        if (op.time == null) e.remove("start_time"); else e.put("start_time", op.time);
                        if (moved) { e.remove("end_time"); drop.add(NoticeEdit.alarmKeyPrefix(op.id)); }
                    }
                    remove.sort(java.util.Collections.reverseOrder());
                    for (int i : remove) evs.remove(i);
                    f.put("events", evs);
                    write(c, FEED, f.toString());
                    return drop;
                }
                // 写しがまだ無い（頁を一度も開いていない・前の版から入れ替えた直後）: 5件の控え（id が無い＝題と開始で当てる）
                String old = items(c);
                JSONArray items = old == null ? new JSONArray() : new JSONArray(old);
                java.util.List<NoticeEdit.Row> rows = new java.util.ArrayList<>();
                for (int i = 0; i < items.length(); i++) {
                    JSONObject e = items.optJSONObject(i);
                    java.time.ZonedDateTime z = null;
                    try { z = e == null ? null : java.time.Instant.parse(e.optString("start")).atZone(java.time.ZoneId.systemDefault()); } catch (RuntimeException ignored) { /* 当てない */ }
                    String t = z == null || z.toLocalTime().equals(java.time.LocalTime.MIDNIGHT) ? null : String.format("%02d:%02d", z.getHour(), z.getMinute());
                    rows.add(new NoticeEdit.Row("", e == null ? "" : e.optString("title"), z == null ? java.time.LocalDate.MIN : z.toLocalDate(), t));
                }
                java.util.List<NoticeEdit.Op> ops = NoticeEdit.decide(rows, action, null, title, date, time);
                if (ops.isEmpty()) return null;
                java.util.List<Integer> remove = new java.util.ArrayList<>();
                for (NoticeEdit.Op op : ops) {
                    if (op.remove) { remove.add(op.index); continue; }
                    if (op.index >= 0) continue;
                    String start = (op.time == null ? op.date.atStartOfDay() : op.date.atTime(java.time.LocalTime.parse(op.time)))
                            .atZone(java.time.ZoneId.systemDefault()).toInstant().toString();
                    items.put(new JSONObject().put("title", op.title).put("start", start));
                }
                remove.sort(java.util.Collections.reverseOrder());
                for (int i : remove) items.remove(i);
                write(c, ITEMS, items.toString());
                return new java.util.ArrayList<>();
            } catch (JSONException | IOException | RuntimeException e) {
                return null;        // 本文の形・控えが読めない時は直さない（頁を開いた時に直る）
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
