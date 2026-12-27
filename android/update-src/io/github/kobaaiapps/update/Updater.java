package io.github.kobaaiapps.update;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.net.Uri;
import android.provider.Settings;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * アプリの新しい版を配り口のサーバーから取って入れる（共通の部品）。
 *
 * 1.12: 登録・鍵をやめ、許可した網の中だけ鍵なしで読む。
 * 道は配り口のサーバーの小さな口（Update.HOSTS の住所）の /app/<このアプリ>/latest|apk。
 * 通すのは許可した網・Tailscale からだけ＝許可した Wi-Fi か Tailscale の時だけ取れる。
 * 1.26.1: 許可した網の配り口のサーバーに届かない時だけ配り口のサーバーの Tailscale の住所（Update.HOSTS の2つ目）で取り直す
 * （apk は latest を答えた同じ住所から・確かめは同じ）。どちらにも届かない（外で Tailscale の無いスマホ）＝{@link #AWAY}。
 * Tailscale の住所は apk に固定＝配り口のサーバーを Tailscale に登録し直して住所が変わったら Update.HOSTS を直して配り直す。
 * http を許す相手を network security config で絞る時は、Tailscale の住所も入れる（入れないと黙って AWAY になる）。
 *
 * 鍵が無い分、守りはここの確かめ: 取った apk は 大きさ・sha256 → パッケージ名・版・署名（今のアプリと同じ証明書か）を確かめてから
 * Android のインストールの画面（「インストール」を押すのは人）。各アプリの build.sh がこの部品のフォルダを javac に足して組み込む。
 *
 * 2026-12-18: 公開アプリの道＝GitHub の Releases（{@link Release}・書式と確かめはそちらの頭）。{@link Release#use} で設定した時だけ、
 * {@link #check}・{@link #update} は HOSTS でなく {@code https://api.github.com/repos/<owner>/<repo>/releases/latest} に聞き、apk は
 * Release の取る先から https だけでリダイレクトに付いていって取る（認証なし）。確かめは配り口の道と同じ（大きさ・sha256・パッケージ名・版・署名）。
 * 設定しなければ今までどおり（配り口の道は変えない）。開いた時と1日1回の確かめ・「更新があります（<版>）」の通知は {@link Daily}、
 * 通知を押した先の画面は {@link Fetch}。
 *
 * 組む時の選び方の例（各アプリの build.sh・defaults.sh・public/export.sh 側・ここでは替えない）:
 * <pre>
 *   core/Defaults.java（組む時に作る）に2つ足す:
 *     public static final String UPDATE_RELEASE_REPO = "";   // 私たちの組み＝空（HOSTS の道）・公開の組み＝"koba-ai-apps/<リポジトリ>"
 *     public static final String UPDATE_RELEASE_APP = "";    // 公開の組み＝apk の名前の頭（"<アプリの英字名>"＝<英字名>-<版>.apk）
 *   export.sh は、写しの Defaults の2つを公開の値にする（UPDATE_HOSTS を空にするのと同じ所で）。
 *   画面（起動の Activity）:
 *     static { Release.use(Defaults.UPDATE_RELEASE_REPO, Defaults.UPDATE_RELEASE_APP); }   // 空＝切＝今までどおり
 *     onCreate の中: Updater.atOpen(this);   // GitHub の道の時だけ: 1日1回の予約・通知の許可（Android 13〜・1回だけ聞く）・開いた時の確かめ
 *   AndroidManifest.xml（公開の組み・私たちの組みにあっても害は無い）:
 *     &lt;uses-permission android:name="android.permission.POST_NOTIFICATIONS" /&gt;
 *     &lt;uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" /&gt;      （JobScheduler の「ネットがある時だけ」に要る）
 *     &lt;uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED" /&gt;    （任意・あれば再起動の後も1日1回が続く。無ければ次に開いた時に予約し直す）
 *     &lt;service android:name="io.github.kobaaiapps.update.Daily" android:permission="android.permission.BIND_JOB_SERVICE" android:exported="false" /&gt;
 *     &lt;activity android:name="io.github.kobaaiapps.update.Fetch" android:exported="false" android:theme="@android:style/Theme.DeviceDefault.Dialog" /&gt;
 *     （INTERNET・REQUEST_INSTALL_PACKAGES・receiver Done は配り口の道と同じに要る）
 * </pre>
 */
public final class Updater {
    private Updater() {}

    private static final String PREFS = "update";

    /** 1.11 の登録の札と鍵が残っていれば消す（もう使わない・ほかの利用者のスマホに残さない）。開いた時に1回呼ぶ。 */
    public static void forgetOldKey(Context c) {
        SharedPreferences s = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        if (!s.getAll().isEmpty()) s.edit().clear().apply();
    }

    /** 2026-12-18: 開いた時に1回（起動の Activity の onCreate・{@link Release#use} の後）。GitHub の道の時だけ動く＝{@link Daily#atOpen}。 */
    public static void atOpen(android.app.Activity a) { Daily.atOpen(a, true); }

    /** 2026-12-27: 通知の許可を開いた時に聞かない版（訳を出して自分で聞くアプリ）。予約と開いた時の確かめは同じ。 */
    public static void atOpenNoAsk(android.app.Activity a) { Daily.atOpen(a, false); }

    /** 自動の確認を切った時: 1日1回の予約と通知を消す＝{@link Daily#off}。 */
    public static void stopAuto(Context c) { Daily.off(c); }

    /** アプリの言葉の選び（"system"・"ja"・"en"）を覚える＝通知から開いた更新の画面も同じ言葉（English は公開アプリの道だけ）。 */
    public static void language(Context c, String choice) { Daily.language(c, choice); }

    // ---- 版

    public static int current(Context c) {
        try {
            return (int) c.getPackageManager().getPackageInfo(c.getPackageName(), 0).getLongVersionCode();
        } catch (PackageManager.NameNotFoundException ex) {
            return Integer.MAX_VALUE;
        }
    }

    public static String currentName(Context c) {
        try {
            return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName;
        } catch (PackageManager.NameNotFoundException ex) {
            return "?";
        }
    }

    /** 訳を画面の言葉で持つ失敗（それ以外の IOException はつながらなかった物）。1.26.1: 届いた上での失敗＝次の住所は試さない（Update.Answered）。 */
    public static final class Fail extends Update.Answered {
        public Fail(String why) { super(why); }
    }

    /** 許可した網の中の配り口のサーバーに届かない時の訳（網の外で Tailscale の無いスマホ＝ほかの利用者の電話にも分かる言葉で）。 */
    public static final String AWAY = "家の Wi-Fi につないでから押してください（外では取れません）";

    /** 2026-12-18: GitHub の道で届かない時の訳（許可した網の話はしない）。 */
    public static final String OFFLINE = "インターネットに接続できません。接続を確かめてからもう一度お試しください";

    private static final String LATEST = "このアプリは最新です", LATEST_EN = "This app is up to date";

    /** {@link #why} の訳が「このアプリは最新です」か。 */
    public static boolean latest(String why) { return LATEST.equals(why) || LATEST_EN.equals(why); }

    /** 画面に出す訳。 */
    public static String why(Exception ex) {
        if (ex instanceof Fail) return ex.getMessage();
        return Release.on() ? Update.say(OFFLINE, "No internet connection. Check your connection and try again.") : AWAY;
    }

    private static String say(String ja, String en) { return Update.say(ja, en); }

    /** 届かなかった（網の外・配り口のサーバーが止まっている等）か。開いた時の確かめでは黙っている。 */
    public static boolean away(Exception ex) { return !(ex instanceof Fail) || AWAY.equals(ex.getMessage()); }

    /** 配り口のサーバーに最新版を聞く（置いていなければ null）。届かない・断られたら IOException（訳は文で・届かない時は Fail でない IOException か AWAY）。 */
    public static Update.Info check(Context c) throws IOException {
        Daily.speak(c);
        return checkAt(c).value;
    }

    /**
     * 1.26.1: 許可した網の配り口のサーバーに届かない（つながらない・時間切れ）時だけ Tailscale の配り口のサーバーへ聞き直す。
     * 答えた住所も返す＝apk は同じ住所から取る。届いて断られた（403・404・形）時は次を試さない（Fail）。
     */
    private static Update.Got<Update.Info> checkAt(final Context c) throws IOException {
        if (Release.on()) return new Update.Got<Update.Info>(null, checkRelease(c, Release.repo(), Release.app()));   // 2026-12-18: 公開の道
        return Update.firstReached(Update.hosts(), new Update.At<Update.Info>() {
            public Update.Info at(String host) throws IOException {
                HttpURLConnection h = open(host, c, "latest");
                try {
                    int code = h.getResponseCode();
                    // 取ってきた apk の片付けは update() の頭と Done だけ（ここで消すと、取り込み中の物と重なることがある・査読 10/31）
                    if (code == 404) return null;
                    if (code == 403) throw new Fail(AWAY);      // 配り口のサーバーが許可した網の中の送り元と見なかった（中継を挟んだ場合など）
                    if (code != 200) throw new Fail(say("取得エラー（" + code + "）", "Download error (" + code + ")"));
                    try {   // 配り口のサーバーは "package" を付けて名乗る＝無い・違うなら別の物の答え
                        return Update.parseFor(new String(readAll(h.getInputStream(), 64 * 1024), StandardCharsets.UTF_8), c.getPackageName());
                    } catch (RuntimeException ex) {
                        throw new Fail(say("取得エラー（形）", "Download error (invalid data)"));
                    }
                } finally {
                    h.disconnect();
                }
            }
        });   // 届かなかった（つながらない・時間切れ）時だけ次の住所（Fail＝Update.Answered は次を試さない）
    }

    private static HttpURLConnection open(String host, Context c, String what) throws IOException {
        HttpURLConnection h = (HttpURLConnection) new URL(Update.url(host, c.getPackageName(), what)).openConnection();
        h.setConnectTimeout(5000);          // 許可した網の中の道＝届くならすぐ（外で待たせない）
        h.setReadTimeout(30000);
        h.setInstanceFollowRedirects(false);
        h.setRequestProperty("Connection", "close");
        return h;
    }

    /**
     * 2026-12-18: GitHub の Releases に最新版を聞く（今の版の名前より新しくなければ null・置いていない＝404 も null）。
     * 届かない＝Fail でない IOException（画面の訳は OFFLINE）・届いて断られた・形が違う＝Fail。
     */
    static Update.Info checkRelease(Context c, String repo, String app) throws IOException {
        HttpURLConnection h = openHttps(c, Release.latestUrl(repo));
        try {
            int code = h.getResponseCode();
            if (code == 404) return null;   // まだ Release が無い
            if (code == 403 || code == 429)   // 未認証の上限（1時間60回）
                throw new Fail(say("確かめる回数が多すぎます。しばらくしてからもう一度お試しください", "Too many requests. Please try again later."));
            if (code != 200) throw new Fail(say("取得エラー（" + code + "）", "Download error (" + code + ")"));
            Update.Info i;
            try {
                i = Release.pick(new String(readAll(h.getInputStream(), 1024 * 1024), StandardCharsets.UTF_8), repo, app);
            } catch (IllegalArgumentException ex) {
                throw new Fail(say("更新の情報が正しくありません（" + ex.getMessage() + "）", "The update information is invalid"));
            }
            return Release.newer(i.name, currentName(c)) ? i : null;
        } finally {
            h.disconnect();
        }
    }

    /** 2026-12-18: https だけで開き、リダイレクトに付いていく（{@link Release#next}・{@link Release#MAX_HOPS} まで）。答えの番号は読み済み。 */
    private static HttpURLConnection openHttps(Context c, String url) throws IOException {
        String u = url;
        for (int hop = 0; ; hop++) {
            if (!u.startsWith("https://")) throw new Fail(say("取得エラー（https でない）", "Download error (not https)"));
            HttpURLConnection h = (HttpURLConnection) new URL(u).openConnection();
            h.setConnectTimeout(15000);
            h.setReadTimeout(30000);
            h.setInstanceFollowRedirects(false);
            h.setRequestProperty("User-Agent", c.getPackageName() + "/" + currentName(c));   // GitHub の API は User-Agent が無いと断る
            if (hop == 0 && u.startsWith(Release.API)) {
                h.setRequestProperty("Accept", "application/vnd.github+json");
                h.setRequestProperty("X-GitHub-Api-Version", "2022-11-28");
            }
            int code = h.getResponseCode();
            if (code != 301 && code != 302 && code != 303 && code != 307 && code != 308) return h;
            String loc = h.getHeaderField("Location");
            h.disconnect();
            if (hop + 1 > Release.MAX_HOPS) throw new Fail(say("取得エラー（転送が多すぎる）", "Download error (too many redirects)"));
            try {
                u = Release.next(u, loc);
            } catch (IllegalArgumentException ex) {
                throw new Fail(say("取得エラー（" + ex.getMessage() + "）", "Download error (unsupported redirect)"));
            }
        }
    }

    private static byte[] readAll(InputStream in, int max) throws IOException {
        try (InputStream i = in) {
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = i.read(buf)) > 0) {
                b.write(buf, 0, n);
                if (b.size() > max) throw new Fail(say("大きすぎる", "The response is too large"));
            }
            return b.toByteArray();
        }
    }

    // ---- 取って確かめて入れる

    public interface Progress {
        void found(Update.Info i);
        void at(int percent);
    }

    /** 画面（インストールの確かめを出せる時だけ・Done が使う）。各アプリの画面が onStart で入れ、onStop で外す。 */
    public interface Screen {
        /** 入れ終わった・断られた・失敗した時の一言。 */
        void installResult(String msg);
    }

    private static final Update.Slot<Screen> SCREEN = new Update.Slot<Screen>();

    public static void setScreen(Screen s) { SCREEN.set(s); }

    /** 画面を外す時: 登録が自分の物の時だけ外す（重なった画面が後から登録した物は残す）。 */
    public static void clearScreen(Screen s) { SCREEN.clear(s); }

    static Screen screen() { return SCREEN.get(); }

    private static final AtomicBoolean RUNNING = new AtomicBoolean();
    private static volatile int percent;
    /**
     * 1.28（査読 R6 軽微7）: インストールへ渡した番号（-1＝無し）と時刻。Done が答え（入った・断られた・やめた）を受けるまで「取り込み中」＝
     * 確かめの画面が出ている間に「更新」をもう一度押して二つ目を作らない。答えが来ないまま WAIT_MAX_MS たったら下ろす（ずっと押せなくしない）。
     */
    private static volatile int waiting = -1;
    private static volatile long waitingAt;
    static final long WAIT_MAX_MS = 10 * 60 * 1000;

    /** 取り込み中か（画面を作り直しても分かるように・査読 10/31）。1.28: インストールの確かめの答えを待つ間も。 */
    public static boolean running() {
        return RUNNING.get() || (waiting >= 0 && android.os.SystemClock.elapsedRealtime() - waitingAt < WAIT_MAX_MS);
    }

    /** 1.28: 取り込みは済んで、インストールの確かめの答えを待っている（帯を「100%」のままにせず、確かめを待っていると出すため）。 */
    public static boolean confirming() {
        return !RUNNING.get() && waiting >= 0 && android.os.SystemClock.elapsedRealtime() - waitingAt < WAIT_MAX_MS;
    }

    /** 1.28: Done から: インストールの答えが来た（sid＝その番号・分からなければ -1＝待ちを下ろす）。 */
    static void answered(int sid) {
        if (sid < 0 || sid == waiting) waiting = -1;
    }

    /** 取り込み中の進み（%）。 */
    public static int percent() { return percent; }

    private static File dir(Context c) { return new File(c.getCacheDir(), "update"); }

    public static void clean(Context c) {
        if (RUNNING.get()) return;
        File[] fs = dir(c).listFiles();
        if (fs != null) for (File f : fs) f.delete();
    }

    /** 他のアプリを入れてよいか（「不明なアプリのインストール」の許可）。 */
    public static boolean canInstall(Context c) { return c.getPackageManager().canRequestPackageInstalls(); }

    /** 「この提供元のアプリを許可」の設定の画面。 */
    public static Intent allowInstall(Context c) {
        return new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + c.getPackageName()));
    }

    /** 更新する: 配り口のサーバーに聞き直す → 取って確かめる → インストールの画面。合わなければ IOException（訳は文で）。裏の thread で呼ぶ。 */
    public static void update(Context c, Progress p) throws IOException {
        Daily.speak(c);
        if (running() || !RUNNING.compareAndSet(false, true)) throw new Fail(say("更新しています", "An update is in progress"));   // 1.28: 確かめの答え待ちの間も
        percent = 0;
        try {
            Update.Got<Update.Info> g = checkAt(c);
            Update.Info i = g.value;
            if (!Update.newer(i, current(c))) throw new Fail(say(LATEST, LATEST_EN));
            p.found(i);
            File[] old = dir(c).listFiles();
            if (old != null) for (File x : old) x.delete();
            install(c, download(g.host, c, i, p));   // 1.26.1: 最新を答えた住所から取る（確かめは今まで通り）
        } catch (RuntimeException ex) {
            String n = ex.getClass().getSimpleName();
            throw new Fail(say("更新できません（" + n + "）", "Couldn't update (" + n + ")"));
        } finally {
            RUNNING.set(false);
        }
    }

    /** 1.28（査読 R6 重要1）: 取り込みの途中の失敗を画面の言葉に包む（届いた上の失敗＝Fail はそのまま・訳は Update.cutWhy＝UpdateTest で縛る）。 */
    static IOException asFail(IOException ex) {
        String why = Update.cutWhy(ex);
        return why == null ? ex : new Fail(why);
    }

    private static File download(String host, Context c, Update.Info i, Progress p) throws IOException {
        File d = dir(c);
        if (!d.isDirectory() && !d.mkdirs()) throw new Fail(say("保存できません", "Couldn't save the file"));
        String space = Update.spaceWhy(d.getUsableSpace(), i.size);   // 1.28（査読 R6 重要1）: 前は書けずに「許可した Wi-Fi に…」と出ていた
        if (space != null) throw new Fail(space);
        File f;
        try {
            f = File.createTempFile("app-" + i.code + "-", ".apk", d);
        } catch (IOException ex) {
            throw new Fail(say("保存できません", "Couldn't save the file"));
        }
        HttpURLConnection h;
        try {   // 2026-12-18: GitHub の道は Release の取る先（https だけ・リダイレクトに付いていく）・配り口の道は答えた住所の /apk
            h = i.url != null ? openHttps(c, i.url) : open(host, c, "apk");
        } catch (IOException ex) {
            f.delete();
            throw ex;
        }
        try {
            int code = h.getResponseCode();
            if (code == 403 && i.url == null) throw new Fail(AWAY);   // 配り口の道だけ（GitHub の 403 は「取得エラー（403）」）
            if (code != 200) throw new Fail(say("取得エラー（" + code + "）", "Download error (" + code + ")"));
            MessageDigest md = Update.digest();
            long got = 0;
            try (InputStream in = h.getInputStream(); OutputStream out = new FileOutputStream(f)) {
                byte[] buf = new byte[65536];
                int n, last = -1;
                while ((n = in.read(buf)) > 0) {
                    got += n;
                    if (got > i.size) throw new Fail(say("ダウンロードしたファイルが壊れています（大きさ）", "The downloaded file is corrupted (size)"));
                    md.update(buf, 0, n);
                    out.write(buf, 0, n);
                    int pc = (int) (got * 100 / i.size);
                    if (pc != last) p.at(percent = last = pc);
                }
            }
            if (!Update.matches(i, got, md.digest())) throw new Fail(say("ダウンロードしたファイルが壊れています（sha256）", "The downloaded file is corrupted (sha256)"));
            verify(c, f, i);
            return f;
        } catch (IOException ex) {
            f.delete();
            throw asFail(ex);   // 1.28（査読 R6 重要1）: 切れた・時間切れ・書けない＝「途中で切れた」（前は「許可した Wi-Fi に…」）
        } finally {
            h.disconnect();
        }
    }

    /** 取ってきた apk が このアプリの・その版の・いつもの鍵で署名された物か。 */
    static void verify(Context c, File f, Update.Info i) throws IOException {
        PackageManager pm = c.getPackageManager();
        PackageInfo got = pm.getPackageArchiveInfo(f.getPath(), PackageManager.GET_SIGNING_CERTIFICATES);
        if (got == null) throw new Fail(say("アプリのファイルとして読み込めません", "The file couldn't be read as an app"));
        PackageInfo me;
        try {
            me = pm.getPackageInfo(c.getPackageName(), PackageManager.GET_SIGNING_CERTIFICATES);
        } catch (PackageManager.NameNotFoundException ex) {
            throw new Fail(say("今のアプリの署名を読めません", "Couldn't read this app's signature"));
        }
        // 2026-12-18: 決まりは Update.verifyWhy（パッケージ名 → 版（GitHub の道は版の名前もタグと同じ）→ 署名・UpdateTest／ReleaseTest で縛る）
        String bad = Update.verifyWhy(c.getPackageName(), got.packageName, got.getLongVersionCode(), got.versionName, i, current(c),
                certs(me.signingInfo), certs(got.signingInfo));
        if (bad != null) throw new Fail(bad);
    }

    private static byte[][] certs(SigningInfo s) {
        Signature[] ss = s == null ? null : s.getApkContentsSigners();
        if (ss == null) return null;
        byte[][] out = new byte[ss.length][];
        for (int k = 0; k < ss.length; k++) out[k] = ss[k].toByteArray();
        return out;
    }

    private static void install(Context c, File f) throws IOException {
        PackageInstaller pi = c.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams sp = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        sp.setAppPackageName(c.getPackageName());
        sp.setSize(f.length());
        int sid;
        try {
            sid = pi.createSession(sp);
        } catch (IOException | RuntimeException ex) {
            throw new Fail(say("インストールを始められません", "Couldn't start the installation"));
        }
        try (PackageInstaller.Session s = pi.openSession(sid)) {
            try (InputStream in = new FileInputStream(f); OutputStream out = s.openWrite("app.apk", 0, f.length())) {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                s.fsync(out);
            }
            Intent done = new Intent(c, Done.class).setAction(Done.action(c));
            PendingIntent cb = PendingIntent.getBroadcast(c, sid, done, PendingIntent.FLAG_UPDATE_CURRENT
                    | (android.os.Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0));   // FLAG_MUTABLE は API 31 から（Android 11 には無い）
            waitingAt = android.os.SystemClock.elapsedRealtime();
            waiting = sid;   // 1.28（査読 R6 軽微7）: commit より先（Done が先に来ても下ろせる）
            s.commit(cb.getIntentSender());
        } catch (IOException | RuntimeException ex) {
            waiting = -1;
            try {
                pi.abandonSession(sid);
            } catch (RuntimeException ignored) {
            }
            // 1.28（査読 R6 重要1）: 書けない（空きが無い等）も画面の言葉で（前は Fail でない IOException＝「許可した Wi-Fi に…」と出ていた）
            String n = ex instanceof IOException ? ex.getClass().getSimpleName() : null;
            throw ex instanceof Fail ? (Fail) ex : new Fail(say("インストールを始められません" + (n != null ? "（" + n + "）" : ""),
                    "Couldn't start the installation" + (n != null ? " (" + n + ")" : "")));
        }
    }
}
