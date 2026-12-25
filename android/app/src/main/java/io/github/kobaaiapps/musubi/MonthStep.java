package io.github.kobaaiapps.musubi;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import java.time.LocalDate;
import java.time.YearMonth;

import io.github.kobaaiapps.musubi.core.Month;
import io.github.kobaaiapps.musubi.core.Plan;

/**
 * 月のカレンダーの ‹ ›・「今月」（月送り）。見ている月はウィジェットごとに覚え、日付が変わったら今月に戻る（core/Month.view）。
 * 頁が渡した予定表の写しの範囲（今月の前 12 か月〜先 12 か月・予定が多すぎる時はもっと狭い）の外の月へは送らない（その月は何も読めていないため）。
 */
public class MonthStep extends BroadcastReceiver {
    static final String ACTION = "io.github.kobaaiapps.musubi.action.MONTH";
    static final String EXTRA_ID = "id", EXTRA_DELTA = "delta";

    @Override
    public void onReceive(Context c, Intent i) {
        if (!ACTION.equals(i.getAction())) return;
        Context app = c.getApplicationContext();
        int id = i.getIntExtra(EXTRA_ID, 0), delta = i.getIntExtra(EXTRA_DELTA, 0);
        PendingResult pr = goAsync();
        new Thread(() -> {
            try {
                LocalDate today = Plan.today();
                YearMonth ym = Month.step(today, Store.monthView(app, id), delta);
                if (delta != 0 && !Month.reachable(Widgets.feed(app), ym)) return;
                Store.setMonthView(app, id, Month.saveView(ym, today));
                Widgets.update(app, id);
            } finally {
                pr.finish();
            }
        }).start();
    }
}
