package io.github.kobaaiapps.musubi;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** リマインダーの予約の時刻が来た（AlarmManager から・アプリの中だけの宛先＝exported false）。中身は Alarms.ring。 */
public class AlarmReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent intent) {
        if (Alarms.ACTION_RING.equals(intent.getAction())) Alarms.ring(ctx.getApplicationContext());
    }
}
