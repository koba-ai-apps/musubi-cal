package io.github.kobaaiapps.musubi.core;

/** 色の決まり（色の帯の上の字は白が基本・白とのコントラスト比 3.0 未満の明るい帯だけ濃い字）。 */
public final class Colors {
    private Colors() {}

    public static final int WHITE = 0xFFFFFFFF;
    public static final int DARK = 0xFF26262A;        // 明るい画面の濃い字

    public static boolean valid(String hex) {
        return hex != null && hex.matches("#[0-9a-fA-F]{6}");
    }

    /** "#rrggbb" → 0xFFrrggbb。読めなければ朱。 */
    public static int argb(String hex) {
        if (!valid(hex)) hex = Plan.ACCENT;
        return 0xFF000000 | Integer.parseInt(hex.substring(1), 16);
    }

    static double lum(int rgb) {
        double[] c = {(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255};
        for (int i = 0; i < 3; i++) {
            double v = c[i] / 255.0;
            c[i] = v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
        }
        return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    }

    /** 白との比（WCAG）。 */
    public static double contrastWithWhite(int rgb) {
        return 1.05 / (lum(rgb) + 0.05);
    }

    /** 帯の上の字の色。 */
    public static int textOn(String hex) {
        return contrastWithWhite(argb(hex)) < 3.0 ? DARK : WHITE;
    }
}
