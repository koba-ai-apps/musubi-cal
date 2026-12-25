package io.github.kobaaiapps.style;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * 2026-12-04（UI の決まり 7本柱改修）: Android 設定画面の共通部品（Java 8・Android SDK のみ）。
 * - カード外のセクション見出し（14sp Bold muted・上余白 18dp）
 * - 最大幅 600dp の角丸カードと左 16dp インセットの区切り線
 * - ピル型トグルスイッチ（50×28dp・ON＝accent 塗り＋右つまみ、OFF＝pad 塗り＋1.5dp controlLine 枠＋枠付き左つまみ）と行全体タップ
 * - 窪み枠セグメント選択（2〜4択は pad 外枠＋選択中 card 浮き出し＋controlLine 枠、5択以上は折り返しグリッド）
 * - 2段構成の目次行（上段：項目名＋右端 ›、下段：現在値の要約 最大2行）
 */
public final class SettingsKit {
    private SettingsKit() {
    }

    public static final int MAX_WIDTH_DP = 600;
    public static final int CARD_RADIUS_DP = 16;
    public static final int SWITCH_W_DP = 50;
    public static final int SWITCH_H_DP = 28;
    public static final int ROW_MIN_H_DP = 50;
    public static final int CTL_H_DP = 36;

    public interface ToggleListener {
        void onToggle(boolean on);
    }

    public interface SegmentListener {
        void onSelect(int index);
    }

    public static int dp(Context c, float v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, c.getResources().getDisplayMetrics()));
    }

    /** 設定画面の最大幅（横長・タブレットでは 600dp 中央寄せ、狭い画面は MATCH_PARENT）。 */
    public static int contentWidthPx(Context c) {
        int sw = c.getResources().getConfiguration().screenWidthDp;
        return sw > MAX_WIDTH_DP + 32 ? dp(c, MAX_WIDTH_DP) : -1;
    }

    public static GradientDrawable roundRect(Context c, int fill, int stroke, float radiusDp, float strokeDp) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(fill);
        g.setCornerRadius(dp(c, radiusDp));
        if (strokeDp > 0) g.setStroke(Math.max(1, dp(c, strokeDp)), stroke);
        return g;
    }

    public static Drawable pressable(Context c, int fill, int stroke, int pressedFill, int accent, float radiusDp, float strokeDp) {
        StateListDrawable s = new StateListDrawable();
        s.addState(new int[]{android.R.attr.state_pressed}, roundRect(c, pressedFill, accent, radiusDp, Math.max(1f, strokeDp)));
        s.addState(new int[]{}, roundRect(c, fill, stroke, radiusDp, strokeDp));
        return s;
    }

    /** カード外のセクション見出し（カードの上に置き、まとまりを一目で分ける）。 */
    public static TextView sectionHeader(Context c, String title, int mutedColor, int sizeSp, Typeface bold, boolean first) {
        TextView h = new TextView(c);
        h.setText(title);
        h.setTextSize(Math.max(14, sizeSp));
        h.setTextColor(mutedColor);
        h.setTypeface(bold != null ? bold : Typeface.DEFAULT_BOLD);
        h.setPadding(dp(c, 6), dp(c, first ? 6 : 18), dp(c, 6), dp(c, 6));
        return h;
    }

    /**
     * 角丸の設定カード本体。外枠の線は前景（中の行より上）に描き、中の行はカードの角丸で切り抜く。
     * 線を背景に描くと、行の地（角 12 の丸み）が線を隠し、行の継ぎ目だけ線が見えて縁がボコボコになる（2026-12-20）。
     */
    public static LinearLayout cardBox(Context c, int cardColor, int lineColor) {
        LinearLayout box = new LinearLayout(c);
        box.setOrientation(LinearLayout.VERTICAL);
        if (android.os.Build.VERSION.SDK_INT >= 23) {
            box.setBackground(roundRect(c, cardColor, 0, CARD_RADIUS_DP, 0f));
            box.setForeground(roundRect(c, 0x00000000, lineColor, CARD_RADIUS_DP, 1f));
            box.setClipToOutline(true);
        } else {
            box.setBackground(roundRect(c, cardColor, lineColor, CARD_RADIUS_DP, 1f));
        }
        box.setElevation(dp(c, 1));
        box.setPadding(0, dp(c, 2), 0, dp(c, 2));
        return box;
    }

    /** カード内の行間区切り線（左 16dp インセット）。 */
    public static View divider(Context c, int lineColor) {
        View v = new View(c);
        v.setBackgroundColor(lineColor);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, Math.max(1, dp(c, 1)));
        lp.leftMargin = dp(c, 16);
        v.setLayoutParams(lp);
        return v;
    }

    /**
     * ピル型トグルスイッチ（50×28dp）。
     * ON＝onColor（通常 accent）塗り＋右端白い丸つまみ。
     * OFF＝pad 塗り＋1.5dp controlLine 枠＋左端つまみ（card 塗り＋1.5dp controlLine 枠で明るい和紙地でも輪郭が溶けない）。
     */
    public static final class SwitchView extends View {
        private boolean checked;
        private int onColor;
        private final int padColor, cardColor, controlLine, onKnobColor;
        private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint stroke = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF rect = new RectF();
        private ToggleListener listener;

        public SwitchView(Context c, int onColor, int padColor, int cardColor, int controlLine, int onKnobColor) {
            super(c);
            this.onColor = onColor;
            this.padColor = padColor;
            this.cardColor = cardColor;
            this.controlLine = controlLine;
            this.onKnobColor = onKnobColor;
            stroke.setStyle(Paint.Style.STROKE);
            setClickable(true);
            setFocusable(true);
            setHapticFeedbackEnabled(true);
            setOnTouchListener(new OnTouchListener() {
                public boolean onTouch(View v, MotionEvent e) {
                    Press.fx(v, e, true);
                    return false;
                }
            });
            setOnClickListener(new OnClickListener() {
                public void onClick(View v) {
                    toggle();
                }
            });
        }

        public void setOnColor(int color) {
            this.onColor = color;
            invalidate();
        }

        public boolean isChecked() {
            return checked;
        }

        public void setChecked(boolean on) {
            this.checked = on;
            setContentDescription(on ? "オン" : "オフ");
            invalidate();
        }

        public void setToggleListener(ToggleListener l) {
            this.listener = l;
        }

        public void toggle() {
            setChecked(!checked);
            if (listener != null) listener.onToggle(checked);
        }

        @Override
        protected void onMeasure(int ws, int hs) {
            setMeasuredDimension(dp(getContext(), SWITCH_W_DP), dp(getContext(), SWITCH_H_DP));
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float w = getWidth(), h = getHeight();
            float sw = Math.max(1.5f, dp(getContext(), 1.5f));
            float half = sw / 2f;
            rect.set(half, half, w - half, h - half);
            float rad = rect.height() / 2f;
            if (checked) {
                fill.setColor(onColor);
                canvas.drawRoundRect(rect, rad, rad, fill);
                float kr = (h - dp(getContext(), 6)) / 2f;
                float cx = w - dp(getContext(), 3) - kr;
                fill.setColor(onKnobColor);
                canvas.drawCircle(cx, h / 2f, kr, fill);
            } else {
                fill.setColor(padColor);
                canvas.drawRoundRect(rect, rad, rad, fill);
                stroke.setStrokeWidth(sw);
                stroke.setColor(controlLine);
                canvas.drawRoundRect(rect, rad, rad, stroke);
                float kr = (h - dp(getContext(), 8)) / 2f;
                float cx = dp(getContext(), 4) + kr;
                fill.setColor(cardColor);
                canvas.drawCircle(cx, h / 2f, kr, fill);
                canvas.drawCircle(cx, h / 2f, kr, stroke);
            }
        }
    }

    /**
     * 窪み枠セグメント選択（2〜4択は一体型の pad トレイ＋選択中 card サム、5択以上は2段グリッドで文字潰れを防ぐ）。
     */
    public static LinearLayout segmented(final Context c, final String[] labels, int initial,
                                         final int cardColor, final int padColor, final int lineColor,
                                         final int controlLine, final int pressedColor, final int accentColor,
                                         final int fgColor, final int mutedColor, final int sizeSp,
                                         final Typeface regular, final Typeface bold,
                                         final SegmentListener pick) {
        final Button[] bs = new Button[labels.length];
        final boolean multiRow = labels.length >= 5;
        final Runnable[] redraw = new Runnable[1];
        final int[] cur = {Math.max(-1, Math.min(labels.length - 1, initial))};   // -1＝今の値が分からない・一覧に無い＝どれも選んだ見た目にしない

        for (int i = 0; i < labels.length; i++) {
            final int k = i;
            Button b = new Button(c);
            b.setText(labels[i]);
            b.setAllCaps(false);
            b.setTextSize(sizeSp);
            b.setPadding(dp(c, 8), 0, dp(c, 8), 0);
            b.setMinHeight(0);
            b.setMinWidth(0);
            b.setMinimumHeight(0);
            b.setMinimumWidth(0);
            b.setStateListAnimator(null);
            b.setElevation(0);
            b.setMaxLines(1);
            if (android.os.Build.VERSION.SDK_INT >= 26) {
                b.setAutoSizeTextTypeUniformWithConfiguration(11, Math.max(12, sizeSp), 1, TypedValue.COMPLEX_UNIT_SP);
            } else {
                b.setTextSize(Math.max(11, sizeSp - 1));
            }
            b.setHapticFeedbackEnabled(true);
            b.setOnTouchListener(new View.OnTouchListener() {
                public boolean onTouch(View v, MotionEvent e) {
                    Press.fx(v, e, true);
                    return false;
                }
            });
            b.setOnClickListener(new View.OnClickListener() {
                public void onClick(View v) {
                    cur[0] = k;
                    redraw[0].run();
                    if (pick != null) pick.onSelect(k);
                }
            });
            bs[i] = b;
        }

        redraw[0] = new Runnable() {
            public void run() {
                for (int i = 0; i < bs.length; i++) {
                    boolean on = i == cur[0];
                    bs[i].setTypeface(on ? (bold != null ? bold : Typeface.DEFAULT_BOLD) : regular);
                    bs[i].setTextColor(on ? fgColor : mutedColor);
                    if (multiRow) {
                        bs[i].setBackground(on
                                ? roundRect(c, cardColor, accentColor, 10f, 2f)
                                : pressable(c, padColor, lineColor, pressedColor, accentColor, 10f, 1f));
                    } else {
                        bs[i].setBackground(on
                                ? roundRect(c, cardColor, controlLine, 9f, 1.5f)
                                : pressable(c, 0x00000000, 0x00000000, pressedColor, controlLine, 9f, 0f));
                    }
                }
            }
        };
        redraw[0].run();

        if (!multiRow) {
            LinearLayout tray = new LinearLayout(c);
            tray.setOrientation(LinearLayout.HORIZONTAL);
            tray.setBaselineAligned(false);
            int p = dp(c, 3);
            tray.setPadding(p, p, p, p);
            tray.setBackground(roundRect(c, padColor, lineColor, 12f, 1f));
            for (int i = 0; i < bs.length; i++) {
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, dp(c, CTL_H_DP) - 2 * p, 1f);   // 枠の内側（上下の余白を引く）ちょうど＝選んだ物の枠が外の枠に重ならない
                if (i > 0) lp.leftMargin = dp(c, 2);
                tray.addView(bs[i], lp);
            }
            return tray;
        }

        LinearLayout grid = new LinearLayout(c);
        grid.setOrientation(LinearLayout.VERTICAL);
        int cols = 3;
        for (int start = 0; start < bs.length; start += cols) {
            LinearLayout r = new LinearLayout(c);
            r.setOrientation(LinearLayout.HORIZONTAL);
            r.setBaselineAligned(false);
            int end = Math.min(bs.length, start + cols);
            for (int i = start; i < end; i++) {
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, dp(c, CTL_H_DP), 1f);
                if (i > start) lp.leftMargin = dp(c, 6);
                r.addView(bs[i], lp);
            }
            LinearLayout.LayoutParams rl = new LinearLayout.LayoutParams(-1, -2);
            if (start > 0) rl.topMargin = dp(c, 6);
            grid.addView(r, rl);
        }
        return grid;
    }

    /** 2段構成の目次行（上：太字タイトル、下：現在値の要約 最大2行、右端：中央揃えの ›）。 */
    public static LinearLayout indexRow(Context c, String title, TextView summaryOut,
                                        int cardColor, int pressedColor, int accentColor,
                                        int fgColor, int mutedColor, int titleSp, int sumSp,
                                        Typeface regular, Typeface bold, View.OnClickListener click) {
        LinearLayout r = new LinearLayout(c);
        r.setOrientation(LinearLayout.HORIZONTAL);
        r.setGravity(Gravity.CENTER_VERTICAL);
        r.setMinimumHeight(dp(c, 58));
        r.setPadding(dp(c, 16), dp(c, 10), dp(c, 14), dp(c, 10));
        r.setBackground(pressable(c, cardColor, cardColor, pressedColor, accentColor, 12f, 0f));

        LinearLayout left = new LinearLayout(c);
        left.setOrientation(LinearLayout.VERTICAL);
        TextView tv = new TextView(c);
        tv.setText(title);
        tv.setTextSize(titleSp);
        tv.setTextColor(fgColor);
        tv.setTypeface(bold != null ? bold : Typeface.DEFAULT_BOLD);
        tv.setMaxLines(1);
        tv.setEllipsize(TextUtils.TruncateAt.END);
        left.addView(tv, new LinearLayout.LayoutParams(-1, -2));

        summaryOut.setTextSize(sumSp);
        summaryOut.setTextColor(mutedColor);
        if (regular != null) summaryOut.setTypeface(regular);
        summaryOut.setMaxLines(2);
        summaryOut.setEllipsize(TextUtils.TruncateAt.END);
        summaryOut.setPadding(0, dp(c, 2), 0, 0);
        left.addView(summaryOut, new LinearLayout.LayoutParams(-1, -2));

        r.addView(left, new LinearLayout.LayoutParams(0, -2, 1f));

        TextView arrow = new TextView(c);
        arrow.setText("›");
        arrow.setTextSize(titleSp + 4);
        arrow.setTextColor(mutedColor);
        if (regular != null) arrow.setTypeface(regular);
        arrow.setPadding(dp(c, 10), 0, 0, 0);
        r.addView(arrow, new LinearLayout.LayoutParams(-2, -2));

        r.setContentDescription(title + "（タップして開く）");
        r.setOnClickListener(click);
        return r;
    }
}
