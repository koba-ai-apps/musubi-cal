package io.github.kobaaiapps.musubi;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.SystemClock;

import io.github.kobaaiapps.musubi.core.BackupRule;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.function.BooleanSupplier;

/**
 * Android の自動バックアップ（SAF の保存先 URI と、頁からの分割受け取り・BackupJob の受け渡し）。
 * 控えは SharedPreferences（uri・name・at・failedAt・前に書けた件数 count とハッシュ hash）。一時ファイルは files/backup/ の中だけ。
 * 書いた後は読み返して照らす。失敗したら ready.json を残し、間をあけて再試行する（回数は BackupRule）。
 * 通知は出さない。Bridge.note に予定の中身・uri は書かない。
 */
final class Backup {
    private static final String PREFS = "backup";
    private static final String KEY_URI = "uri";
    private static final String KEY_NAME = "name";
    private static final String KEY_AT = "at";
    private static final String KEY_FAILED_AT = "failedAt";
    private static final String KEY_COUNT = "count";
    private static final String KEY_HASH = "hash";
    private static final String KEY_READY_AUTO = "readyAuto";
    private static final String KEY_READY_HASH = "readyHash";
    private static final String KEY_TRIES = "tries";

    private static final String DIR = "backup";
    private static final String PART_FILE = "part.tmp";
    private static final String READY_FILE = "ready.json";

    static final int MAX_BYTES = 16 * 1024 * 1024;
    static final int MIN_BYTES = 20;
    private static final int MAX_CHUNKS = 4096;
    private static final long KEY_TTL_MS = 5 * 60_000L;
    private static final int MAX_KEYS = 4;

    private static final Object LOCK = new Object();
    private static final SecureRandom RNG = new SecureRandom();
    private static final List<PickKey> KEYS = new ArrayList<>();

    private static String uploadId;
    private static int uploadNext;
    private static int uploadTotal;
    private static long uploadBytes;
    private static int readyGen;
    private static boolean jobQueued;
    private static boolean jobRunning;
    private static long retryDelayMs;

    private static final class PickKey {
        final String key;
        final long until;

        PickKey(String key, long until) {
            this.key = key;
            this.until = until;
        }
    }

    private Backup() {}

    static boolean isBackupType(String type) {
        return "backup-state".equals(type) || "backup-key".equals(type)
                || "backup".equals(type) || "backup-off".equals(type);
    }

    /** Relay.java から裏スレッドで呼ばれる。返す JSON 文字列（返す物が無ければ null）。 */
    static String handle(Context ctx, String type, JSONObject in) {
        Context app = ctx.getApplicationContext();
        if ("backup-state".equals(type)) return stateJson(app);
        if ("backup-key".equals(type)) return keyJson();
        if ("backup-off".equals(type)) return turnOff(app);
        if ("backup".equals(type)) return receiveChunk(app, in);
        return null;
    }

    /** 今の状態を JSON で返す。 */
    static String stateJson(Context ctx) {
        Context app = ctx.getApplicationContext();
        synchronized (LOCK) {
            return stateJsonLocked(app);
        }
    }

    /** 橋が開いていれば今の状態を頁へ送る。 */
    static void pushState(Context ctx) {
        Bridge.I.post(stateJson(ctx));
    }

    private static String stateJsonLocked(Context app) {
        SharedPreferences sp = prefs(app);
        String uri = sp.getString(KEY_URI, "");
        boolean on = uri != null && !uri.isEmpty();
        try {
            return new JSONObject()
                    .put("type", "backup-state")
                    .put("on", on)
                    .put("name", on ? sp.getString(KEY_NAME, "") : "")
                    .put("at", on ? sp.getLong(KEY_AT, 0L) : 0L)
                    .put("failedAt", on ? sp.getLong(KEY_FAILED_AT, 0L) : 0L)
                    .put("count", on ? sp.getInt(KEY_COUNT, 0) : 0)
                    .put("hash", on ? sp.getString(KEY_HASH, "") : "")
                    .put("busy", on && (jobQueued || jobRunning))
                    .toString();
        } catch (JSONException e) {
            return "{\"type\":\"backup-state\",\"on\":false,\"name\":\"\",\"at\":0,\"failedAt\":0,\"busy\":false}";
        }
    }

    /** ファイル選択を開くための使い捨て番号（16 バイトの 16 進・5 分・1 回有効）を発行する。 */
    private static String keyJson() {
        String k = issueKey();
        try {
            return new JSONObject().put("type", "backup-key").put("key", k).toString();
        } catch (JSONException e) {
            return null;
        }
    }

    private static String issueKey() {
        byte[] b = new byte[16];
        RNG.nextBytes(b);
        StringBuilder sb = new StringBuilder(32);
        for (byte v : b) sb.append(String.format(Locale.ROOT, "%02x", v & 0xff));
        String k = sb.toString();
        long until = SystemClock.elapsedRealtime() + KEY_TTL_MS;
        synchronized (LOCK) {
            pruneKeysLocked();
            while (KEYS.size() >= MAX_KEYS) KEYS.remove(0);
            KEYS.add(new PickKey(k, until));
        }
        return k;
    }

    /** BackupPick が受けた番号 k を確かめ、合っていれば 1 回限りで消費する。 */
    static boolean consumeKey(String candidate) {
        if (candidate == null || candidate.length() != 32) return false;
        byte[] cand = candidate.toLowerCase(Locale.ROOT).getBytes(StandardCharsets.UTF_8);
        synchronized (LOCK) {
            pruneKeysLocked();
            for (Iterator<PickKey> it = KEYS.iterator(); it.hasNext(); ) {
                PickKey pk = it.next();
                if (MessageDigest.isEqual(pk.key.getBytes(StandardCharsets.UTF_8), cand)) {
                    it.remove();
                    return true;
                }
            }
            return false;
        }
    }

    private static void pruneKeysLocked() {
        long now = SystemClock.elapsedRealtime();
        for (Iterator<PickKey> it = KEYS.iterator(); it.hasNext(); ) {
            if (now > it.next().until) it.remove();
        }
    }

    /** BackupPick で選んだ保存先を覚える。前の uri と違う時だけ前の許しを返す。 */
    static void setTarget(Context ctx, Uri uri, String name) {
        Context app = ctx.getApplicationContext();
        String nextUri = uri.toString();
        String cleanName = (name == null || name.trim().isEmpty()) ? "musubi-backup.json" : name.trim();
        String oldUri;
        synchronized (LOCK) {
            SharedPreferences sp = prefs(app);
            oldUri = sp.getString(KEY_URI, "");
            boolean same = nextUri.equals(oldUri);
            SharedPreferences.Editor ed = sp.edit()
                    .putString(KEY_URI, nextUri)
                    .putString(KEY_NAME, cleanName)
                    .putLong(KEY_FAILED_AT, 0L);
            if (!same) {
                // 別のファイル: 前の控えの件数と、前の保存先へ書けなかった中身は持ち越さない
                ed.putLong(KEY_AT, 0L).remove(KEY_COUNT).remove(KEY_HASH).remove(KEY_TRIES);
                readyFile(app).delete();
                retryDelayMs = 0;
            }
            ed.commit();
        }
        if (oldUri != null && !oldUri.isEmpty() && !oldUri.equals(nextUri)) {
            releasePermission(app, oldUri);
        }
        Bridge.note("Backup: 保存先を設定した");
        pushState(app);
    }

    /** 自動バックアップをやめる（保存先のファイル自体は消さず、許しだけ返す）。 */
    private static String turnOff(Context app) {
        String oldUri;
        String state;
        synchronized (LOCK) {
            SharedPreferences sp = prefs(app);
            oldUri = sp.getString(KEY_URI, "");
            sp.edit().clear().commit();
            resetUploadLocked(app);
            readyFile(app).delete();
            jobQueued = false;
            retryDelayMs = 0;
            state = stateJsonLocked(app);
        }
        BackupJob.cancel(app);
        if (oldUri != null && !oldUri.isEmpty()) {
            releasePermission(app, oldUri);
        }
        Bridge.note("Backup: 自動バックアップを止めた");
        return state;
    }

    private static void releasePermission(Context app, String uriStr) {
        if (uriStr == null || uriStr.isEmpty()) return;
        Uri u = Uri.parse(uriStr);
        int all = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
        try {
            app.getContentResolver().releasePersistableUriPermission(u, all);
            return;
        } catch (RuntimeException ignored) {
            // 読み書きの片方だけ持つ提供元では個別に返す
        }
        for (int flag : new int[]{Intent.FLAG_GRANT_WRITE_URI_PERMISSION, Intent.FLAG_GRANT_READ_URI_PERMISSION}) {
            try {
                app.getContentResolver().releasePersistableUriPermission(u, flag);
            } catch (RuntimeException ignored) {
                // 既に返却済み・権限切れ
            }
        }
    }

    /** 頁から分割で届く書き出し JSON を files/backup/ の一時ファイルへ順に足し、そろったら BackupJob を予約する。 */
    private static String receiveChunk(Context app, JSONObject in) {
        String id = in.optString("id", "");
        int i = in.optInt("i", -1);
        int n = in.optInt("n", -1);
        Object rawData = in.opt("data");
        String data = rawData instanceof String ? (String) rawData : null;

        boolean needSchedule = false;
        String uri;
        synchronized (LOCK) {
            uri = prefs(app).getString(KEY_URI, "");
            if (uri == null || uri.isEmpty()) {
                resetUploadLocked(app);
                return stateJsonLocked(app);
            }
            if (id.isEmpty() || id.length() > 128 || n < 1 || n > MAX_CHUNKS || i < 0 || i >= n || data == null) {
                resetUploadLocked(app);
                return null;
            }
            File dir = backupDir(app);
            if (!dir.isDirectory() && !dir.mkdirs()) {
                resetUploadLocked(app);
                markFailureLocked(app, uri);
                return stateJsonLocked(app);
            }
            File part = new File(dir, PART_FILE);
            if (i == 0) {
                part.delete();
                uploadId = id;
                uploadNext = 0;
                uploadTotal = n;
                uploadBytes = 0;
            } else if (!id.equals(uploadId) || i != uploadNext || n != uploadTotal || !part.isFile()) {
                // 順番どおりでなければ捨てて最初から
                resetUploadLocked(app);
                return null;
            }
            byte[] bytes = data.getBytes(StandardCharsets.UTF_8);
            if (uploadBytes + bytes.length > MAX_BYTES) {
                resetUploadLocked(app);
                markFailureLocked(app, uri);
                Bridge.note("Backup: 16MB を超えたため断った");
                return stateJsonLocked(app);
            }
            try (FileOutputStream os = new FileOutputStream(part, i > 0)) {
                os.write(bytes);
                if (i + 1 == n) os.getFD().sync();
            } catch (IOException e) {
                resetUploadLocked(app);
                markFailureLocked(app, uri);
                Bridge.note("Backup: 一時ファイルの書き込みに失敗 " + e.getClass().getSimpleName());
                return stateJsonLocked(app);
            }
            uploadBytes += bytes.length;
            uploadNext = i + 1;

            if (uploadNext == uploadTotal) {
                try {
                    moveReplace(part, readyFile(app));
                } catch (IOException e) {
                    resetUploadLocked(app);
                    markFailureLocked(app, uri);
                    Bridge.note("Backup: ready.json への移動に失敗 " + e.getClass().getSimpleName());
                    return stateJsonLocked(app);
                }
                uploadId = null;
                uploadNext = 0;
                uploadTotal = 0;
                uploadBytes = 0;
                // 「今すぐ」と古い頁は auto を付けない（件数が減っていても書く）
                prefs(app).edit()
                        .putBoolean(KEY_READY_AUTO, in.optBoolean("auto", false))
                        .putString(KEY_READY_HASH, in.optString("hash", ""))
                        .putInt(KEY_TRIES, 0)
                        .commit();
                retryDelayMs = 0;
                readyGen++;
                if (!jobRunning) {
                    jobQueued = true;
                    needSchedule = true;
                }
            }
        }

        if (needSchedule && !BackupJob.schedule(app)) {
            synchronized (LOCK) {
                jobQueued = false;
                markFailureLocked(app, uri);
                return stateJsonLocked(app);
            }
        }

        try {
            return new JSONObject().put("type", "backup-next").put("id", id).put("i", i).toString();
        } catch (JSONException e) {
            return null;
        }
    }

    // ---- BackupJob から呼ぶ口 ----

    static boolean beginJob() {
        synchronized (LOCK) {
            if (jobRunning) return false;
            jobRunning = true;
            jobQueued = false;
            return true;
        }
    }

    static void runJob(Context app) {
        while (true) {
            int gen;
            String uriStr;
            byte[] raw;
            boolean auto;
            String hash;
            int prevCount;
            synchronized (LOCK) {
                gen = readyGen;
                uriStr = prefs(app).getString(KEY_URI, "");
                File ready = readyFile(app);
                if (uriStr == null || uriStr.isEmpty() || !ready.isFile()) return;
                long len = ready.length();
                if (len < MIN_BYTES || len > MAX_BYTES) {
                    Bridge.note("BackupJob: ready.json の大きさが不正 bytes=" + len);
                    markFailureLocked(app, uriStr);
                    ready.delete();
                    return;
                }
                try {
                    raw = Files.readAllBytes(ready.toPath());
                } catch (IOException | OutOfMemoryError e) {
                    Bridge.note("BackupJob: ready.json を読めない " + e.getClass().getSimpleName());
                    markFailureLocked(app, uriStr);
                    ready.delete();
                    return;
                }
                SharedPreferences sp = prefs(app);
                auto = sp.getBoolean(KEY_READY_AUTO, false);
                hash = sp.getString(KEY_READY_HASH, "");
                prevCount = sp.getInt(KEY_COUNT, 0);
            }

            boolean ok = false;
            boolean held = false;
            int count = 0;
            try {
                count = validateJson(raw);
                if (auto && BackupRule.shrunk(prevCount, count)) {
                    held = true;
                } else {
                    writeToUri(app, Uri.parse(uriStr), raw);
                    ok = true;
                }
            } catch (Exception | OutOfMemoryError e) {
                Bridge.note("BackupJob: 書き込み失敗 " + e.getClass().getSimpleName());
            }

            synchronized (LOCK) {
                if (held) {
                    // 頁へは件数を返してあるので、画面が「半分未満」を知らせる
                    Bridge.note("BackupJob: 件数が半分未満のため書かなかった " + prevCount + " -> " + count);
                } else if (ok) {
                    markSuccessLocked(app, uriStr, count, hash);
                    Bridge.note("BackupJob: 書き込み完了 bytes=" + raw.length);
                } else {
                    markFailureLocked(app, uriStr);
                }
                if (readyGen != gen) continue;
                SharedPreferences sp = prefs(app);
                // count > 0 は中身が正しい（保存先の側の失敗）。ready.json を残して、間をあけて書き直す
                if (!ok && !held && count > 0 && uriStr.equals(sp.getString(KEY_URI, ""))) {
                    int tries = sp.getInt(KEY_TRIES, 0);
                    long delay = BackupRule.retryDelayMs(tries);
                    if (delay > 0) {
                        sp.edit().putInt(KEY_TRIES, tries + 1).commit();
                        retryDelayMs = delay;
                        return;
                    }
                }
                readyFile(app).delete();
                return;
            }
        }
    }

    static void endJob(Context app) {
        synchronized (LOCK) {
            jobRunning = false;
            String uri = prefs(app).getString(KEY_URI, "");
            if (uri != null && !uri.isEmpty() && readyFile(app).isFile()) {
                long delay = retryDelayMs;
                retryDelayMs = 0;
                jobQueued = delay == 0; // 再試行を待っている間は busy にしない（「今すぐ」を押せる）
                // LOCK の中で予約する（後から届いた中身のすぐの予約を、再試行の遅い予約で上書きしない）
                if (!BackupJob.schedule(app, delay)) {
                    jobQueued = false;
                    markFailureLocked(app, uri);
                }
            }
        }
        pushState(app);
    }

    /** 中身を確かめて、予定の件数を返す。 */
    private static int validateJson(byte[] raw) throws IOException, JSONException {
        if (raw == null || raw.length < MIN_BYTES || raw.length > MAX_BYTES) {
            throw new IOException("大きさが不正です");
        }
        JSONObject obj = new JSONObject(new String(raw, StandardCharsets.UTF_8));
        if (!"tsunagu-cal".equals(obj.optString("app", ""))) {
            throw new JSONException("app が一致しません");
        }
        JSONArray events = obj.optJSONArray("events");
        if (events == null || events.length() < 1) {
            throw new JSONException("events が空です");
        }
        return events.length();
    }

    /** 書いて、読み返して照らす。固まった時は時間切れで失敗にする。 */
    private static void writeToUri(Context app, Uri uri, byte[] raw) throws Exception {
        ContentResolver cr = app.getContentResolver();
        BackupRule.withTimeout(live -> {
            writeAll(cr, uri, raw, live);
            verify(cr, uri, raw);
        }, BackupRule.IO_TIMEOUT_MS, () -> {
            // 固まっていた書き込みが後で動いた: ファイルが壊れているかもしれないので失敗にする（次の自動の回に、同じ中身でも書き直す）
            synchronized (LOCK) {
                markFailureLocked(app, uri.toString());
            }
            pushState(app);
        });
    }

    private static void writeAll(ContentResolver cr, Uri uri, byte[] raw, BooleanSupplier live) throws IOException {
        OutputStream os = null;
        try {
            os = cr.openOutputStream(uri, "wt");
        } catch (Exception ignored) {
            // "wt" に非対応の提供元は "w" で開く
        }
        if (os == null) {
            if (!live.getAsBoolean()) throw new IOException("時間切れ");
            os = cr.openOutputStream(uri, "w");
            // "w" は前の中身を切り詰めない提供元があるので、できれば先に空にする
            if (os instanceof FileOutputStream) {
                try {
                    ((FileOutputStream) os).getChannel().truncate(0);
                } catch (IOException ignored) {
                    // できない提供元は、後ろに前の中身が残れば読み返しで分かる
                }
            }
        }
        if (os == null) {
            throw new IOException("出力先を開けません");
        }
        try (OutputStream out = os) {
            for (int i = 0; i < raw.length; i += 65536) {
                if (!live.getAsBoolean()) throw new IOException("時間切れ");
                out.write(raw, i, Math.min(65536, raw.length - i));
            }
            out.flush();
        }
    }

    private static void verify(ContentResolver cr, Uri uri, byte[] raw) throws IOException {
        try (InputStream in = cr.openInputStream(uri)) {
            if (in == null || !BackupRule.sameContent(raw, in)) {
                throw new IOException("読み返した中身が違います");
            }
        } catch (SecurityException e) {
            Bridge.note("BackupJob: 読む許しが無いので読み返せない");
        }
    }

    private static void markSuccessLocked(Context app, String expectedUri, int count, String hash) {
        SharedPreferences sp = prefs(app);
        if (expectedUri == null || !expectedUri.equals(sp.getString(KEY_URI, ""))) return;
        sp.edit().putLong(KEY_AT, System.currentTimeMillis()).putLong(KEY_FAILED_AT, 0L)
                .putInt(KEY_COUNT, count).putString(KEY_HASH, hash).putInt(KEY_TRIES, 0).commit();
    }

    private static void markFailureLocked(Context app, String expectedUri) {
        SharedPreferences sp = prefs(app);
        if (expectedUri == null || !expectedUri.equals(sp.getString(KEY_URI, ""))) return;
        sp.edit().putLong(KEY_FAILED_AT, System.currentTimeMillis()).commit();
    }

    private static void resetUploadLocked(Context app) {
        uploadId = null;
        uploadNext = 0;
        uploadTotal = 0;
        uploadBytes = 0;
        new File(backupDir(app), PART_FILE).delete();
    }

    private static File backupDir(Context app) {
        return new File(app.getFilesDir(), DIR);
    }

    private static File readyFile(Context app) {
        return new File(backupDir(app), READY_FILE);
    }

    private static void moveReplace(File from, File to) throws IOException {
        try {
            Files.move(from.toPath(), to.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } catch (AtomicMoveNotSupportedException e) {
            Files.move(from.toPath(), to.toPath(), StandardCopyOption.REPLACE_EXISTING);
        }
    }

    private static SharedPreferences prefs(Context app) {
        return app.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }
}
