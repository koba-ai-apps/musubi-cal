package io.github.kobaaiapps.musubi;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.SeekBar;
import android.widget.TextView;

import java.time.LocalDate;
import java.time.LocalTime;

import io.github.kobaaiapps.musubi.core.Colors;
import io.github.kobaaiapps.musubi.core.Feed;
import io.github.kobaaiapps.musubi.core.Opts;
import io.github.kobaaiapps.style.Press;
import io.github.kobaaiapps.style.SettingsKit;
import io.github.kobaaiapps.style.Tokens;
import io.github.kobaaiapps.style.UdFont;

/**
 * ウィジェットの設定。ホーム画面でウィジェットを長押し →「設定」（鉛筆）から（Android 12 以上は置く時は出さない・11 は置いた直後に開く）。
 * 上にそのウィジェットの見本（今の設定・和紙の地の上）、下に角丸のカードと行:
 *   見た目＝背景の透明度・文字サイズ（スライダー・月のカレンダーは 見出し・日付・予定の3つ）／表示するメンバー／自分だけの予定の表示／月のカレンダー・一覧の入り切り
 * 変えたらその場で保存して、そのウィジェットを描き直す（見本も）。
 * Android 11 は置いた直後に必ずこの画面が開く（configuration_optional が無い）ので、開いた時に「置く」答え（RESULT_OK）を決めて返しておく
 * ＝何も変えずに戻っても置かれる（RESULT_CANCELED だと置かれない）。字と色は Tokens.UD（BIZ UDPGothic）。
 */
public class WSet extends Activity {
    private int id = AppWidgetManager.INVALID_APPWIDGET_ID, kind;
    private Opts o;
    private Feed feed;
    private FrameLayout preview;
    private int bg, fg, muted, panel, line, controlLine, pad, accent, onAccent, pressed;
    /** 字の段（Tokens.UD の役）と書体（BIZ UDPGothic）。 */
    private static final Tokens.Type T = Tokens.UD.type;
    private Typeface regular, bold;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        id = getIntent().getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        kind = id == AppWidgetManager.INVALID_APPWIDGET_ID ? -1 : Widgets.kindOf(AppWidgetManager.getInstance(this), id);
        if (kind < 0) {                    // ウィジェットを指していない（古い呼び出し）: 何も出さずに閉じる
            setResult(RESULT_CANCELED);
            finish();
            return;
        }
        if (b == null) overridePendingTransition(R.anim.wset_in, 0);   // 右から滑って出る
        setResult(RESULT_OK, new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id));
        Widgets.update(this, id);          // 置いた直後（設定の画面が先に開く Android 11）はこの画面が最初の描き直しを担う
        Tokens.Colors c = colors();
        bg = c.bg; fg = c.fg; muted = c.muted; panel = c.card; line = c.line; controlLine = c.controlLine; pad = c.pad;
        accent = c.accent; onAccent = c.onAccent; pressed = c.pressed;
        regular = UdFont.regular(this);
        bold = UdFont.bold(this);
        feed = Widgets.feed(this);
        open();
    }

    private void open() {
        o = Store.opts(this, id);
        LinearLayout col = page(Widgets.NAMES[indexOf(kind)] + "の設定");
        drawPreview();

        LinearLayout look = card(col, "見た目", true);
        slider(look, "背景の透明度", 0, Opts.TRANS_MAX, 5, o.trans, v -> v == 0 ? "不透明" : v + "%", v -> o.trans = v);
        divider(look);
        boolean month = kind == Render.MONTH;
        if (month) {        // 画面の上から 見出し → 日付 → 予定 の順
            slider(look, "見出しの文字サイズ", Opts.FONT_MIN, Opts.FONT_MAX, Opts.FONT_STEP, o.headFont, WSet::fontText, v -> o.headFont = v);
            divider(look);
            slider(look, "日付の文字サイズ", Opts.FONT_MIN, Opts.FONT_MAX, Opts.FONT_STEP, o.cellFont, WSet::fontText, v -> o.cellFont = v);
            divider(look);
        }
        slider(look, month ? "予定の文字サイズ" : "文字サイズ", Opts.FONT_MIN, Opts.FONT_MAX, Opts.FONT_STEP, o.font, WSet::fontText, v -> o.font = v);

        if (feed != null && !feed.members.isEmpty()) {
            LinearLayout who = card(col, "表示するメンバー", false);
            boolean first = true;
            for (Feed.Member mem : feed.members.values()) {
                if (!first) divider(who);
                first = false;
                toggle(who, mem, mem.name, !o.hidden.contains(mem.id), on -> {
                    if (on) o.hidden.remove(mem.id); else o.hidden.add(mem.id);
                });
            }
            note(col, "オフにしたメンバーの予定は非表示になります（全員の予定と、表示するメンバーが1人でも含まれる予定は表示されます）。");
        }

        LinearLayout mine = card(col, "自分だけの予定", false);
        toggle(mine, null, "自分だけの予定を表示", o.showPrivate, on -> o.showPrivate = on);
        note(col, "自分だけの予定は、名前の前に 🔒 を付けて、このスマホのホーム画面にだけ表示されます。ほかのメンバーの端末には送られません。");

        if (kind == Render.MONTH) {
            LinearLayout mc = card(col, "月のカレンダー", false);
            toggle(mc, null, "月曜始まり", o.monday, on -> o.monday = on);
            divider(mc);
            toggle(mc, null, "六曜を表示（日付の横に小さく）", o.rokuyo, on -> o.rokuyo = on);
            divider(mc);
            toggle(mc, null, "祝日名を日付の下に表示", o.holiday, on -> o.holiday = on);
        } else if (kind == Render.LIST) {
            LinearLayout lc = card(col, "一覧", false);
            toggle(lc, null, "祝日名を日付の横に表示", o.holiday, on -> o.holiday = on);
        }
        note(col, "変更はすぐにホーム画面のウィジェットに反映されます。ライト／ダークは端末の設定に合わせて切り替わります。");
    }

    private static String fontText(int v) { return (v < 95 ? "小さめ" : v > 105 ? "大きめ" : "標準") + " " + v + "%"; }

    private static int indexOf(int kind) {
        for (int i = 0; i < Widgets.KINDS.length; i++) if (Widgets.KINDS[i] == kind) return i;
        return 0;
    }

    // ---- 見本（和紙の地の上に、そのウィジェットを今の設定で組んで当てる）

    private void drawPreview() {
        preview.removeAllViews();
        Bundle op = AppWidgetManager.getInstance(this).getAppWidgetOptions(id);
        int w = op.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH), h = op.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT);
        if (w <= 0 || h <= 0) {       // 分からない時は置く時の既定の大きさ
            w = kind == Render.NEXT ? 180 : kind == Render.TODAY ? 250 : 330;
            h = kind == Render.NEXT ? 76 : kind == Render.TODAY ? 200 : kind == Render.LIST ? 280 : 330;
        }
        float scr = getResources().getDisplayMetrics().widthPixels / getResources().getDisplayMetrics().density - 32;
        float scrH = getResources().getDisplayMetrics().heightPixels / getResources().getDisplayMetrics().density * 0.45f;
        w = (int) Math.min(w, scr);
        h = (int) Math.min(h, scrH);
        Bundle sized = new Bundle(op);
        sized.putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, w);
        sized.putInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, h);
        try {
            View v = Render.build(this, kind, feed, LocalDate.now(), LocalTime.now(), id, sized, o, true).apply(this, preview);
            FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(dp(w), dp(h));
            lp.gravity = Gravity.CENTER_HORIZONTAL;
            lp.topMargin = dp(8);
            lp.bottomMargin = dp(16);
            preview.addView(v, lp);
        } catch (RuntimeException ex) {
            // 見本が組めなくても設定はできる
        }
    }

    /** 変えた時: 保存→そのウィジェットを描き直す→見本も。 */
    private void changed() {
        Store.setOpts(this, id, o);
        Widgets.update(this, id);
        drawPreview();
        setResult(RESULT_OK, new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id));
    }

    // ---- 部品（角丸のカードに行・左に名前・右にスイッチか値）

    /** 和紙の地の不透明な頁。上の帯は左上「‹ 戻る」と題。見本は帯の下。返すのは板（カードを足す所）。入る時は右から滑って出る・閉じる時は右へ滑って消える。 */
    private LinearLayout page(String title) {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(bg);
        LinearLayout hd = new LinearLayout(this);
        hd.setGravity(Gravity.CENTER_VERTICAL);
        hd.setPadding(dp(16), dp(12), dp(16), dp(6));
        TextView back = text("‹ 戻る", T.sum + 1, fg);
        back.setGravity(Gravity.CENTER);
        back.setMinWidth(dp(48));
        back.setMinimumWidth(dp(48));
        back.setMinHeight(dp(48));
        back.setMinimumHeight(dp(48));
        back.setPadding(dp(16), 0, dp(16), 0);
        back.setBackground(SettingsKit.pressable(this, pad, controlLine, pressed, accent, 12f, 1.5f));
        back.setContentDescription("戻る");
        back.setOnClickListener(v -> onBackPressed());
        Press.on(back);
        hd.addView(back, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(48)));
        TextView t = text(title, T.head, fg);
        t.setTypeface(bold);
        t.setSingleLine(true);
        t.setEllipsize(android.text.TextUtils.TruncateAt.END);
        t.setPadding(dp(14), 0, 0, 0);
        hd.addView(t, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        root.addView(hd);
        ScrollView sv = new ScrollView(this);
        root.addView(sv, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        LinearLayout sheet = new LinearLayout(this);
        sheet.setOrientation(LinearLayout.VERTICAL);
        sheet.setPadding(dp(16), 0, dp(16), dp(24));
        int cw = SettingsKit.contentWidthPx(this);
        FrameLayout.LayoutParams slp = new FrameLayout.LayoutParams(cw > 0 ? cw : ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        if (cw > 0) slp.gravity = Gravity.CENTER_HORIZONTAL;
        sv.addView(sheet, slp);
        preview = new FrameLayout(this);
        sheet.addView(preview, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        setContentView(root);
        return sheet;
    }

    private Tokens.Colors colors() {
        boolean dark = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        return dark ? Tokens.UD.dark : Tokens.UD.light;
    }

    @Override
    public void finish() {
        super.finish();
        overridePendingTransition(0, R.anim.wset_out);   // 閉じる時は右へ滑って消える
    }

    /** セクション見出し（カード外 14sp Bold muted）＋角丸のカード（16dp）。返すのはカード（行を足す所）。 */
    private LinearLayout card(LinearLayout sheet, String title, boolean first) {
        sheet.addView(SettingsKit.sectionHeader(this, title, muted, T.small, bold, first));
        LinearLayout b = SettingsKit.cardBox(this, panel, line);
        sheet.addView(b, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return b;
    }

    private void note(LinearLayout sheet, String s) {
        TextView t = text(s, T.small, muted);
        t.setLineSpacing(0, T.leading);
        t.setPadding(dp(6), dp(6), dp(6), 0);
        sheet.addView(t);
    }

    private void divider(LinearLayout c) {
        c.addView(SettingsKit.divider(this, line));
    }

    /** 押している間は押した色・わずかに縮む（io.github.kobaaiapps.style.Press）。 */
    private void pressable(View v) {
        v.setBackground(SettingsKit.pressable(this, 0x00000000, 0x00000000, pressed, accent, 12f, 0f));
        Press.on(v);
    }

    interface Fmt { String of(int v); }
    interface Put { void put(int v); }
    interface On { void put(boolean on); }

    /** 名前と今の値の行＋スライダー（指を離した時に保存・動かしている間は見本だけ）。 */
    private void slider(LinearLayout c, String name, int min, int max, int step, int value, Fmt fmt, Put set) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.VERTICAL);
        row.setPadding(dp(16), dp(12), dp(16), dp(8));
        LinearLayout top = new LinearLayout(this);
        top.addView(text(name, T.name, fg), new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        TextView val = text(fmt.of(value), T.sum, muted);
        top.addView(val);
        row.addView(top);
        SeekBar sb = new SeekBar(this);
        sb.setMinimumHeight(dp(48));
        sb.setPadding(dp(4), dp(10), dp(4), dp(10));
        sb.setMax((max - min) / step);
        sb.setProgress((value - min) / step);
        sb.setProgressTintList(ColorStateList.valueOf(accent));
        sb.setProgressBackgroundTintList(ColorStateList.valueOf(controlLine));
        sb.setThumbTintList(ColorStateList.valueOf(accent));
        sb.setContentDescription(name);
        sb.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(SeekBar s, int p, boolean user) {
                int v = min + p * step;
                val.setText(fmt.of(v));
                set.put(v);
                drawPreview();
                if (!user) changed();          // キーボード・読み上げで動かした時はその場で保存
            }
            @Override public void onStartTrackingTouch(SeekBar s) {}
            @Override public void onStopTrackingTouch(SeekBar s) { changed(); }
        });
        row.addView(sb);
        c.addView(row);
    }

    /** 名前（家族なら顔の丸）とピル型スイッチの行（行全体タップで切り替え・50dp 以上）。 */
    private void toggle(LinearLayout c, Feed.Member mem, String name, boolean on, On put) {
        LinearLayout row = new LinearLayout(this);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(dp(SettingsKit.ROW_MIN_H_DP));
        row.setPadding(dp(16), dp(8), dp(16), dp(8));
        if (mem != null) {
            TextView face = text(mem.name == null || mem.name.isEmpty() ? "?" : mem.name.substring(0, mem.name.offsetByCodePoints(0, 1)), 13,
                    Colors.textOn(mem.color));     // 明るい人の色（黄など）は濃い字
            face.setGravity(Gravity.CENTER);
            GradientDrawable g = new GradientDrawable();
            g.setShape(GradientDrawable.OVAL);
            g.setColor(Colors.argb(mem.color));
            face.setBackground(g);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(28), dp(28));
            lp.setMarginEnd(dp(10));
            row.addView(face, lp);
        }
        LinearLayout.LayoutParams nl = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1);
        nl.setMarginEnd(dp(12));
        row.addView(text(name, T.name, fg), nl);
        SettingsKit.SwitchView sw = new SettingsKit.SwitchView(this, accent, pad, panel, controlLine, onAccent);
        sw.setChecked(on);
        sw.setClickable(false);
        sw.setFocusable(false);
        sw.setOnTouchListener(null);
        sw.setContentDescription(name);
        row.setOnClickListener(v -> {
            sw.toggle();
            put.put(sw.isChecked());
            changed();
        });
        pressable(row);
        row.addView(sw);
        c.addView(row);
    }

    private TextView text(String s, float sp, int color) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        if (regular != null) t.setTypeface(regular);     // BIZ UDPGothic（読めなければ端末の書体）
        return t;
    }

    private int dp(float v) { return Math.round(v * getResources().getDisplayMetrics().density); }
}
