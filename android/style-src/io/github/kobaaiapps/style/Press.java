package io.github.kobaaiapps.style;

import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.view.HapticFeedbackConstants;
import android.view.MotionEvent;
import android.view.View;

/**
 * 押したら必ず反応する（画面の決まり「開き方・閉じ方」・2026-11-18）: 押した色＋わずかに縮む（0.95 倍・手元の形）。
 * 押した色は {@link #bg}、縮むのは {@link #on}。どちらも全アプリで同じ形にする。
 */
public final class Press {
    private Press() {}

    /** 押している間だけ縮む（離すと戻る）。クリックは今までどおり通す。震えは haptic が true の時だけ。 */
    public static void on(View v, final boolean haptic) {
        if (v == null) return;
        v.setOnTouchListener(new View.OnTouchListener() {
            public boolean onTouch(View x, MotionEvent e) {
                fx(x, e, haptic);
                return false;
            }
        });
    }

    public static void on(View v) { on(v, false); }

    /** 自分の OnTouchListener を持つ部品は、その中からこれを呼ぶ。 */
    public static void fx(View v, MotionEvent e, boolean haptic) {
        int m = e.getActionMasked();
        if (m == MotionEvent.ACTION_DOWN && v.isEnabled()) {
            if (haptic) v.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP);
            v.animate().scaleX(Kit.PRESS_SCALE).scaleY(Kit.PRESS_SCALE).setDuration(60).start();
        } else if (m == MotionEvent.ACTION_UP || m == MotionEvent.ACTION_CANCEL) {
            v.animate().scaleX(1f).scaleY(1f).setDuration(120).start();
        }
    }

    /** 角丸の地。押している間は pressed 色と強めの縁（手が汚れていても押せたと分かる）。 */
    public static Drawable bg(int fill, int stroke, int pressed, int pressedStroke, float radiusPx, int strokePx) {
        StateListDrawable s = new StateListDrawable();
        s.addState(new int[]{android.R.attr.state_pressed}, card(pressed, pressedStroke, radiusPx, strokePx));
        s.addState(new int[]{}, card(fill, stroke, radiusPx, strokePx));
        return s;
    }

    /** 色の役（Tokens）から。押した色は pressed・縁は強めの色（朱）。 */
    public static Drawable bg(Tokens.Colors c, int fill, float radiusPx, int strokePx) {
        return bg(fill, c.line, c.pressed, c.accent, radiusPx, strokePx);
    }

    static GradientDrawable card(int fill, int stroke, float radiusPx, int strokePx) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(fill);
        g.setCornerRadius(radiusPx);
        if (strokePx > 0) g.setStroke(strokePx, stroke);
        return g;
    }
}
