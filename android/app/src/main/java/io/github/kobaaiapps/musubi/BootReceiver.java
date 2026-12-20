package io.github.kobaaiapps.musubi;

import android.app.AlarmManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * 端末の再起動・アプリの入れ替え・正確な時刻の許可が入った時に、保存したリマインダーの一覧から予約し直す
 * （AlarmManager の予約は再起動とアプリの入れ替えで消える）。ウィジェットも再起動・入れ替えの後に描き直す（Tick の予約を含む）。再起動の間に過ぎた分は ring が遅れて出す（6 時間まで）。
 * システムからの知らせを受けるので exported。決まった action だけ受ける（ほかのアプリが送れても、予約し直すだけ）。
 */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent intent) {
        String a = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(a) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(a)
                || AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED.equals(a)) {
            Alarms.ring(ctx.getApplicationContext());
        }
        // ウィジェットの描き直しの予約（Tick）も再起動・入れ替えで消える＝描き直して予約し直す
        if (Intent.ACTION_BOOT_COMPLETED.equals(a) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(a)) {
            Context app = ctx.getApplicationContext();
            Widgets.runAsync(goAsync(), () -> Widgets.updateAll(app));     // 月の絵は裏の thread で
        }
    }
}
