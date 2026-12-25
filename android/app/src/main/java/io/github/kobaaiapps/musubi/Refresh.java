package io.github.kobaaiapps.musubi;

import android.app.Activity;
import android.content.Context;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.Toast;

/**
 * ウィジェットの ↻（更新）。サーバーが無いので、頁に同期してもらう。アプリの画面は出さない（2026-12-25 の決め）。
 *  - 頁が生きていて橋が開いている時: 橋で {type:'sync-now'} を送ってすぐ閉じる。頁は確かめ合いをして予定表の写しをすぐ送り直す
 *    （Widgets.save が受け取った時刻を進める＝ウィジェットの頭の時刻が新しくなる）。
 *  - 頁が生きていない・送れない・LATE_MS たっても写しが来ない: 同期はできないので、アプリを開くと更新される事を短い案内（Toast）で出す。
 * 返事をこの画面で待たない: 1.0.18 までは 10 秒まで前に居座って待ち、その間ホーム画面が止まって見えた。続けて押すと、前の画面の後始末
 * （onDestroy）が次の画面の待ちまで外し、返事が来ているのに 10 秒後にアプリが開いた（2026-12-25 試験機 の記録）。
 * Main とは別の task（taskAffinity が空）＝頁の task を前に出さない。onCreate の中で閉じるので、窓は出ない。
 */
public class Refresh extends Activity {
    /** 返事を待つ長さ（ふつう 0.1 秒で来る）。 */
    private static final long LATE_MS = 3_000;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    /** 返事が来ない時の案内（続けて押しても1つだけ＝押すたびに予約し直す）。 */
    private static Runnable late;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        Context app = getApplicationContext();
        if (late != null) MAIN.removeCallbacks(late);
        Runnable mine = () -> tell(app, "写しが来ない");
        late = mine;
        Widgets.onFeedSaved(() -> {                 // 送る前に付ける（返事が速くても取りこぼさない）。前に押した分の返事でも、写しは新しい
            MAIN.removeCallbacks(mine);
            Bridge.note("Refresh: 頁から写しが来た");
        });        // 外さない（外すと、続けて押した次の待ちまで消える）
        MAIN.postDelayed(mine, LATE_MS);
        if (Bridge.I.syncNow()) {
            Bridge.note("Refresh: 橋で sync-now を送った（頁は前に出さない）");
        } else {
            MAIN.removeCallbacks(mine);
            tell(app, "頁が生きていない・橋が開いていない・送れない");
        }
        finish();
        overridePendingTransition(0, 0);
    }

    private static void tell(Context app, String why) {
        Bridge.note("Refresh: 同期できない 理由=" + why);
        Toast.makeText(app, R.string.refresh_closed, Toast.LENGTH_LONG).show();
    }
}
