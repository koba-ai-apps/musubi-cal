package io.github.kobaaiapps.musubi;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.SpannableStringBuilder;
import android.text.Spanned;
import android.text.style.ForegroundColorSpan;
import android.text.style.RelativeSizeSpan;
import android.util.TypedValue;
import android.view.View;
import android.widget.RemoteViews;

import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.YearMonth;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;

import io.github.kobaaiapps.musubi.core.Colors;
import io.github.kobaaiapps.musubi.core.DayLink;
import io.github.kobaaiapps.musubi.core.Feed;
import io.github.kobaaiapps.musubi.core.Month;
import io.github.kobaaiapps.musubi.core.Opts;
import io.github.kobaaiapps.musubi.core.Plan;

/**
 * ウィジェット4つの見た目を組む（一覧・今日・次の予定・月のカレンダー）。明暗に付いてくる色はレイアウトの @color（values-night）に任せ、
 * 人の色だけ数で塗る。字の書体はウィジェットの字（TextView）には当てられない＝端末の書体のまま（ホーム画面は制限付きの文脈で組むため
 * res/font を読まない）。月のカレンダーの升目（絵）だけ BIZ UDPGothic。
 *
 * Android 11（API 30）でも動くよう、31 以上の物（setColorStateList・RemoteCollectionItems・setViewLayoutWidth/Height/Margin・setColor）は使わない。
 * 地の透け具合は地の絵（bg_img）の setImageAlpha、日の見出しの色は色ごとの字を出し分け、一覧の行は ListService（RemoteViewsService）、
 * 幅・高さは 31 以上だけ直に書く（11 は余白・別のレイアウトで近づける）。
 */
final class Render {
    private Render() {}

    static final int LIST = 0, TODAY = 1, NEXT = 2, MONTH = 3;
    /** 一覧が出す日数（今日から）。 */
    static final int LIST_DAYS = 7;
    /** 設定の画面の見本で並べる一覧の行の数の上限。 */
    private static final int PREVIEW_ROWS = 9;

    /** 今の控えと時刻で1つ組む。f が null（まだ何も受け取っていない）でも組める。opts＝そのウィジェットの大きさ（月が使う）。 */
    static RemoteViews build(Context c, int kind, Feed f, LocalDate today, LocalTime now, int id, Bundle opts) {
        return build(c, kind, f, today, now, id, opts, Store.opts(c, id), false);
    }

    /** o＝そのウィジェットの設定（設定の画面の見本は保存前の設定で組む）。preview＝見本（一覧を RemoteViewsService でなく行を並べて組む）。
     *  ★ホーム画面は同じ形の RemoteViews を前の見た目の上に「差分だけ」当て直す（reapply）。設定で変わる物（地・字の大きさ・
     *  行数・出す出さない）は既定の時も毎回はっきり書く。 */
    static RemoteViews build(Context c, int kind, Feed f, LocalDate today, LocalTime now, int id, Bundle opts, Opts o, boolean preview) {
        if (f != null) f = f.only(o.hidden, o.showPrivate);
        RemoteViews rv;
        switch (kind) {
            case NEXT: rv = next(c, f, today, now, opts, o); break;
            case MONTH: rv = month(c, f, today, opts, o, id, preview); break;
            default: rv = list(c, kind, f, today, opts, o, preview, id); break;
        }
        // 地の透け具合: 地の絵の濃さ（色は明暗に付いてくる）。不透明の時も毎回書く
        rv.setInt(R.id.bg_img, "setImageAlpha", o.bgAlpha());
        return rv;
    }

    /** 字の大きさ（sp）に設定の倍率を掛けて書く（既定でも毎回書く）。 */
    private static void sp(RemoteViews r, int id, float sp, Opts o) {
        r.setTextViewTextSize(id, TypedValue.COMPLEX_UNIT_SP, sp * o.scale());
    }

    // ---- 押した時

    /** 押すとアプリ（頁）を開く。 */
    static PendingIntent open(Context c) {
        Intent i = new Intent(c, Main.class);
        return PendingIntent.getActivity(c, 0, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /** 日を押した時に Main へ渡す住所（起動 URL に ?d=YYYY-MM-DD・頁がその日を開く・core/DayLink）。 */
    static Uri dayUrl(Context c, LocalDate d) {
        return Uri.parse(DayLink.url(c.getString(R.string.start_url), d));
    }

    /** 押すとアプリを開いて、その日を表示する。日ごとに別の PendingIntent（住所が違う）。 */
    static PendingIntent open(Context c, LocalDate d) {
        Intent i = new Intent(Intent.ACTION_VIEW, dayUrl(c, d)).setClass(c, Main.class);
        return PendingIntent.getActivity(c, (int) d.toEpochDay(), i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /**
     * ↻: 頁に同期してもらう（サーバーが無いので、頁が予定表の写しを橋で渡し直す＝頭の時刻が新しくなる）。Refresh が、頁が生きていれば橋で sync-now を送って
     * 黙って済ませ、そうでなければ（頁が無い・返事が無い）「アプリを開くと更新されます」の案内だけを出す（アプリは開かない）。
     */
    static PendingIntent refresh(Context c) {
        return PendingIntent.getActivity(c, 0x5e1f, new Intent(c, Refresh.class), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /** 月のカレンダーの ‹（-1）・›（+1）・今月（0）。ウィジェットごと・向きごとに別の PendingIntent（data で分ける）。 */
    private static PendingIntent monthStep(Context c, int id, int delta) {
        Intent i = new Intent(c, MonthStep.class).setAction(MonthStep.ACTION)
                .setData(Uri.parse("tsunagu-widget://month/" + id + "/" + delta))
                .putExtra(MonthStep.EXTRA_ID, id).putExtra(MonthStep.EXTRA_DELTA, delta);
        return PendingIntent.getBroadcast(c, id * 4 + delta + 1, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    // ---- 部品

    /** day＝頭が日を表す時（今日の予定の「今日 12/21(月)」）はその日を開く・無ければアプリを開くだけ。 */
    private static void head(Context c, RemoteViews rv, String title, LocalDate day) {
        rv.setTextViewText(R.id.hd, title);
        rv.setOnClickPendingIntent(R.id.hd, day == null ? open(c) : open(c, day));
        rv.setTextViewText(R.id.status, stamp(c));
        rv.setOnClickPendingIntent(R.id.refresh, refresh(c));
    }

    /** 頭の右の小さい字＝頁から最後に受け取った時刻（今日なら「9:30」・前の日なら「12/19 9:30」）。まだ無ければ空。 */
    static String stamp(Context c) {
        long at = Store.receivedAt(c);
        if (at <= 0) return "";
        java.time.ZonedDateTime z = Instant.ofEpochMilli(at).atZone(ZoneId.systemDefault());
        return DateTimeFormatter.ofPattern(z.toLocalDate().equals(Plan.today()) ? "H:mm" : "M/d H:mm").format(z);
    }

    /** 人の色の点（●を人ごとの色で・最大4つ）。 */
    static CharSequence whoDots(Feed f, Feed.Ev e) {
        SpannableStringBuilder b = new SpannableStringBuilder();
        int n = 0;
        for (String id : e.members) {
            Feed.Member m = f.members.get(id);
            if (m == null || !Colors.valid(m.color) || n++ >= 4) continue;
            int st = b.length();
            b.append("●");
            b.setSpan(new ForegroundColorSpan(Colors.argb(m.color)), st, b.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        }
        return b;
    }

    /** 置いた大きさ（dp）。縦持ちの幅＝最小の幅・高さ＝最大の高さ。分からなければ 0。 */
    static float width(Bundle o) { return o == null ? 0 : o.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH); }
    static float height(Bundle o) { return o == null ? 0 : o.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT); }

    // ---- 一覧・今日

    /** 一覧の1行の元（日の見出し・予定・「予定はありません」）。 */
    static final class Row {
        static final int DAY = 0, EV = 1, NONE = 2;
        final int type;
        final Plan.Day day;
        final Feed.Ev ev;
        Row(int type, Plan.Day day, Feed.Ev ev) { this.type = type; this.day = day; this.ev = ev; }
    }

    /** 並べる行。big（今日）は今日の予定だけ・一覧は今日から LIST_DAYS 日（予定の無い日は飛ばす・今日は空でも出す）。 */
    static List<Row> listRows(Feed f, LocalDate today, boolean big) {
        List<Row> rows = new ArrayList<>();
        for (Plan.Day d : Plan.days(f, today, big ? 1 : LIST_DAYS, big)) {
            if (!big) rows.add(new Row(Row.DAY, d, null));
            for (Feed.Ev e : d.events) rows.add(new Row(Row.EV, d, e));
            if (!big && d.events.isEmpty()) rows.add(new Row(Row.NONE, d, null));    // 範囲の外の日は「読み込まれていません」（空の日と見分ける）
        }
        return rows;
    }

    /** 行1つの RemoteViews。ListService と、設定の画面の見本から。 */
    static RemoteViews rowView(Context c, Feed f, Row r, LocalDate today, boolean big, boolean narrow, Opts o) {
        if (r.type == Row.EV) return evRow(c, f, r.ev, r.day.date, big, narrow, o);
        RemoteViews h = new RemoteViews(c.getPackageName(), R.layout.row_day);
        int which;
        SpannableStringBuilder t;
        if (r.type == Row.DAY) {
            LocalDate d = r.day.date;
            t = new SpannableStringBuilder(Plan.label(d, today));
            if (r.day.holiday != null && o.holiday) {
                int st = t.length();
                t.append("  ").append(r.day.holiday);
                t.setSpan(new RelativeSizeSpan(0.85f), st, t.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            }
            int k = Plan.kind(f, d);
            which = d.equals(today) ? R.id.day_acc : k == 2 ? R.id.day_sun : k == 1 ? R.id.day_sat : R.id.day_fg;
        } else {
            t = new SpannableStringBuilder(r.day.unread ? c.getString(R.string.unread) : "予定はありません");
            which = R.id.day_mut;
        }
        for (int id : new int[]{R.id.day_fg, R.id.day_acc, R.id.day_sun, R.id.day_sat, R.id.day_mut})
            h.setViewVisibility(id, id == which ? View.VISIBLE : View.GONE);
        h.setTextViewText(which, t);
        sp(h, which, 14, o);
        h.setOnClickFillInIntent(R.id.row, new Intent().setData(dayUrl(c, r.day.date)));
        return h;
    }

    private static RemoteViews evRow(Context c, Feed f, Feed.Ev e, LocalDate d, boolean big, boolean narrow, Opts o) {
        RemoteViews r = new RemoteViews(c.getPackageName(), big ? R.layout.row_ev_big : narrow ? R.layout.row_ev_n : R.layout.row_ev);
        r.setInt(R.id.bar, "setColorFilter", Colors.argb(Plan.colorOf(f, e)));
        r.setTextViewText(R.id.time, e.birthday ? "🎂" : Plan.timeText(e, d, big));
        r.setTextViewText(R.id.title, e.title == null ? "" : e.title);
        if (big) {
            r.setTextViewText(R.id.who, e.birthday ? "" : whoDots(f, e));
            sp(r, R.id.title, 17, o);
            sp(r, R.id.time, 14, o);
            sp(r, R.id.who, 11, o);
        } else {                // 細い一覧は時刻の欄を詰め・人の点を出さない（題の幅を取る・別のレイアウト）。字が大きいほど時刻の欄も広く（12 以上）
            if (!narrow) {
                r.setTextViewText(R.id.who, e.birthday ? "" : whoDots(f, e));
                sp(r, R.id.who, 10, o);
            }
            if (Build.VERSION.SDK_INT >= 31) r.setViewLayoutWidth(R.id.time, (narrow ? 40 : 58) * o.scale() * c.getResources().getDisplayMetrics().density, TypedValue.COMPLEX_UNIT_PX);
            sp(r, R.id.time, narrow ? 11 : 12, o);
            sp(r, R.id.title, 14, o);
        }
        r.setOnClickFillInIntent(R.id.row, new Intent().setData(dayUrl(c, d)));
        return r;
    }

    private static RemoteViews list(Context c, int kind, Feed f, LocalDate today, Bundle opts, Opts o, boolean preview, int id) {
        boolean big = kind == TODAY, narrow = !big && Month.narrowList(width(opts));
        RemoteViews rv = new RemoteViews(c.getPackageName(), preview ? R.layout.w_list_pv : R.layout.w_list);
        head(c, rv, big ? Plan.label(today, today) : c.getString(R.string.app_name), big ? today : null);
        sp(rv, R.id.empty, 14, o);
        if (f == null) {
            rv.setViewVisibility(R.id.list, View.GONE);
            rv.setViewVisibility(R.id.empty, View.VISIBLE);
            rv.setTextViewText(R.id.empty, c.getString(R.string.no_feed));
            rv.setOnClickPendingIntent(R.id.empty, open(c));
            return rv;
        }
        List<Row> rows = listRows(f, today, big);
        Plan.Day first = Plan.days(f, today, 1, true).get(0);       // 今日（今日だけの形は、予定が無ければ「今日の予定はありません」）
        boolean empty = big && first.events.isEmpty();
        rv.setViewVisibility(R.id.list, empty ? View.GONE : View.VISIBLE);
        rv.setViewVisibility(R.id.empty, empty ? View.VISIBLE : View.GONE);
        if (empty) {
            rv.setTextViewText(R.id.empty, first.unread ? c.getString(R.string.unread) : c.getString(R.string.empty_today));
            rv.setOnClickPendingIntent(R.id.empty, open(c, today));
        }
        if (preview) {
            rv.removeAllViews(R.id.list);
            for (int i = 0; i < rows.size() && i < PREVIEW_ROWS; i++) rv.addView(R.id.list, rowView(c, f, rows.get(i), today, big, narrow, o));
            return rv;
        }
        Intent svc = new Intent(c, ListService.class).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id).putExtra("kind", kind);
        svc.setData(Uri.parse(svc.toUri(Intent.URI_INTENT_SCHEME)));       // ウィジェットごとに別の束縛にする
        rv.setRemoteAdapter(R.id.list, svc);
        rv.setPendingIntentTemplate(R.id.list, PendingIntent.getActivity(c, 1, new Intent(c, Main.class),
                PendingIntent.FLAG_MUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        return rv;
    }

    // ---- 次の予定

    private static RemoteViews next(Context c, Feed f, LocalDate today, LocalTime now, Bundle opts, Opts o) {
        RemoteViews rv = new RemoteViews(c.getPackageName(), R.layout.widget_next);
        float h = height(opts), s = o.scale();
        boolean tiny = Month.tinyNext(h, s), low = Month.shortNext(h, s);
        float dPx = c.getResources().getDisplayMetrics().density;
        int pH = Math.round(12f * dPx), pV = Math.round((tiny ? 2f : 6f) * dPx);
        rv.setViewPadding(R.id.body, pH, pV, pH, pV);
        if (Build.VERSION.SDK_INT >= 31) {
            rv.setViewLayoutMargin(R.id.bar, RemoteViews.MARGIN_TOP, tiny ? 2 : 4, TypedValue.COMPLEX_UNIT_DIP);
            rv.setViewLayoutMargin(R.id.bar, RemoteViews.MARGIN_BOTTOM, tiny ? 2 : 4, TypedValue.COMPLEX_UNIT_DIP);
        }
        // 低い（2x1 など）: 題を1行・下の名前を出さない。とても低い: 「あと30分 題」の1行だけ（大きさを戻した時のため毎回書く）
        rv.setInt(R.id.title, "setMaxLines", low ? 1 : 2);
        rv.setTextViewTextSize(R.id.title, TypedValue.COMPLEX_UNIT_SP, Math.min((low ? (tiny ? 14f : 15f) : 17f) * s, tiny ? 17f : low ? 19f : 22f));
        rv.setTextViewTextSize(R.id.when, TypedValue.COMPLEX_UNIT_SP, Math.min(12f * s, low ? 15f : 16f));
        rv.setTextViewTextSize(R.id.sub, TypedValue.COMPLEX_UNIT_SP, Math.min(11f * s, 15f));
        rv.setViewVisibility(R.id.sub, low ? View.GONE : View.VISIBLE);
        rv.setViewVisibility(R.id.when_row, tiny ? View.GONE : View.VISIBLE);
        Feed.Ev e = f == null ? null : Plan.next(f, today, now, Plan.NEXT_DAYS);
        rv.setOnClickPendingIntent(android.R.id.background, open(c));
        if (e == null) {
            rv.setInt(R.id.bar, "setColorFilter", Color.TRANSPARENT);
            rv.setTextViewText(R.id.when, "次の予定");
            rv.setTextViewText(R.id.title, f == null ? c.getString(R.string.no_feed)
                    : !f.covers(today) ? c.getString(R.string.unread) : c.getString(R.string.empty_next));
            rv.setTextViewText(R.id.sub, "");
            return rv;
        }
        LocalDate d = e.date.isBefore(today) ? today : e.date;
        rv.setOnClickPendingIntent(android.R.id.background, open(c, d));      // 押すとその予定の日（続いている予定は今日）を開く
        String when = Plan.until(e, today, now);
        String t = Plan.timeText(e, d, true);
        rv.setInt(R.id.bar, "setColorFilter", Colors.argb(Plan.colorOf(f, e)));
        rv.setTextViewText(R.id.when, when + "・" + t);
        rv.setTextViewText(R.id.title, tiny ? when + " " + e.title : e.title);
        StringBuilder who = new StringBuilder();
        for (String id : e.members) {
            Feed.Member m = f.members.get(id);
            if (m != null) who.append(who.length() > 0 ? "・" : "").append(m.name);
        }
        rv.setTextViewText(R.id.sub, who);
        return rv;
    }

    // ---- 月のカレンダー（升目は Canvas で絵に描く＝置いた大きさで字・行数を変える・core/Month）

    private static RemoteViews month(Context c, Feed f, LocalDate today, Bundle opts, Opts o, int id, boolean preview) {
        RemoteViews rv = new RemoteViews(c.getPackageName(), R.layout.w_month);
        // 見ている月（‹ › で送った月・日付が変わったら今月）。予定表の写しは1つ（前12か月〜先12か月）＝送った月も同じ写しから描く
        YearMonth ym = Month.view(today, Store.monthView(c, id)), cur = YearMonth.from(today);
        boolean away = !ym.equals(cur);
        // 置いた大きさ（dp）。縦持ちの幅＝最小の幅・高さ＝最大の高さ。分からない時（置いた直後など）は 4x4 くらい
        float w = width(opts), h = height(opts);
        if (w <= 0 || h <= 0) { w = 300; h = 300; }
        float density = c.getResources().getDisplayMetrics().density;
        // 頭: ‹ › は 66dp×56dp（低い時は高さ 48・狭い時は幅 48 まで）・字は設定の「頭の字」に付いてくる・「2026年 10月」（年は少し小さく）。
        // 狭い時の詰め方は core/Month.head
        // 字も枠の幅も px で渡す: Android 17 の HyperOS 4 のホーム画面は、ウィジェットの中の dp だけを約 0.78 倍に縮め、字（sp）は縮めない
        // ＝dp の枠に sp の字が入らず「2026年 1…」と切れた（2026-12-25 試験機）。px ならどのホーム画面でも同じ比になる。端末の文字の大きさもここで掛ける
        float headScale = o.headScale() * c.getResources().getConfiguration().fontScale;
        Month.Head hd = Month.head(w, h, headScale, ym, cur);
        rv.setViewPadding(R.id.head_h, 0, Math.round(hd.rowH * density), 0, 0);          // 頭の高さ（余白で決める＝11 でも同じ）
        // Android 11 は月の名前の幅を固定できない＝1桁の月に数字1つ分の空白を足して「9月」と「10月」の幅を近づける
        String monthText = Build.VERSION.SDK_INT < 31 && hd.month.length() == 2 ? "\u2007" + hd.month : hd.month;
        SpannableStringBuilder ttl = new SpannableStringBuilder(hd.year != null ? hd.year + " " + monthText : monthText);
        if (hd.year != null) ttl.setSpan(new RelativeSizeSpan(Month.YEAR_REL), 0, hd.year.length() + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        rv.setTextViewText(R.id.hd, ttl);
        rv.setTextViewTextSize(R.id.hd, TypedValue.COMPLEX_UNIT_PX, hd.titleSp * density);
        if (Build.VERSION.SDK_INT >= 31) rv.setViewLayoutWidth(R.id.hd, hd.titleW * density, TypedValue.COMPLEX_UNIT_PX);
        // これ以上送れない側の ‹ › は薄くする（写しの範囲の端）。字の色は配色の表のまま・薄い時だけ字に色を付ける＝明暗のどちらでも薄く見える灰
        for (int a : new int[]{R.id.prev, R.id.next}) {
            boolean back = a == R.id.prev;
            SpannableStringBuilder mark = new SpannableStringBuilder(back ? "‹" : "›");
            if (!Month.reachable(f, ym.plusMonths(back ? -1 : 1))) mark.setSpan(new ForegroundColorSpan(0x59808080), 0, 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            rv.setTextViewText(a, mark);
            rv.setTextViewTextSize(a, TypedValue.COMPLEX_UNIT_PX, hd.arrowSp * density);
            if (Build.VERSION.SDK_INT >= 31) {
                rv.setViewPadding(a, 0, 0, 0, 0);
                rv.setViewLayoutWidth(a, hd.arrow * density, TypedValue.COMPLEX_UNIT_PX);
            } else {        // Android 11: 幅は字の幅＋左右の余白（字の幅は大きさの 4 割と見積もる）
                int pad = Math.round(Math.max(0f, (hd.arrow - hd.arrowSp * 0.4f) / 2f) * density);
                rv.setViewPadding(a, pad, 0, pad, 0);
            }
        }
        rv.setTextViewTextSize(R.id.back, TypedValue.COMPLEX_UNIT_PX, hd.backSp * density);
        rv.setTextViewTextSize(R.id.status, TypedValue.COMPLEX_UNIT_PX, 11 * headScale * density);     // 頭の右の時刻も頭の字（head の見積もりと同じ）
        rv.setOnClickPendingIntent(R.id.hd, away ? monthStep(c, id, 0) : open(c));     // 他の月では題を押すと今月へ
        rv.setOnClickPendingIntent(R.id.prev, monthStep(c, id, -1));
        rv.setOnClickPendingIntent(R.id.next, monthStep(c, id, 1));
        rv.setOnClickPendingIntent(R.id.back, monthStep(c, id, 0));
        rv.setViewVisibility(R.id.back, hd.back ? View.VISIBLE : View.GONE);
        rv.setViewVisibility(R.id.status, hd.status ? View.VISIBLE : View.GONE);
        rv.setViewVisibility(R.id.refresh, hd.refresh ? View.VISIBLE : View.GONE);
        rv.setOnClickPendingIntent(R.id.refresh, refresh(c));
        rv.setTextViewText(R.id.status, stamp(c));
        Feed g = f != null ? f : Feed.unread(today);       // まだ何も受け取っていない＝升目は薄く日付だけ
        float gw = Math.max(40, w - 16), gh = Math.max(40, h - 8 - hd.rowH);    // 余白（左10・右6・下8）と頭（48 か 56）を引いた升目の場所
        int weeks = Month.weeks(ym.getYear(), ym.getMonthValue(), o.monday);
        Month.Fit fit = Month.fit(gw, gh, weeks, o.scale(), o.cellScale());     // 本文（予定）の字と升目の字（日付・六曜・祝日名）は別々
        // 絵の細かさ: 画面の密度。明暗2枚がホーム画面の絵の上限（画面1.5枚分）の半分を超えないように
        android.util.DisplayMetrics dm = c.getResources().getDisplayMetrics();
        float px = dm.density;
        double cap = 1.5 * dm.widthPixels * dm.heightPixels * 4 * 0.5, need = 2.0 * 4 * gw * px * gh * px;
        if (need > cap) px *= (float) Math.sqrt(cap / need);
        // 絵は枠（month_imgs）ごと毎回入れ直す（HyperOS 4 のホーム画面で、前の絵の読み込みの失敗を引き継がないように・本命の手当ては Month.ground）
        RemoteViews imgs = new RemoteViews(c.getPackageName(), R.layout.month_imgs);
        imgs.setImageViewBitmap(R.id.img_light, MonthDraw.draw(c, false, g, today, ym, o, fit, gw, gh, px));
        imgs.setImageViewBitmap(R.id.img_dark, MonthDraw.draw(c, true, g, today, ym, o, fit, gw, gh, px));
        rv.removeAllViews(R.id.month_box);
        rv.addView(R.id.month_box, imgs);
        rv.setOnClickPendingIntent(R.id.month_area, open(c));        // 曜日の行など、日の升目でない所を押すとアプリを開くだけ
        // 日の升目を押すと、アプリがその日を開く: 押す場所（透明の升目）を絵の升目に重ねる。曜日の行の高さは余白で決める（11 でも同じ）。
        // 設定の画面の見本は押せなくてよい（置かない）
        rv.setViewPadding(R.id.dow_space, 0, Math.round(fit.dowH * density), 0, 0);
        rv.removeAllViews(R.id.grid);
        if (!preview) {
            LocalDate day = Plan.gridStart(ym.getYear(), ym.getMonthValue(), o.monday);
            for (int wk = 0; wk < weeks; wk++) {
                RemoteViews week = new RemoteViews(c.getPackageName(), R.layout.row_week);
                for (int k = 0; k < 7; k++, day = day.plusDays(1)) {
                    RemoteViews cell = new RemoteViews(c.getPackageName(), R.layout.cell_hit);
                    cell.setOnClickPendingIntent(R.id.cell, open(c, day));
                    cell.setContentDescription(R.id.cell, day.getMonthValue() + "月" + day.getDayOfMonth() + "日");
                    week.addView(R.id.week, cell);
                }
                rv.addView(R.id.grid, week);
            }
        }
        return rv;
    }
}
