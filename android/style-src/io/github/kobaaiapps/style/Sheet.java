package io.github.kobaaiapps.style;

import android.app.Activity;
import android.os.Build;
import android.view.View;
import android.view.WindowManager;
import android.view.animation.DecelerateInterpolator;

import java.util.WeakHashMap;

/**
 * ⚙ の頁を同じ画面の全面に右から滑らせて出す（画面の決まり「開き方・閉じ方」・2026-11-18）。
 * 別の画面（Activity）・Android 標準の設定画面は使わない。閉じる時は右へ滑って消える（その間も {@link #isOpen} は false）。
 */
public final class Sheet {
    private Sheet() {}

    private static final WeakHashMap<View, Boolean> OPEN = new WeakHashMap<>();

    /** 開いているか（閉じる動きの途中は閉じている扱い＝戻るキーを2度数えない）。 */
    public static boolean isOpen(View v) {
        Boolean b = OPEN.get(v);
        return b != null && b;
    }

    /** 出す・しまう。動かずに替えたい時（回した後の作り直しなど）は {@link #set}。 */
    public static void show(final View v, boolean on) {
        if (v == null) return;
        if (on == isOpen(v) && (on ? v.getVisibility() == View.VISIBLE : v.getVisibility() != View.VISIBLE)) return;
        OPEN.put(v, on);
        float w = width(v);
        v.animate().cancel();
        if (on) {
            // 閉じる途中（まだ見えている）で開き直した時は今の位置から戻す（右端へ跳ばない・11/18 査読）
            if (v.getVisibility() != View.VISIBLE) v.setTranslationX(w);
            v.setVisibility(View.VISIBLE);
            v.animate().translationX(0).setDuration(Kit.SLIDE_MS).setInterpolator(new DecelerateInterpolator()).withEndAction(null).start();
        } else {
            v.animate().translationX(w).setDuration(Kit.SLIDE_MS).setInterpolator(new DecelerateInterpolator())
                    .withEndAction(new Runnable() { public void run() {
                        if (!isOpen(v)) {
                            v.setVisibility(View.GONE);
                            v.setTranslationX(0);
                        }
                    }}).start();
        }
    }

    /** 動かさずに替える。 */
    public static void set(View v, boolean on) {
        if (v == null) return;
        OPEN.put(v, on);
        v.animate().cancel();
        v.setTranslationX(0);
        v.setVisibility(on ? View.VISIBLE : View.GONE);
    }

    /** ⚙ の中で次の頁へ送る（中身を右から）・戻る（左から少し）。中身を入れ替えた直後に呼ぶ。 */
    public static void turn(View page, boolean forward) {
        if (page == null) return;
        float w = width(page);
        page.animate().cancel();
        page.setTranslationX(forward ? w : -w / 4f);
        page.setAlpha(forward ? 1f : 0.6f);
        page.animate().translationX(0).alpha(1f).setDuration(Kit.SLIDE_MS).setInterpolator(new DecelerateInterpolator()).start();
    }

    /**
     * 切り欠き（カメラの穴）の所まで和紙を描く（11/18 ある機種を横にすると ⚙ が黒い帯だった）。
     * 字と釦は窓の余白（WindowInsets）で切り欠きを避ける＝呼んだアプリは中身に余白を付ける。
     */
    public static void toCutout(Activity a) {
        if (Build.VERSION.SDK_INT < 28 || a == null) return;
        WindowManager.LayoutParams lp = a.getWindow().getAttributes();
        lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        a.getWindow().setAttributes(lp);
    }

    private static float width(View v) {
        int w = v.getWidth();
        if (w <= 0 && v.getParent() instanceof View) w = ((View) v.getParent()).getWidth();
        if (w <= 0) w = v.getResources().getDisplayMetrics().widthPixels;
        return w;
    }
}
