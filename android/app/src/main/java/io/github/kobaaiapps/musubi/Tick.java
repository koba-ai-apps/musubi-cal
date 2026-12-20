package io.github.kobaaiapps.musubi;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import java.time.ZoneId;
import java.time.ZonedDateTime;

import io.github.kobaaiapps.musubi.core.Feed;
import io.github.kobaaiapps.musubi.core.Plan;

/**
 * ウィジェットを、アプリ（頁）を開かなくても描き直す時刻の予約と受け口。
 * 描く元は端末の今（日付・時刻）なので、日付が変わった時と、今日の予定が始まる・終わる時に描き直せばよい。
 *   ・AlarmManager の setWindow（正確な時刻の許可は要らない・API 19 から＝minSdk 30 で使える）で、次の境目（翌日の 0 時・今日の次の予定の始まり／
 *     終わり）から窓 WINDOW_MS（5 分）の中に自分を起こす。窓はこの値で頼むが、Android 14 のエミュレータで dumpsys alarm を見ると 5 分の窓は 10 分に延びていた（Android 12 以上は 10 分未満の窓を 10 分にする）＝境目から最大 10 分遅れうる。
 *     setWindow は Doze（端末が長く使われていない間の節電）の間は延ばされ、使い始めた時に届く（そのため 30 分ごとの updatePeriodMillis も残す）。
 *   ・日付が変わった知らせ（ACTION_DATE_CHANGED）は Android 8 以降はマニフェストの受け手に届かない（暗黙の知らせの制限）ので頼らない。
 *     日付の変わり目は上の予約（翌日の 0 時）で受ける。時間帯・時刻が変わった（端末の設定・旅行）時の TIMEZONE_CHANGED・TIME_SET はマニフェストの受け手に届く。
 *   ・再起動・アプリの入れ替えの後は BootReceiver が呼ぶ（予約は消えるため）。
 * そのほか updatePeriodMillis（30 分）でも描き直す（Base.onUpdate）。
 */
public class Tick extends BroadcastReceiver {
    static final String ACTION = "io.github.kobaaiapps.musubi.action.TICK";
    /** 予約の窓の長さ（境目から）。 */
    static final long WINDOW_MS = 5 * 60 * 1000;

    @Override
    public void onReceive(Context ctx, Intent intent) {
        String a = intent.getAction();
        if (ACTION.equals(a) || Intent.ACTION_TIMEZONE_CHANGED.equals(a) || Intent.ACTION_TIME_CHANGED.equals(a)) {
            Context app = ctx.getApplicationContext();
            android.util.Log.d("Tick", "描き直し " + a);
            Widgets.runAsync(goAsync(), () -> Widgets.updateAll(app));      // 月のカレンダーの絵は主 thread を塞がず裏の thread で描く
        }
    }

    private static PendingIntent pending(Context c) {
        Intent i = new Intent(c, Tick.class).setAction(ACTION);
        return PendingIntent.getBroadcast(c, 0, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /** 次の描き直しを予約する。on＝置いてあるウィジェットがある（無ければ予約を消す）。 */
    static void schedule(Context c, Feed f, boolean on) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        PendingIntent pi = pending(c);
        if (!on) {
            am.cancel(pi);
            return;
        }
        long at = Plan.nextBoundary(f, ZonedDateTime.now(ZoneId.systemDefault()));
        try {
            am.setWindow(AlarmManager.RTC, at, WINDOW_MS, pi);
        } catch (RuntimeException ex) {
            // 予約できなくても 30 分ごとの描き直しがある
        }
    }
}
