package io.github.kobaaiapps.style;

import android.app.Activity;
import android.graphics.Typeface;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.TextView;

import java.util.WeakHashMap;

/**
 * 知らせは画面の下に重ねる札（3秒・和紙の地）＝Toast・alert の代わり（画面の決まり「開き方・閉じ方」・2026-11-18）。
 * 重ねるので下の釦は動かない。続けて出すと前の札の字を入れ替えて 3 秒数え直す。
 */
public final class Note {
    private Note() {}

    private static final WeakHashMap<FrameLayout, TextView> CARDS = new WeakHashMap<>();

    /** Activity の中身（android.R.id.content）の下に出す。 */
    public static void show(Activity a, String msg, Tokens.Colors c, Typeface tf) {
        if (a == null || a.isFinishing()) return;
        View root = a.findViewById(android.R.id.content);
        if (root instanceof FrameLayout) show((FrameLayout) root, msg, c, tf);
    }

    public static void show(FrameLayout host, String msg, Tokens.Colors c, Typeface tf) {
        if (host == null || msg == null || msg.isEmpty()) return;
        TextView t = CARDS.get(host);
        if (t == null || t.getParent() != host) {
            t = new TextView(host.getContext());
            float d = host.getResources().getDisplayMetrics().density;
            t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            t.setMaxLines(2);
            t.setEllipsize(TextUtils.TruncateAt.END);
            t.setGravity(Gravity.CENTER);
            t.setPadding((int) (18 * d), (int) (12 * d), (int) (18 * d), (int) (12 * d));
            t.setElevation(6 * d);
            FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(-2, -2, Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
            lp.bottomMargin = (int) (28 * d);
            lp.leftMargin = lp.rightMargin = (int) (16 * d);
            host.addView(t, lp);
            CARDS.put(host, t);
        }
        final TextView card = t;
        float d = host.getResources().getDisplayMetrics().density;
        card.setBackground(Press.card(c.card, c.line, 14 * d, Math.max(1, (int) d)));
        card.setTextColor(c.fg);
        if (tf != null) card.setTypeface(tf);
        card.setText(msg);
        card.bringToFront();
        card.removeCallbacks((Runnable) card.getTag());
        card.animate().cancel();
        if (card.getVisibility() != View.VISIBLE) {
            card.setAlpha(0f);
            card.setVisibility(View.VISIBLE);
        }
        card.animate().alpha(1f).setDuration(150).start();
        Runnable hide = new Runnable() { public void run() {
            card.animate().alpha(0f).setDuration(200).withEndAction(new Runnable() { public void run() {
                card.setVisibility(View.GONE);
            }}).start();
        }};
        card.setTag(hide);
        card.postDelayed(hide, Kit.NOTE_MS);
    }
}
