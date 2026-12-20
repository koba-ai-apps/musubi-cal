package io.github.kobaaiapps.style;

import android.content.Context;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.accessibility.AccessibilityNodeInfo;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * 状態の帯（2026-12-18 つむぎの画面刷新・段 A・計画 7.2）: 画面の上端に常に出す細い 1 本の帯。
 * 高さ 44dp 以上（字が大きめの設定では中身に合わせて伸びる）・pad の地・下に 1dp の line・左右の余白 16dp。
 * 左に状態のピル（28dp）・中に一言（14sp muted・1 行・末尾を省略）・右に任意の ›（押せる時だけ）。
 * 全体を押せるのは onClick を渡した時だけ（Press の反応と ›）。渡さなければ押せず › も出さない。
 * ピルの色の組は {@link BandLook} が Tokens.contrast で選ぶ（白が 4.5 に届かない塗りは「pad の地＋controlLine の枠＋字の役の色」）。
 * 字は BIZ UDPGothic（Tokens.Type.udFont の時）。MIN_SDK 21 のアプリからも組める（API 26 以上の呼び出しは UdFont の中で守ってある）。
 * 使い方: {@code StatusBand b = new StatusBand(ctx, colors, type); b.set(BandLook.Level.CALM, "待ち受け中", "事務所の親機と接続中", onClickOrNull);}
 */
public final class StatusBand extends LinearLayout {
    private Tokens.Colors colors;
    private final Tokens.Type type;
    private final LinearLayout row;
    private final View line;
    private final LinearLayout pillBox;
    private final View dot;
    private final TextView pillText, msgText, go;
    private int insetL, insetR;
    private String speakPrefix = BandLook.SPEAK_PREFIX;

    private BandLook.Level level = BandLook.Level.MUTED;
    private String pill = "", text = "";
    /** 読み上げの名前に使う字（見える字と同じだが、setQuiet の更新では替わらない）。 */
    private String speakPill = "", speakText = "";
    private Runnable onClick;

    public StatusBand(Context ctx, Tokens.Colors colors, Tokens.Type type) {
        super(ctx);
        this.colors = colors;
        this.type = type;
        setOrientation(VERTICAL);
        setMinimumHeight(dp(Tokens.Dims.band));
        Typeface reg = type != null && type.udFont ? UdFont.regularOrDefault(ctx) : null;
        Typeface bold = type != null && type.udFont ? UdFont.bold(ctx) : Typeface.DEFAULT_BOLD;

        row = new LinearLayout(ctx);
        row.setOrientation(HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(dp(Tokens.Dims.band) - lineH());
        addView(row, new LayoutParams(-1, -2));

        pillBox = new LinearLayout(ctx);
        pillBox.setOrientation(HORIZONTAL);
        pillBox.setGravity(Gravity.CENTER_VERTICAL);
        pillBox.setMinimumHeight(dp(Tokens.Dims.pill));
        dot = new View(ctx);
        LayoutParams dlp = new LayoutParams(dp(Tokens.Dims.dot), dp(Tokens.Dims.dot));
        dlp.rightMargin = dp(6);
        pillBox.addView(dot, dlp);
        pillText = label(ctx, bold, 1);
        pillBox.addView(pillText, new LayoutParams(-2, -2));
        LayoutParams plp = new LayoutParams(-2, -2);
        plp.rightMargin = dp(10);
        row.addView(pillBox, plp);

        msgText = label(ctx, reg, 1);
        msgText.setEllipsize(TextUtils.TruncateAt.END);
        row.addView(msgText, new LayoutParams(0, -2, 1f));

        go = label(ctx, bold, 1);
        go.setText("›");
        LayoutParams glp = new LayoutParams(-2, -2);
        glp.leftMargin = dp(8);
        row.addView(go, glp);

        line = new View(ctx);
        addView(line, new LayoutParams(-1, lineH()));

        // 読み上げは帯ぜんぶで 1 つ（中の字は別々に読ませない）・状態が替わったら知らせる
        row.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_YES);
        setFocusable(true);
        setAccessibilityLiveRegion(ACCESSIBILITY_LIVE_REGION_POLITE);
        setAccessibilityDelegate(new AccessibilityDelegate() {
            @Override
            public void onInitializeAccessibilityNodeInfo(View host, AccessibilityNodeInfo info) {
                super.onInitializeAccessibilityNodeInfo(host, info);
                if (onClick != null) info.setClassName(Button.class.getName());
            }
        });
        apply();
    }

    private TextView label(Context ctx, Typeface tf, int lines) {
        TextView t = new TextView(ctx);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        t.setMaxLines(lines);
        t.setSingleLine(true);
        if (tf != null) t.setTypeface(tf);
        t.setIncludeFontPadding(false);
        return t;
    }

    /** 状態を替える。onClickOrNull が null なら押せない（› も出さない）。 */
    public void set(BandLook.Level level, String pill, String text, Runnable onClickOrNull) {
        set(level, pill, text, onClickOrNull, null, null);
    }

    /**
     * 状態を替える（読み上げの名前だけ見える字と別にする）。speakPill・speakText が null なら見える字と同じ。
     * 時計のように毎秒替わる字を見せる時、読み上げには時計の入らない名前を渡し、毎秒の更新は {@link #setQuiet} で行う。
     */
    public void set(BandLook.Level level, String pill, String text, Runnable onClickOrNull, String speakPill, String speakText) {
        this.level = level == null ? BandLook.Level.MUTED : level;
        this.pill = pill == null ? "" : pill;
        this.text = text == null ? "" : text;
        this.onClick = onClickOrNull;
        this.speakPill = speakPill == null ? this.pill : speakPill;
        this.speakText = speakText == null ? this.text : speakText;
        apply();
    }

    /**
     * 見える字だけ替える（読み上げの名前と知らせは替えない）。秒だけが変わる時（通話中 01:24 → 01:25・あと N 秒）に毎秒読み上げさせないため。
     * 強さ・押せるかどうかは今のまま。状態が替わった時は {@link #set} を使う（そちらは読み上げる）。
     */
    public void setQuiet(String pill, String text) {
        this.pill = pill == null ? "" : pill;
        this.text = text == null ? "" : text;
        pillText.setText(this.pill);
        msgText.setText(this.text);
        msgText.setVisibility(this.text.isEmpty() ? GONE : VISIBLE);
    }

    /** 見た目の切り替え（明暗・見た目の組）。今の状態はそのまま。 */
    public void setColors(Tokens.Colors c) {
        if (c == null) return;
        this.colors = c;
        apply();
    }

    /** 左右の余白を足す（画面の切り欠きの分・px）。 */
    public void setInsets(int leftPx, int rightPx) {
        insetL = Math.max(0, leftPx);
        insetR = Math.max(0, rightPx);
        row.setPadding(dp(16) + insetL, 0, dp(16) + insetR, 0);
    }

    /** 読み上げの前置き（既定「状態: 」・英語の画面などで替える）。 */
    public void setSpeakPrefix(String prefix) {
        speakPrefix = prefix == null ? "" : prefix;
        apply();
    }

    /** 今の強さ（試験・使う側の確かめ用）。 */
    public BandLook.Level level() {
        return level;
    }

    private void apply() {
        Tokens.Colors c = colors;
        BandLook.Look k = BandLook.pick(level, c);
        row.setPadding(dp(16) + insetL, 0, dp(16) + insetR, 0);
        row.setBackground(Press.bg(c.pad, c.line, c.pressed, c.pressed, 0, 0));
        line.setBackgroundColor(c.line);

        pillText.setText(pill);
        pillText.setTextColor(k.text);
        msgText.setText(text);
        msgText.setTextColor(c.muted);
        msgText.setVisibility(text.isEmpty() ? GONE : VISIBLE);

        GradientDrawable pb = new GradientDrawable();
        if (k.filled) {
            pb.setColor(k.fill);
        } else if (k.outlined) {
            pb.setColor(c.pad);
            pb.setStroke(Math.max(1, dp(1.5f)), k.stroke);
        } else {
            pb.setColor(0);
        }
        pb.setCornerRadius(dp(999));
        pillBox.setBackground(pb);
        int padH = k.dot ? 0 : dp(12);
        pillBox.setPadding(padH, 0, padH, 0);
        if (k.dot) {
            GradientDrawable d = new GradientDrawable();
            d.setShape(GradientDrawable.OVAL);
            d.setColor(k.text);
            dot.setBackground(d);
            dot.setVisibility(VISIBLE);
        } else {
            dot.setVisibility(GONE);
        }

        boolean clickable = onClick != null;
        go.setTextColor(c.muted);
        go.setVisibility(clickable ? VISIBLE : GONE);
        setClickable(clickable);
        if (clickable) {
            setOnClickListener(new OnClickListener() {
                public void onClick(View v) {
                    Runnable r = StatusBand.this.onClick;
                    if (r != null) r.run();
                }
            });
            Press.on(this);
        } else {
            setOnClickListener(null);
            setOnTouchListener(null);
            setClickable(false);
            setScaleX(1f);
            setScaleY(1f);
        }
        setContentDescription(BandLook.describe(speakPrefix, speakPill, speakText));
    }

    private int lineH() {
        return Math.max(1, dp(1));
    }

    private int dp(float v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }
}
