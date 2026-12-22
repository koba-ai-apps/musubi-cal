package io.github.kobaaiapps.musubi;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.Window;
import android.view.WindowManager;

import io.github.kobaaiapps.musubi.core.DayLink;
import io.github.kobaaiapps.musubi.core.Plan;

/**
 * ウィジェットの ↻（更新）。サーバーが無いので、頁に同期してもらう。
 *  - 頁が生きていて橋が開いている時: 頁を前に出さず・読み込み直さずに、橋で {type:'sync-now'} を送る。頁は確かめ合いをして予定表の写しをすぐ送り直す
 *    （Widgets.save が受け取った時刻を進める＝ウィジェットの頭の時刻が新しくなる）。写しが来たらこの画面は黙って閉じる。
 *  - 頁が生きていない・橋が無い・送れない・10 秒たっても写しが来ない（この頼みを知らない古い頁）: 今までの「アプリを開いて読み込み直す」
 *    （今日の日を開く道＝Main へ ?d=今日の VIEW）へ落ちる。
 * 画面は透明の 1x1 の点で、触りも受けない（ホーム画面はそのまま見える・上下のバーも変わらない・押した後も頁は前に出ない）。Main とは別の task（taskAffinity が空）＝頁の task を前に出さない。
 * 10 秒の間 foreground に居るので、落ちる道の startActivity も裏からの起動の制限に当たらない。
 * 受け手（BroadcastReceiver）にはしない: 押さずに裏で動く受け手は画面を開けず、押した時に開けるのはホーム画面のアプリが許しを渡すから（端末のメーカーしだい）。
 */
public class Refresh extends Activity {
    private static final long WAIT_MS = 10_000;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean done;
    private final Runnable giveUp = () -> fallback("10 秒たっても写しが来ない");

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        shrinkWindow();
        Widgets.onFeedSaved(() -> handler.post(this::succeeded));          // 送る前に付ける（返事が速くても取りこぼさない）
        if (!Bridge.I.syncNow()) {
            fallback("頁が生きていない・橋が開いていない・送れない");
            return;
        }
        Bridge.note("Refresh: 橋で sync-now を送った（頁は前に出さない）");
        handler.postDelayed(giveUp, WAIT_MS);
    }

    /**
     * 窓を画面の真ん中の 1x1 の点にする（触りも受けない・暗くしない）。上下のバーに掛からないので、バーの色もアイコンの明暗もホーム画面のまま。
     * 全画面の透明の窓だと、バーの地を描かない窓がバーの下に来て、↻ を待つ間だけ上下が黒くなった（Android 15 のエミュレータで再現）。
     */
    private void shrinkWindow() {
        Window w = getWindow();
        w.getDecorView();   // 先に窓の中身を組ませる（後から組まれると、指定した大きさが上書きされうる）
        w.addFlags(WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE | WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE);
        w.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
        WindowManager.LayoutParams p = w.getAttributes();
        p.width = 1;
        p.height = 1;
        p.gravity = Gravity.CENTER;
        w.setAttributes(p);
    }

    /** 開いている最中にもう一度押された: 待ちを続ける（二重に送らない）。 */
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
    }

    private void succeeded() {
        if (done) return;
        done = true;
        Bridge.note("Refresh: 頁から写しが来た・黙って閉じる");
        finish();
        overridePendingTransition(0, 0);
    }

    /** 今までの道: アプリを開いて、今日の日を開く（頁が開いたままでも片付けて読み込み直す＝頁が写しを渡し直す）。 */
    private void fallback(String why) {
        if (done) return;
        done = true;
        Bridge.note("Refresh: アプリを開いて読み込み直す 理由=" + why);
        try {
            Uri url = Uri.parse(DayLink.url(getString(R.string.start_url), Plan.today()));
            startActivity(new Intent(Intent.ACTION_VIEW, url).setClass(this, Main.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (RuntimeException e) {
            Bridge.note("Refresh: 開けなかった " + e.getClass().getSimpleName());
        }
        finish();
        overridePendingTransition(0, 0);
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        Widgets.onFeedSaved(null);
        super.onDestroy();
    }
}
