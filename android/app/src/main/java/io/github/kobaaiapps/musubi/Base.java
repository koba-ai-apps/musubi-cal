package io.github.kobaaiapps.musubi;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.os.Bundle;

/**
 * ウィジェット4つの共通。30 分ごとの updatePeriodMillis・置いた直後・大きさを変えた時に、控え（頁から受け取った予定表の写し）と
 * 端末の今の日付・時刻で描く。通信はしない。描くのは受け口で goAsync して裏の thread（Widgets.runAsync）＝主 thread で月の絵を描かない。
 * 日付・時刻の変わり目の描き直しは Tick が受け持つ。
 */
abstract class Base extends AppWidgetProvider {
    /** 来た id だけ、裏の thread で描く（主 thread を塞がない）。 */
    @Override
    public void onUpdate(Context c, AppWidgetManager m, int[] ids) {
        Context app = c.getApplicationContext();
        Alarms.ring(app);       // 「自動起動」を切った端末（HyperOS の既定）では再起動の知らせ（BootReceiver）が届かず、リマインダーの予約が消えたままになる＝ここでも予約し直す
        Widgets.runAsync(goAsync(), () -> Widgets.updateIds(app, ids));
    }

    @Override
    public void onDeleted(Context c, int[] ids) {
        for (int id : ids) Store.forget(c, id);
    }

    /** 大きさを変えた時も呼ばれる（月のカレンダーは今の幅・高さで描き直す）。 */
    @Override
    public void onAppWidgetOptionsChanged(Context c, AppWidgetManager m, int id, Bundle o) {
        Context app = c.getApplicationContext();
        Widgets.runAsync(goAsync(), () -> Widgets.update(app, id));
    }

    /** 最後の1つを外したら描き直しの予約を消す。 */
    @Override
    public void onDisabled(Context c) {
        Context app = c.getApplicationContext();
        Widgets.runAsync(goAsync(), () -> Widgets.updateAll(app));
    }
}
