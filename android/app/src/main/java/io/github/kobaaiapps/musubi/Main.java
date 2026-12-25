package io.github.kobaaiapps.musubi;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.ResolveInfo;
import android.graphics.Typeface;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.Arrays;
import java.util.List;

import io.github.kobaaiapps.musubi.core.DayLink;

/**
 * 入口。起動すると TWA で起動 URL の頁（家族の予定表の画面）を開く。画面の中身は頁が持つ。
 * 1.0.3: この画面の窓は不透明で、地は和紙・真ん中にアプリのアイコン（テーマ AppTheme の windowBackground＝drawable/launch_bg）＝
 * 頁が前に出るまでの起動画面（Android 12 以上はシステムの起動画面と同じ絵）。前は透明で、開くと透明の画面だけが見えていた。
 * 自前の文とボタンが見えるのは、頁を開けない時の案内（Chrome が無い・ネットにつながっていない・開くのに失敗した）と、
 * 開く頼みを出して 1 秒たっても頁（TWA）が前に出ない時の「開いています…」だけ。
 * 頁から戻る（戻るボタン）とこの画面も閉じる（アプリを終える）。ウィジェットを押すと、また頁を開く。
 */
public class Main extends Activity {
    private static final List<String> CHROME = Arrays.asList(
            "com.android.chrome", "com.chrome.beta", "com.chrome.dev", "com.chrome.canary");
    /** 頁（TWA）が前に出るまで、この時間は自前の画面を出さない。 */
    private static final long HINT_DELAY_MS = 1000;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private LinearLayout root;
    private TextView message;
    private Button open;
    /** 頁を出す所まで進んだ（以後この画面へ戻ってきたら閉じる）。 */
    private boolean launched;
    /** 頁から戻ってきて終える所（この時だけ橋を外す）。 */
    private boolean returned;
    /** onRestart が来て、まだ onNewIntent か onResume で決めていない（頁から戻ったか・頁が開いたまま押されたか） */
    private boolean restarted;
    /** この画面が前に居ない（TWA が前に出た・他のアプリへ移った）。 */
    private boolean paused;
    /** onStop から onStart まで（画面が見えていない）。頁を開く頼みが通った時に、もう見えていなければ閉じる。 */
    private boolean stopped;
    /** この画面が前に出ている間の見張り（段ごとに予約する）。TWA が前に出れば onPause で全部消える。 */
    private final Runnable hint = () -> {
        if (!front()) return;
        Bridge.note("Main が前に出たまま 1 秒たった（頁が前に出ない）・案内を出す isLaunching=" + Bridge.I.isLaunching());
        show(R.string.opening, false);
        handler.postDelayed(this.refront, REFRONT_DELAY_MS);
    };
    private final Runnable refront = () -> {
        if (!front()) return;
        // 開く頼みの最中でも、Main が前に出ている＝頁は前に居ない。同じ session で出し直し、出せなければ開き直す
        boolean again = Bridge.I.refront(this::onLaunched);
        Bridge.note("Main が前に出たまま・頁を前に出し直す 同じ接続で=" + again);
        if (!again) startOpen();
        handler.postDelayed(this.giveUp, GIVE_UP_DELAY_MS);
    };
    private final Runnable giveUp = () -> {
        if (!front()) return;
        Bridge.note("Main が前に出たまま・出し直しても頁が出ない・「もう一度開く」を出す");
        show(R.string.open_failed, true);
    };
    private static final long REFRONT_DELAY_MS = 1500;
    private static final long GIVE_UP_DELAY_MS = 3000;

    /** 頁を開く頼みが Chrome に通った。もう画面が見えていなければ（頼みの前にホームへ出た等）、ここで閉じる。 */
    private void onLaunched() {
        launched = true;
        // 頼みが通った時にもう見えていない（頼みの前にホームへ出た・画面が消えた）時は、頁が本当に出たか分からない
        // （裏からの起動を OS が止めることがある）＝まだ閉じない。頁の読み込みが終わった（＝頁は task の上に居る）時に閉じる
        if (stopped) Bridge.I.whenPageLoaded(pageLoaded);
    }

    /** 頁の読み込みが終わった（Bridge から）。画面がもう見えていなければ、頁は task の上に居る＝ここで閉じる。 */
    private final Runnable pageLoaded = this::closeWhenCovered;

    /** この画面が前に出ていて、終わろうとしていない（見張りが動いてよい）。 */
    private boolean front() {
        return !paused && !isFinishing() && !isDestroyed() && !errorShown;
    }

    /** 「開けない」系の案内（Chrome が無い・オフライン・開けなかった）が出ている。ボタンで開き直すまで見張りは止める。 */
    private boolean errorShown;

    /**
     * 見張りを最初の段から予約し直す。Main が前に出ている間は、必ず「頁が前に出る」か「案内が見える」のどちらかにする
     * （透明の窓のまま止まらない）: 1 秒で案内 → 2.5 秒で頁を出し直す → 5.5 秒で「もう一度開く」。
     */
    private void armWatch() {
        handler.removeCallbacksAndMessages(null);
        handler.postDelayed(hint, HINT_DELAY_MS);
    }

    /** task を片付けて開き直した印（二度は片付けない）。 */
    private static final String EXTRA_CLEAN = "io.github.kobaaiapps.musubi.clean-task";

    static {
        // 2026-12-18: アプリの更新（共通の部品）。道は組む時の設定（BuildConfig＝app/build.gradle の update.repo・update.app）から。
        // 空＝切（私たちの組み）。配り口の道（Update.HOSTS）は、むす日では使わない＝読む先を空にして聞きに行かない。
        io.github.kobaaiapps.update.Update.useHosts(new String[0]);
        io.github.kobaaiapps.update.Release.use(BuildConfig.UPDATE_RELEASE_REPO, BuildConfig.UPDATE_RELEASE_APP);
    }

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        launched = b != null && b.getBoolean(STATE_LAUNCHED);      // 画面の作り直し（回転・明暗）をまたぐ
        // アプリのプロセスが止まった（強制終了・入れ直し・メモリ不足）のに、task には前のプロセスで開いた頁（Chrome の TWA の画面）が
        // 残っていると、Main はその上に作られる（isTaskRoot=false）。そのまま TWA を開くと Chrome が残った頁を前に出して Main を閉じ
        // （onDestroy isFinishing=true・finish() は呼ばれず）、頁は前のプロセスの死んだ port を持ったまま橋が開かなかった（2026-12-18 試験機）。
        // このプロセスでまだ頁を開いていない時だけ、task ごと片付けて Main を開き直す（頁は新しく読み込まれる）。
        //
        // 2026-12-21（試験機「開いたと思ったら一度消えて、また表示される」）: Main は頁（TWA）が前に出たら自分で閉じる（onStop）＝task の底に残さない。
        // 底に Main が居ると、アイコン・ウィジェット・通知で開くたびに singleTask が頁を片付けて（clear-task-stack）Main へ戻し、頁を開き直していた
        // （開いている頁が一瞬見える → 消える → 和紙の画面 → 頁が読み込み直されて出る）。底に Main が居なければ singleTask は Main を頁の上に新しく作る＝
        // ここで決める: このプロセスが開いた頁が生きていて（橋も開いている）、日の付かない開き方なら、何もせず閉じる（下の頁がそのまま前に出る）。
        // 日の付いた開き方（ウィジェットの日）・橋が開いていない頁・前のプロセスの頁は、task ごと片付けて開き直す（頁を読み込み直す）。
        if (b == null && !isTaskRoot() && !getIntent().getBooleanExtra(EXTRA_CLEAN, false)) {
            boolean day = DayLink.dayOf(dataOf(getIntent())) != null;
            if (!day && Bridge.I.keepPage()) {
                Bridge.note("Main の onCreate isTaskRoot=false taskId=" + getTaskId() + " action=" + getIntent().getAction()
                        + "・開いている（か読み込み中の）頁はそのまま・何もせず閉じる");
                finish();
                noTransition();
                return;
            }
            Bridge.note("Main の onCreate isTaskRoot=false taskId=" + getTaskId() + " 日付き=" + day + " 新しいプロセス=" + Bridge.I.isFresh()
                    + "・頁が task に残っている・task を片付けて開き直す");
            Intent i = new Intent(getIntent());
            i.setClass(this, Main.class);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
            i.putExtra(EXTRA_CLEAN, true);
            try {
                startActivity(i);
                finish();
                return;
            } catch (RuntimeException e) {
                Bridge.note("task の片付けに失敗 " + e.getClass().getSimpleName() + "・そのまま開く");
            }
        }
        // 2026-12-18: 公開の組み（更新の道あり）の時だけ: 1日1回の予約・開いた時の確かめ・「更新があります」の通知。切なら何もしない
        io.github.kobaaiapps.update.Updater.language(this, "ja");   // このアプリは日本語だけ（更新の通知と画面も）
        io.github.kobaaiapps.update.Updater.atOpen(this);
        float d = getResources().getDisplayMetrics().density;
        int pad = (int) (24 * d);
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        root.setPadding(pad, pad * 3, pad, pad);
        root.setBackgroundColor(getColor(R.color.widget_bg));
        root.setVisibility(android.view.View.INVISIBLE);   // 案内が要るまで出さない＝窓の地（起動画面のアイコン）が見える（show で出す）

        TextView title = new TextView(this);
        title.setText(R.string.app_name);
        title.setTextSize(24);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setTextColor(getColor(R.color.widget_text));
        root.addView(title);

        message = new TextView(this);
        message.setTextSize(18);
        message.setTextColor(getColor(R.color.widget_text));
        message.setLineSpacing(0, 1.3f);
        LinearLayout.LayoutParams mp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        mp.topMargin = pad;
        root.addView(message, mp);

        open = new Button(this);
        open.setTextSize(18);
        open.setMinHeight((int) (56 * d));
        open.setOnClickListener(v -> tryOpen(true));
        LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        bp.topMargin = pad;
        root.addView(open, bp);

        setContentView(root);
        message.setText(R.string.opening);
        open.setText(R.string.open_retry);
        open.setVisibility(android.view.View.GONE);

        // 最初の起動（画面の作り直しでない時）は、そのまま頁を開く
        if (b == null) tryOpen(false);
    }

    /**
     * ウィジェットを押した時など（この画面が残っていた時）。
     * 開く頼みを出している最中なら、もう頁が前に出てくるので何もしない（二重に起こすと開き直して見える）。
     * 頁が既に前に出ていれば、この画面は呼ばれない（呼ばれた時は singleTask が TWA を片付けた後なので、開き直しが要る）。
     * ウィジェットで日（月の升目・一覧の日の行・今日の見出し）を押した時は、Intent の住所に ?d=YYYY-MM-DD が付いている
     * （core/DayLink）＝開く頁の住所は起動 URL にその日を付けた物（頁が読んでその日を開く）。日の付かない押下（題・アイコン）は起動 URL のまま。
     * 別の日を押した時は、開く最中・開いた直後（10 秒）でも開き直す（同じ住所の二重だけ無視する）。
     */
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        // 住所は出さない（action と、住所付きかだけ）
        String url = openUrl();
        boolean day = DayLink.dayOf(dataOf(intent)) != null;
        // 頁が開いたまま押された時は onRestart が先に来ている（restarted）＝singleTask が頁（TWA）を片付けた後なので、必ず開き直す。
        // onRestart の後に onNewIntent が来た＝頁から戻ったのではない（onResume で終えない）。
        boolean cleared = restarted;
        restarted = false;
        // 日の付かない開き直しは、開く最中・開いた直後は二重とみなす。日の付いた物は、今開いている住所と同じ時だけ二重（頁が片付けられた後は二重でない）
        boolean ignore = !cleared && Bridge.I.isLaunching() && (!day || Bridge.I.opens(url));
        Bridge.note("Main の onNewIntent action=" + intent.getAction() + " data付き=" + (intent.getData() != null) + " 日付き=" + day
                + " 頁が片付け済み=" + cleared + (ignore ? " 起動の最中なので無視" : " 開き直す"));
        if (ignore) return;
        launched = false;
        tryOpen(false);
    }

    @Override
    protected void onResume() {
        super.onResume();
        paused = false;
        // 呼ぶ順は onRestart → onStart → onNewIntent → onResume。onRestart の後に onNewIntent が来なかった＝頁から戻ってきた＝アプリを終える
        // （onRestart の中で終えると、続けて来る onNewIntent（頁が開いたままウィジェットを押した）で開き直せず、橋も外れた・2026-12-21 査読）
        if (restarted) {
            restarted = false;
            returned = true;
            finish();
            return;
        }
        Bridge.note("Main の onResume launched=" + launched + " 開く最中=" + Bridge.I.isLaunching()
                + " 案内=" + (root.getVisibility() == android.view.View.VISIBLE) + " isFinishing=" + isFinishing());
        // 前に出た＝頁（TWA）が前に居ない。出てくるか案内が見えるまで見張る（ランチャー・最近使ったアプリから戻った時も）
        if (front()) armWatch();
    }

    /** 終わる原因の切り分け用: アプリの中から finish() された時だけここを通る（Android が task ごと片付けた時は通らない）。 */
    @Override
    public void finish() {
        StackTraceElement[] st = new Throwable().getStackTrace();
        StringBuilder sb = new StringBuilder();
        for (int i = 1; i < Math.min(st.length, 5); i++) sb.append(' ').append(st[i].getClassName()).append('.').append(st[i].getMethodName());
        Bridge.note("Main の finish() が呼ばれた 呼び出し元=" + sb);
        super.finish();
    }

    @Override
    protected void onStop() {
        Bridge.note("Main の onStop launched=" + launched + " isFinishing=" + isFinishing() + " taskId=" + getTaskId()
                + " isTaskRoot=" + isTaskRoot());
        super.onStop();
        stopped = true;
        closeWhenCovered();
    }

    @Override
    protected void onStart() {
        super.onStart();
        stopped = false;
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        out.putBoolean(STATE_LAUNCHED, launched);
    }

    private static final String STATE_LAUNCHED = "io.github.kobaaiapps.musubi.launched";

    /** 何もせず閉じる時の窓の切り替えのアニメを消す（テーマで消してあるが、Android 14 の「閉じる」の既定の動きも念のため）。 */
    private void noTransition() {
        if (android.os.Build.VERSION.SDK_INT >= 34) overrideActivityTransition(OVERRIDE_TRANSITION_CLOSE, 0, 0);
        else overridePendingTransition(0, 0);
    }

    /**
     * 頁（TWA）が前に出たら、この画面は閉じる（task の底に残さない・前の予定表 android-cal の入口と同じ作り）。底に残すと、アイコン・ウィジェット・通知で
     * 開くたびに singleTask が頁を片付けて開き直す（上の onCreate の説明）。頁から戻る（Back）と task が空になり、次のアイコンは新しく開く。
     * 画面の作り直し（回転・明暗）の時は閉じない。頁を開く頼みを出す前に他へ移った時は、頼みが通った所（launched）でも見る。
     */
    private void closeWhenCovered() {
        if (!launched || !stopped || errorShown || isFinishing() || isDestroyed() || isChangingConfigurations()) return;
        Bridge.note("Main の頁が前に出た・この画面は閉じる（task の底に残さない）");
        finish();
    }

    @Override
    protected void onPause() {
        paused = true;
        handler.removeCallbacksAndMessages(null);
        Bridge.note("Main の onPause（頁が前に出た・または他へ移った）");
        super.onPause();
    }

    @Override
    protected void onRestart() {
        super.onRestart();
        Bridge.note("Main の onRestart launched=" + launched);
        // 頁から戻ってきたか、頁が開いたままウィジェットが押されたか。どちらかは続けて onNewIntent が来るかで決まる（onResume で見る）
        if (launched) restarted = true;
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        Bridge.I.dropPageLoaded(pageLoaded);
        Bridge.note("Main の onDestroy isFinishing=" + isFinishing() + " 頁から戻った=" + returned);
        // 橋は頁（TWA）が前に出ている間は要る。Main が理由の分からない所で終わった時に外すと、頁が生きたまま
        // 橋だけ放っておかれる（2026-12-18 試験機）。外すのは、頁から戻って終える時だけ（次の起動でも外れる）
        if (returned) Bridge.I.release("頁から戻って Main を終えた");
        super.onDestroy();
    }

    /** force: 押された時（ネットが無くても開いてみる＝頁が前に覚えた分を出せるかもしれない）。 */
    private void tryOpen(boolean force) {
        if (!hasChrome()) {
            show(R.string.no_chrome, false);
            return;
        }
        if (!force && !online()) {
            show(R.string.offline, true);
            return;
        }
        // 自前の画面は出さない。1 秒たっても頁が前に出ない時だけ「開いています…」を出す（案内が出ていれば文だけ替える）
        if (root.getVisibility() == android.view.View.VISIBLE) show(R.string.opening, false);
        if (front()) armWatch();
        startOpen();
    }

    /** 頁（TWA）を開く頼みを出す（Bridge が session ごと作り直す）。 */
    private void startOpen() {
        launched = false;       // 新しく開く頼み＝通るまでは「頁が前に出た」とみなさない
        try {
            Bridge.I.open(this, openUrl(), this::onLaunched);
        } catch (RuntimeException e) {
            show(R.string.open_failed, true);
        }
    }

    private static String dataOf(Intent i) {
        return i == null || i.getData() == null ? null : i.getData().toString();
    }

    /** 開く頁の住所: 押された日が付いていればその日の付いた起動 URL・無ければ起動 URL（渡された住所そのものは使わない）。 */
    private String openUrl() {
        return DayLink.target(getString(R.string.start_url), dataOf(getIntent()));
    }

    private void show(int text, boolean retry) {
        errorShown = text != R.string.opening;   // 案内（開けない）が出ている間は見張りが文を上書きしない
        if (root.getVisibility() != android.view.View.VISIBLE) {
            // 1.0.3: 上下のバーは起動画面の和紙の色（テーマ）＝案内の地（暗い設定では暗い）に合わせ直す
            int bg = getColor(R.color.widget_bg);
            getWindow().setStatusBarColor(bg);
            getWindow().setNavigationBarColor(bg);
            boolean night = (getResources().getConfiguration().uiMode & android.content.res.Configuration.UI_MODE_NIGHT_MASK)
                    == android.content.res.Configuration.UI_MODE_NIGHT_YES;
            int light = android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            android.view.WindowInsetsController wic = getWindow().getInsetsController();
            if (wic != null) wic.setSystemBarsAppearance(night ? 0 : light, light);
        }
        root.setVisibility(android.view.View.VISIBLE);
        message.setText(text);
        open.setVisibility(retry ? android.view.View.VISIBLE : android.view.View.GONE);
    }

    private boolean online() {
        ConnectivityManager cm = getSystemService(ConnectivityManager.class);
        Network n = cm == null ? null : cm.getActiveNetwork();
        NetworkCapabilities c = n == null ? null : cm.getNetworkCapabilities(n);
        return c != null && c.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
    }

    /** TWA を開ける Chrome があるか（CustomTabsService を持つ Chrome）。 */
    private boolean hasChrome() {
        Intent i = new Intent("android.support.customtabs.action.CustomTabsService");
        for (ResolveInfo r : getPackageManager().queryIntentServices(i, 0)) {
            if (r.serviceInfo != null && CHROME.contains(r.serviceInfo.packageName)) return true;
        }
        return false;
    }
}
