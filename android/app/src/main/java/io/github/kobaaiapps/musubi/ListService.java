package io.github.kobaaiapps.musubi;

import android.appwidget.AppWidgetManager;
import android.content.Context;
import android.content.Intent;
import android.widget.RemoteViews;
import android.widget.RemoteViewsService;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;

import io.github.kobaaiapps.musubi.core.Feed;
import io.github.kobaaiapps.musubi.core.Month;
import io.github.kobaaiapps.musubi.core.Opts;
import io.github.kobaaiapps.musubi.core.Plan;

/**
 * 予定の一覧・今日の予定の中の行。ホーム画面が束縛して1行ずつ頼む（Android 11 以上で同じ道＝RemoteCollectionItems は使わない）。
 * 中身は描き直しのたびに onDataSetChanged で控え（Widgets.feed）と設定から作り直す（Widgets.draw が notifyAppWidgetViewDataChanged を呼ぶ）。
 */
public class ListService extends RemoteViewsService {
    @Override
    public RemoteViewsFactory onGetViewFactory(Intent intent) {
        return new Factory(getApplicationContext(), intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, 0),
                intent.getIntExtra("kind", Render.LIST));
    }

    private static final class Factory implements RemoteViewsFactory {
        private final Context c;
        private final int id, kind;
        private Feed f;
        private Opts o = new Opts();
        private LocalDate today = Plan.today();
        private boolean narrow;
        private List<Render.Row> rows = new ArrayList<>();

        Factory(Context c, int id, int kind) { this.c = c; this.id = id; this.kind = kind; }

        @Override public void onCreate() {}

        @Override
        public void onDataSetChanged() {
            o = Store.opts(c, id);
            today = Plan.today();
            Feed all = Widgets.feed(c);
            f = all == null ? null : all.only(o.hidden, o.showPrivate);
            narrow = kind == Render.LIST && Month.narrowList(Render.width(AppWidgetManager.getInstance(c).getAppWidgetOptions(id)));
            rows = f == null ? new ArrayList<>() : Render.listRows(f, today, kind == Render.TODAY);
        }

        @Override public void onDestroy() { rows = new ArrayList<>(); }

        @Override public int getCount() { return rows.size(); }

        @Override
        public RemoteViews getViewAt(int i) {
            try {
                return Render.rowView(c, f, rows.get(i), today, kind == Render.TODAY, narrow, o);
            } catch (RuntimeException ex) {
                return new RemoteViews(c.getPackageName(), R.layout.row_day);       // 描き損ねた行は空にする（一覧ごと落とさない）
            }
        }

        @Override public RemoteViews getLoadingView() { return null; }

        /** 行の見た目の種類: 日の見出し・予定・細い予定・今日の予定。 */
        @Override public int getViewTypeCount() { return 4; }

        @Override public long getItemId(int i) { return i; }

        @Override public boolean hasStableIds() { return false; }
    }
}
