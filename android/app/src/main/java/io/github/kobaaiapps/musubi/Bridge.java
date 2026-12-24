package io.github.kobaaiapps.musubi;

import android.app.Activity;
import android.content.Context;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.browser.customtabs.CustomTabsCallback;
import androidx.browser.customtabs.CustomTabsSession;
import androidx.browser.trusted.TrustedWebActivityIntentBuilder;

import com.google.androidbrowserhelper.trusted.TwaLauncher;

import org.json.JSONObject;

import java.lang.ref.WeakReference;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * TWA と頁の橋（公式の資料 https://developer.chrome.com/docs/android/post-message-twa のとおり）。
 *  1. 部品の TwaLauncher で起動 URL の頁を TWA で開く（Chrome の接続・warmup・session 作りは部品に任せる）
 *  2. 部品の中の session だけ受け取る（自前の bind・newSession・起動だと、Chrome がこのアプリを通知の委任先に
 *     登録しなかった＝試作2・2026-12-16 実機で確定。README の「通知の委任の3条件」）
 *  3. 頁の読み込みが終わる（NAVIGATION_FINISHED）たびに requestPostMessageChannel を頼む
 *     （Digital Asset Links の use_as_origin で、この apk と起動 URL の origin が結ばれている事を Chrome が確かめる）
 *  4. 橋が開く（onMessageChannelReady）と Chrome が頁へ最初の message（data 空＋port）を渡す。
 *     アプリの {"type":"ready"} はその後に port 側へ届く
 *  5. 頁から来た連絡（onPostMessage）を Relay が処理し、結果を session.postMessage で頁へ返す
 * 常駐させるため、Activity ではなくこの単体（static）が持つ。頁・アプリとも秘密は記録しない。
 *
 * 橋が開かない時の直し方（TWA を起こし直すと画面が一度閉じて開き直して見えるので、起こし直しは最後の手段）:
 *  - 頁の読み込みは終わったのに橋が開かない／頼みが false で断られた → 同じ session に頼み直す（数秒おき・2回まで）。
 *    それでも開かなければ、住所に読み込み直しの印を足して新しい session で一度だけ起こし直す（頁を読み込み直させる）。
 *    アプリを入れ直した後に Chrome が前の頁を使い回し、頁が死んだ port を持ったまま橋が開かなかった（2026-12-18）
 *  - 頁の読み込みが一度も終わらない（Chrome だけ止まった症状・2026-12-16 d9211479）→ TWA を一度だけ起こし直す
 *  起こし直しは、どちらの理由でも1回の起動につき一度だけ（試行=2 で止める）。入口の画面（Main）が閉じていても
 *  Application の Context から NEW_TASK で起こし直す（reload-3）。
 * 記録は logcat のタグ TsunaguBridge。起動1回ごとに「起動した」「頁の読み込みが終わった」「橋が開いた」
 * 「橋の結果（開いた/開かず・ms・頼んだ回数・起こし直し）」の行が出る。
 */
final class Bridge {
    static final Bridge I = new Bridge();
    private static final String TAG = "TsunaguBridge";

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService pool = Executors.newFixedThreadPool(3);

    private CustomTabsSession session;
    private boolean channelReady;
    private boolean navSinceLaunch;
    private Uri origin;
    /** 最後に開いた起動 URL（前に出し直す時に使う）。 */
    private Uri startUri;
    /** 今の起動（launch）で開いた住所（読み込み直しの時は印付き）。startUri が無い時の控え。 */
    private Uri launchUri;
    private Context appContext;
    private TwaLauncher twa;
    /** 橋を開く頼みを出す Activity（作り直しで TwaLauncher を作る時に要る）。 */
    private WeakReference<Activity> owner;
    /** 起動の世代。release のたびに進み、古い起動の予約済みの待ちを無効にする。 */
    private int gen;

    // ---- 起動1回分の記録（launch のたびに作り直す）----
    private long launchAt;
    private int attempt;
    private int requests;
    private int retries;
    private boolean retryPending;
    private boolean launching;
    /** 「橋の結果」の行の状態: 0=まだ出していない 1=開かずで出した 2=開いたで出した（1 のあと開けば 2 でもう一度出す）。 */
    private int resultState;
    /** 起動を最後まで見届ける時間。どの道を通っても、これまでに「橋の結果」の行を必ず出す。 */
    private static final long FINAL_MS = 30000;
    /** 起こし直した時の理由（試行=2 の時だけ入る）。 */
    private String relaunchReason;

    /** 頁の読み込みが終わらず橋も開かない時、TWA を一度だけ起こし直すまで待つ時間（起動から）。 */
    private static final long NO_NAV_WAIT_MS = 8000;
    /** 頁の読み込みは終わったのに橋が開かない時、同じ session に頼み直す間隔と回数。 */
    private static final long BRIDGE_WAIT_MS = 5000;
    private static final long RETRY_MS = 3000;
    private static final long RETRY_FAILED_MS = 1500;
    /**
     * 頼み直しの回数。試行=1 は2回で頁の読み込み直しへ進む（読み込みの終わりから約 11 秒）。試験機 で開いた例は2回目の頼み
     * （読み込みの終わりから約 5 秒）まで＝それより後の頼み直しは開かなかった（2026-12-18 13:28 は4回頼んで開かず）。
     * 読み込み直した後（試行=2）は、もう後が無いので3回まで頼む。
     */
    private static final int MAX_RETRIES_FIRST = 2;
    private static final int MAX_RETRIES = 3;
    /** 橋の直し方の版（「橋の結果」の行に出す＝実機の記録が、どの直しまで入った apk の物かを見分ける）。 */
    private static final String REV = "session-4";
    /** このプロセスの間だけ使う session id（プロセスの番号と起動の時刻から作る・TwaLauncher の既定 96375 は避ける） */
    private static final int PROCESS_SESSION_ID;
    static {
        int id = (int) ((System.currentTimeMillis() / 1000L) ^ ((long) android.os.Process.myPid() << 16)) & 0x7fffffff;
        PROCESS_SESSION_ID = (id == 0 || id == 96375) ? id + 1 : id;
    }

    private Bridge() {}

    /** このプロセスでまだ一度も TWA を開いていない（アプリが起きたばかり）。Main が前のプロセスの頁の残りを片付けるか決めるのに使う。 */
    boolean isFresh() {
        return launchAt == 0;
    }

    /**
     * このプロセスが開いた頁（TWA）が、橋も開き読み込みも終わったまま生きている（頁は task の中で下に居る）。Main が「開くだけ」の呼ばれ方で来た時に、
     * 頁を片付けて開き直さず、そのまま前に出すかを決めるのに使う。橋が開いていない頁（頼み直しの最中・開かなかった）は生きているとみなさない
     * ＝開き直して橋を作り直す（アイコンを押せば直る）。
     */
    boolean pageAlive() {
        return launchAt != 0 && twa != null && session != null && channelReady && navSinceLaunch;
    }

    /** 頁を開く頼みを出してから、橋が開くまで「読み込み中」とみなす長さ（これを過ぎても開かなければ、開き直してよい）。 */
    private static final long LOADING_KEEP_MS = 15000;
    /** 同じ頁を「そのまま前に出した」後、この間にもう一度押されたら、今出ている頁は使えないとみなして開き直す。 */
    private static final long REOPEN_TAP_MS = 8000;
    private long keptAt;

    /**
     * アイコン・日の付かないウィジェット・通知で開かれた時（Main が頁の上に作られた時）、下の頁をそのまま前に出してよいか。
     *  - 読み込み中の頁（頼みを出して 15 秒以内で橋がまだ）: 出す（潰して開き直すと、遅い Chrome では何度でも最初から）
     *  - 橋が開いて頁の読み込みも終わった頁（pageAlive）: 出す。ただし前に「そのまま出した」から 8 秒以内にまた押されたら、今出ている頁は使えない
     *    （Chrome のタブだけ落ちた・別のサイトへ移った・エラーの画面）とみなして開き直す＝復旧の道
     *  - それ以外（前のプロセスの頁・橋が開かなかった頁）: 出さない（片付けて開き直す）
     */
    boolean keepPage() {
        long now = SystemClock.elapsedRealtime();
        if (launchAt != 0 && twa != null && (!channelReady || !navSinceLaunch) && now - launchAt < LOADING_KEEP_MS) return true;
        if (!pageAlive()) return false;
        if (keptAt != 0 && now - keptAt < REOPEN_TAP_MS) {
            keptAt = 0;
            return false;
        }
        keptAt = now;
        return true;
    }

    /**
     * ウィジェットの ↻: 頁が生きていて橋が開いていれば、頁へ {type:'sync-now'} を送る（頁を前に出さず・読み込み直さない）。送れたら true。
     * 頁がこの頼みを知らない（古い頁）時は何も起きない＝呼び手（Refresh）が10秒待って、アプリを開く道へ落ちる。
     */
    boolean syncNow() {
        if (!pageAlive()) return false;
        try {
            return session.postMessage("{\"type\":\"sync-now\"}", null) == androidx.browser.customtabs.CustomTabsService.RESULT_SUCCESS;
        } catch (RuntimeException e) {
            return false;
        }
    }

    /** 頁の読み込みが終わった時に1回だけ呼ぶ（Main が「見えていない間に頼みが通った」時に、閉じてよいか見るため）。 */
    private Runnable pageLoadedCb;

    void whenPageLoaded(Runnable r) {
        pageLoadedCb = r;
    }

    void dropPageLoaded(Runnable r) {
        if (pageLoadedCb == r) pageLoadedCb = null;
    }

    /** TWA を開いている途中か（開く頼みを出してから、Chrome が頁を出す所まで進むまで）。Main が開き直しを無視するのに使う。 */
    boolean isLaunching() {
        long since = SystemClock.elapsedRealtime() - launchAt;
        if (launchAt == 0) return false;
        // 万一「起動した」が来ないままでも、開き直しを無視し続けない（5秒まで）
        if (launching && since < 5000) return true;
        // 起動して session も取れている最初の 10 秒の開き直しは、同じ起動の二重（https の頁を開く連絡が Main へ来た等）とみなす。
        // 二重に起こすと session が外れて橋が放っておかれる（2026-12-18 試験機）
        return session != null && since < 10000;
    }

    /** 今の起動で開いた起動 URL と同じ住所か（押した日の付いた住所は日ごとに違う）。Main が「同じ起動の二重」か「別の日を押した」かを見分けるのに使う。 */
    boolean opens(String url) {
        return startUri != null && startUri.toString().equals(url);
    }

    /**
     * TWA が前に出ていない時（Main が前に出たまま）の、前に出し直し。session が生きていれば同じ launcher で
     * 開く頼みをもう一度出す（橋は外さない・session も作り直さない）。出せない時は false＝呼ぶ側が普通に開き直す。
     */
    boolean refront(Runnable onLaunched) {
        TwaLauncher l = twa;
        if (l == null || startUri == null || !ensureSession()) return false;
        try {
            l.launch(intentBuilder(appContext, startUri), callback, null, () -> {
                Log.line("TWA を前に出し直した（橋はそのまま）");
                if (onLaunched != null) onLaunched.run();
            }, TwaLauncher.CCT_FALLBACK_STRATEGY);
            Log.line("TWA を前に出し直す（橋はそのまま）");
            return true;
        } catch (RuntimeException e) {
            Log.line("TWA の前に出し直しに失敗 " + e.getClass().getSimpleName());
            return false;
        }
    }

    /** Main の動きも同じ TsunaguBridge の記録に残す（橋が外された原因の切り分け用）。 */
    static void note(String s) {
        Log.line(s);
    }

    /**
     * 起動 URL の頁を TWA で開く（主スレッドで呼ぶ）。開けたら（Chrome が頁を出す所まで進んだら）onLaunched を主スレッドで呼ぶ。
     * Chrome が無い等で開けない時は例外が出うる＝呼ぶ側（Main）が先に Chrome の有無を確かめる。
     */
    void open(Activity a, String startUrl, Runnable onLaunched) {
        appContext = a.getApplicationContext();
        Uri startUri = Uri.parse(startUrl);
        this.startUri = startUri;
        origin = Uri.parse(startUri.getScheme() + "://" + startUri.getEncodedAuthority());
        owner = new WeakReference<>(a);
        launch(a, startUri, onLaunched, 1, null);
    }

    /**
     * 起動の1回分。attempt=1 が普通の起動、2 が「頁の読み込みが一度も終わらなかった」時の起こし直し（一度だけ）。
     * 2026-12-16 実機: アプリは生きたまま Chrome だけ止まった（強制停止・メモリ不足）後に開き直すと、
     * TwaLauncher の起動は通るが NAVIGATION_FINISHED が来ず橋が開かなかった（アプリも止めて開き直せば開く）。
     */
    private void launch(Activity a, Uri startUri, Runnable onLaunched, int attemptNo, String reason) {
        launch(a, a.getApplicationContext(), startUri, onLaunched, attemptNo, reason);
    }

    /**
     * a が null の時（入口の画面 Main がもう無い）は、Application の Context から TWA を NEW_TASK で開く（AppBindContext）。
     * 2026-12-18 試験機: Main が起動の 0.8 秒後に閉じ、頼み直しを使い切っても頁を読み込み直せず橋が開かないままだった。
     */
    private void launch(@Nullable Activity a, Context app, Uri startUri, Runnable onLaunched, int attemptNo, String reason) {
        release(attemptNo == 1 ? "開き直し（新しい起動）" : "TWA の起こし直し");   // 古い接続を外し、予約済みの待ち（世代違い）も無効にする
        final int g = gen;
        navSinceLaunch = false;
        launchUri = startUri;
        attempt = attemptNo;
        relaunchReason = reason;
        launchAt = SystemClock.elapsedRealtime();
        requests = 0;
        retries = 0;
        retryPending = false;
        resultState = 0;
        launching = true;
        keptAt = 0;
        // どの道（「起動した」が来ない・頁が読み込まれない・session が取れない…）でも、最後に必ず結果の行を出す
        main.postDelayed(() -> {
            if (g != gen || resultState != 0) return;
            Log.line("起動から " + FINAL_MS + "ms たっても結果が出ない session=" + (session != null)
                    + " twa=" + (twa != null) + " 頁の読み込み=" + (navSinceLaunch ? "終わった" : "来ず"));
            logResult(channelReady);
        }, FINAL_MS);
        // requestPostMessageChannel は Chrome の warmup の後でないと false で断られる（12/16 実機・Chrome を止めた直後）。
        // TwaLauncher は新しい Chrome では warmup を省くので、先に自分で温めておく。
        String provider = androidx.browser.customtabs.CustomTabsClient.getPackageName(app, null);
        if (provider != null) androidx.browser.customtabs.CustomTabsClient.connectAndInitialize(app, provider);
        final TwaLauncher l;
        try {
            // Activity ではなく、Chrome への接続（bind）を Application の Context で持つ Context を渡す（AppBindContext）
            // session id はプロセスごとに変える（2026-12-18 実機と Chromium の ClientManager で確かめた）。
            // TwaLauncher(Context) は固定の id 96375 を使う。id 付きの session は、アプリのプロセスが死んでも Chrome の中に残り、
            // 入れ直し・強制終了の後のアプリは古い session に「つなぎ直し」になる＝橋の部品（PostMessageServiceConnection）が
            // 前のプロセスの受け手を持ったまま（DeadObjectException・橋が開かない・Chrome を止めると直る）。固定の id に戻さない事
            AppBindContext bc = new AppBindContext(app, a);
            l = new TwaLauncher(bc, null, PROCESS_SESSION_ID,
                    new com.google.androidbrowserhelper.trusted.SharedPreferencesTokenStore(bc));
        } catch (RuntimeException e) {
            launching = false;
            throw e;
        }
        twa = l;
        // 起動画面の絵を Chrome へ渡すのは、入口の画面から開く1回目だけ（起こし直し・前に出し直しは今までのフェードのまま）
        SplashHandoff splash = attemptNo == 1 && a != null ? new SplashHandoff(a) : null;
        l.launch(intentBuilder(app, startUri), callback, splash, () -> {
            if (g != gen) return;   // 作り直しなどで古くなった起動
            launching = false;
            ensureSession();
            Log.line("起動した session=" + (session != null) + " 試行=" + attempt
                    + (relaunchReason == null ? "" : " 起こし直しの理由=" + relaunchReason));
            // 頁の読み込みの終わりが、この「起動した」より先に来ていた時（速い頁）は、その時 session が無く頼めていない。
            // session がまだ無い時も含め、頼み直しの予定を必ず組む（retryChannel が session を取り直しながら数秒おきに見る）
            if (navSinceLaunch && !channelReady) {
                boolean r = requestChannel();
                Log.line("起動した後に橋を頼んだ（読み込みの終わりが先に来ていた）=" + r);
                retryChannel(g, r ? BRIDGE_WAIT_MS : RETRY_FAILED_MS);
            }
            // 2026-12-16 実機: 頁が開いたまま（TWA が残っている）でアプリを開き直すと頁は読み込み直されず
            // NAVIGATION_FINISHED が来ない＝橋が開かなかった。起動の直後にも一度頼む（読み込み中なら終わった時にまた頼む）。
            // ただし起動の直後に頼むと、頁がまだ読み込み中で聞き手が居ない時に port が渡って失われる（12/16 実機）。
            // 3秒待っても頁の読み込みの終わり（NAVIGATION_FINISHED）が来ず、橋も開いていない時だけ頼む＝頁が開いたままの時。
            main.postDelayed(() -> {
                if (g == gen && ensureSession() && !navSinceLaunch && !channelReady) {
                    boolean r = requestChannel();
                    Log.line("3秒たっても頁の読み込みが終わらない・橋を頼んだ=" + r);
                }
            }, 3000);
            // 頁の読み込みが一度も終わらず橋も開かない時だけ、TWA を一度だけ起こし直す。
            // 読み込みが終わっていれば（橋だけ開かない）起こし直さず、頼み直し（retryChannel）に任せる。
            main.postDelayed(() -> {
                if (g != gen || channelReady || navSinceLaunch) return;
                if (attempt >= 2) {
                    Log.line("頁の読み込みが終わらず橋も開かない・起こし直しても同じなので諦めた");
                    logResult(false);
                    return;
                }
                relaunch(startUri, "NAVIGATION_FINISHED が" + NO_NAV_WAIT_MS + "ms たっても来ない");
            }, Math.max(0, NO_NAV_WAIT_MS - (SystemClock.elapsedRealtime() - launchAt)));
            if (onLaunched != null) onLaunched.run();
        }, TwaLauncher.CCT_FALLBACK_STRATEGY);
    }

    /**
     * 頁を開く時の指定。端末が明るい設定の時は、上下のバーを和紙の色にする（指定が無いと Chrome の青白い色＝起動画面の絵を
     * Chrome が出している間だけバーの色が変わって見えた）。暗い設定は Chrome の既定のまま。
     */
    private static TrustedWebActivityIntentBuilder intentBuilder(Context c, Uri u) {
        int washi = c.getColor(R.color.ic_bg);
        return new TrustedWebActivityIntentBuilder(u).setColorSchemeParams(androidx.browser.customtabs.CustomTabsIntent.COLOR_SCHEME_LIGHT,
                new androidx.browser.customtabs.CustomTabColorSchemeParams.Builder()
                        .setToolbarColor(washi).setNavigationBarColor(washi).build());
    }

    /** 頁の読み込みが一度も終わらない時の起こし直し（一度だけ）。TwaLauncher を作り直し、Chrome を温め直して開く。 */
    private void relaunch(Uri startUri, String reason) {
        Activity a = owner == null ? null : owner.get();
        if (a != null && (a.isFinishing() || a.isDestroyed())) a = null;
        if (a == null && appContext == null) {
            Log.line("橋が開かない・画面（Main）もアプリの Context も無いので起こし直せない 理由=" + reason);
            logResult(false);
            return;
        }
        // 画面（Main）が閉じていても起こし直す（Application の Context から NEW_TASK で開く）。
        // 2026-12-18 試験機: Main が閉じていたので起こし直さず、頁が前のプロセスの死んだ port を持ったまま同期もリマインダーも止まった
        Log.line("TWA を起こし直す 理由=" + reason + " 画面（Main）=" + (a != null ? "有" : "無（アプリの Context から開く）"));
        logResult(false);
        try {
            launch(a, a != null ? a.getApplicationContext() : appContext, startUri, null, 2, reason);
        } catch (RuntimeException e) {
            Log.line("起こし直しに失敗 " + e.getClass().getSimpleName());
        }
    }

    /**
     * 頁を必ず読み込み直させる住所（起動 URL に読み込み直しの印 tsunagu-reload を足す）。同じ住所だと Chrome が前の頁を
     * 使い回す事がある。頁はこの印を読まない（app.js が見るのは view だけ）。origin は変わらない（Digital Asset Links はそのまま通る）。
     */
    private static Uri reloadUri(Uri u) {
        return u.buildUpon().appendQueryParameter("tsunagu-reload", Long.toString(System.currentTimeMillis())).build();
    }

    /** session が無ければ、部品（TwaLauncher）の中から取り直す。取れれば true。 */
    private boolean ensureSession() {
        if (session == null && twa != null) session = sessionOf(twa);
        return session != null;
    }

    /** 同じ session へ橋を頼む（頼んだ回数も数える）。session が無ければ取り直し、それでも無ければ false。 */
    private boolean requestChannel() {
        if (!ensureSession()) return false;
        requests++;
        try {
            return session.requestPostMessageChannel(origin, origin, new Bundle());
        } catch (RuntimeException e) {
            return false;
        }
    }

    /**
     * 橋がまだ開いていなければ、delay 後に同じ session へ頼み直す（TWA は起こし直さない）。
     * 頼んだあとも開かなければ RETRY_MS 後にまた頼む。MAX_RETRIES 回で諦める。
     */
    private void retryChannel(final int g, long delay) {
        if (retryPending) return;
        retryPending = true;
        main.postDelayed(() -> {
            if (g != gen) return;
            retryPending = false;
            if (channelReady) return;
            int max = attempt < 2 ? MAX_RETRIES_FIRST : MAX_RETRIES;
            if (retries >= max) {
                // 2026-12-18 実機: アプリを入れ直した（adb install -r）後、Chrome は前の頁を読み込み直さずに使い回し、
                // 新しい session へ頼み直しても（結果=true）橋が開かなかった（Chrome ごと止めて開き直すと 2 秒で開いた）。
                // 頁は前のアプリの死んだ port を持ったまま送れない＝頁を読み込み直させる（新しい session・住所に印を足して新しい頁にする）。
                // 条件は「まだ起こし直していない（試行=1）」だけ。頼み直しの道（retryChannel）は頁の読み込みが終わった時と
                // 「起動した」の後からしか組まれないので、頁の読み込みの有無では分けない。住所は launch が持つ最後の住所を使う。
                Uri u = startUri != null ? startUri : launchUri;
                Log.line("頼み直しを使い切った 試行=" + attempt + " 頁の読み込み=" + (navSinceLaunch ? "終わった" : "来ず")
                        + " 起動の住所=" + (u != null ? "有" : "無") + " 版=" + REV);
                if (attempt < 2 && u != null) {
                    Log.line("橋が開かない・同じ session へ頼み直し " + retries + " 回・頁を読み込み直す（新しい session で開き直す）");
                    relaunch(reloadUri(u), "頁は読み込み済みなのに橋が開かない（頼み直し " + retries + " 回）");
                    return;
                }
                Log.line("橋が開かないまま諦めた（同じ session へ頼み直し " + retries + " 回"
                        + (attempt >= 2 ? "・頁を読み込み直しても開かない）" : "・起動の住所が無く読み込み直せない）"));
                logResult(false);
                return;
            }
            retries++;
            boolean r = requestChannel();
            Log.line("橋が開かない・頼み直し " + retries + "/" + max + " 結果=" + r
                    + (session == null ? "（session が無い・部品の中にも見つからない）" : ""));
            retryChannel(g, r ? RETRY_MS : RETRY_FAILED_MS);
        }, delay);
    }

    /** 起動1回分の結果の行（開いた時・諦めた時・起こし直す前に1回だけ）。 */
    private void logResult(boolean opened) {
        if (resultState == 2 || (resultState == 1 && !opened)) return;
        resultState = opened ? 2 : 1;
        Log.line("橋の結果 開いた=" + opened + " 試行=" + attempt + " 頼んだ回数=" + requests
                + " 頁の読み込み=" + (navSinceLaunch ? "終わった" : "来ず")
                + " 起動から=" + (SystemClock.elapsedRealtime() - launchAt) + "ms"
                + " 起こし直し=" + (attempt >= 2 ? "した（" + relaunchReason + "）" : "なし") + " 版=" + REV);
    }

    /**
     * 部品の接続を外す（開き直す時・起こし直す時）。予約済みの待ち（橋の頼み・起こし直し）も無効になる。
     * 橋が開かないまま外す時は、予約済みの待ちが消えて結果の行が出なくなるので、ここで先に出す。
     * 2026-12-18 実機（試験機）: 「起動した」の 1.6 秒後に外されて、橋の頼みも結果の行も出ないまま放っておかれた。
     */
    void release(String why) {
        if (launchAt != 0 && !channelReady) {
            Log.line("接続を外す 理由=" + why + " session=" + (session != null));
            logResult(false);
        }
        gen++;
        if (twa != null) {
            twa.destroy();
            twa = null;
        }
        session = null;
        channelReady = false;
        retryPending = false;
        launching = false;
    }

    /**
     * TwaLauncher の中の session（private）を読む。部品に取り出す口が無いため（読めない時は null＝頁は開くが橋は開かない）。
     * 部品の版（androidbrowserhelper 2.5.0）に合わせた名前なので、版を上げる時は確かめる。
     */
    private static CustomTabsSession sessionOf(TwaLauncher l) {
        try {
            java.lang.reflect.Field f = TwaLauncher.class.getDeclaredField("mSession");
            f.setAccessible(true);
            return (CustomTabsSession) f.get(l);
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * TwaLauncher に渡す Context。Chrome への接続（bindService）を、Activity ではなく Application の Context で持たせる。
     * Activity の Context で bind すると、その Activity（Main）が終わった時に Android が接続を強制的に外し
     * （「Activity has leaked ServiceConnection」）、Chrome の session が切れて onMessageChannelReady が来なくなる。
     * 2026-12-18 試験機: Main が起動の 85ms 後に終わり、requestPostMessageChannel は true・origin の確認も true なのに橋が開かなかった。
     * 画面を出す startActivity だけは、起動した Activity が生きていればそれで（TWA を今までどおり同じ task の上に出す）、
     * 無ければ NEW_TASK で出す。Activity は弱い参照で持つ（終わった Activity を抱え込まない）。
     */
    private static final class AppBindContext extends android.content.ContextWrapper {
        private final WeakReference<Activity> activity;

        /** a は無くてよい（null＝画面が無い・NEW_TASK で出す）。 */
        AppBindContext(Context app, @Nullable Activity a) {
            super(app);
            activity = new WeakReference<>(a);
        }

        @Override
        public void startActivity(android.content.Intent intent) {
            startActivity(intent, null);
        }

        @Override
        public void startActivity(android.content.Intent intent, Bundle options) {
            // 起動画面（Main）から頁へは、横へ滑らせずにフェードで移る。部品（TwaLauncher）は指定を渡さないのでここで足す
            // 起動画面の絵を Chrome へ渡せた時は、Chrome が同じ絵を出して自分で薄くして消す＝切り替えの動きは付けない
            if (options == null) {
                boolean handed = intent.hasExtra(TrustedWebActivityIntentBuilder.EXTRA_SPLASH_SCREEN_PARAMS);
                options = android.app.ActivityOptions.makeCustomAnimation(this,
                        handed ? 0 : R.anim.page_in, handed ? 0 : R.anim.page_out).toBundle();
            }
            Activity a = activity.get();
            if (a != null && !a.isFinishing() && !a.isDestroyed()) {
                a.startActivity(intent, options);
            } else {
                intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
                super.startActivity(intent, options);
            }
        }
    }

    /** logcat の1行（秘密は出さない）。 */
    private static final class Log {
        static void line(String s) {
            android.util.Log.i(TAG, s);
        }
    }

    // ---------- Chrome から ----------
    private final CustomTabsCallback callback = new CustomTabsCallback() {
        @Override
        public void onNavigationEvent(int navigationEvent, @Nullable Bundle extras) {
            if (navigationEvent != NAVIGATION_FINISHED) return;
            navSinceLaunch = true;
            Runnable cb = pageLoadedCb;
            pageLoadedCb = null;
            if (cb != null) cb.run();
            // 頁を読み込み直すたびに橋も作り直し（頁は最初の連絡の port を取り直す）
            channelReady = false;
            retries = 0;
            long ms = SystemClock.elapsedRealtime() - launchAt;
            // 「起動した」の行（session を取る所）より先に来る事がある。部品の中の session は起動の前に出来ている。
            // 取れなくても、頼み直しの予定は必ず組む（retryChannel が session を取り直しながら数秒おきに見る）
            boolean r = requestChannel();
            if (session == null) {
                Log.line("頁の読み込みが終わった・session がまだ無いので橋は頼めない（取れ次第頼む） twa=" + (twa != null)
                        + " 起動から=" + ms + "ms");
                retryChannel(gen, RETRY_FAILED_MS);
                return;
            }
            Log.line("頁の読み込みが終わった・橋を頼んだ=" + r + " 起動から=" + ms + "ms");
            // 開かない／断られた時は、同じ session に頼み直す（TWA は起こし直さない）
            retryChannel(gen, r ? BRIDGE_WAIT_MS : RETRY_FAILED_MS);
        }

        @Override
        public void onRelationshipValidationResult(int relation, @NonNull Uri requestedOrigin, boolean result, @Nullable Bundle extras) {
            Log.line("origin の確認 relation=" + relation + " 結果=" + result);
        }

        @Override
        public void onMessageChannelReady(@Nullable Bundle extras) {
            channelReady = true;
            Log.line("橋が開いた 起動から=" + (SystemClock.elapsedRealtime() - launchAt) + "ms");
            logResult(true);
            try {
                String ready = new JSONObject().put("type", "ready").put("app", "io.github.kobaaiapps.musubi").put("version", 1).toString();
                session.postMessage(ready, null);
            } catch (Exception ignored) {
                // 頁は port を受けた時点で接続とみなす（ready が来なくても動く）
            }
        }

        @Override
        public void onPostMessage(@NonNull String message, @Nullable Bundle extras) {
            // ウィジェットへ渡す予定表の写しは Relay へ回さず、保存してウィジェットを描き直す（type 無し＝送る頼み）。
            // 大きな写しを主スレッドで読み書きしない＝Widgets が1本の裏の thread で来た順に処理する
            String type = io.github.kobaaiapps.musubi.core.Msg.typeOf(message);
            if ("widget".equals(type)) {
                if (appContext != null) Widgets.saveAsync(appContext, message);
                if (session != null && channelReady) session.postMessage("{\"type\":\"widget-ok\"}", null);
                return;
            }
            // リマインダーの一覧（版5）も Relay へ回さず、保存して AlarmManager に予約し直す
            if ("alarms".equals(type)) {
                if (appContext != null) Alarms.save(appContext, message);
                if (session != null && channelReady) session.postMessage("{\"type\":\"alarms-ok\"}", null);
                return;
            }
            // 主スレッドで来る。通信は別のスレッドで
            Context ctx = appContext;
            pool.execute(() -> {
                String result = Relay.handle(ctx, message);
                if (result != null) main.post(() -> reply(result));
            });
        }
    };

    /** 橋が開いていれば頁へ送る（BackupPick・BackupJob から状態の変化を知らせる）。どの thread から呼んでもよい。 */
    void post(String message) {
        if (message == null) return;
        main.post(() -> reply(message));
    }

    private void reply(String result) {
        if (result == null || session == null || !channelReady) return;   // 橋が閉じた後（頁が読み直された等）は返せない
        try {
            session.postMessage(result, null);
        } catch (RuntimeException ignored) {
            // 橋が切れた
        }
    }
}
