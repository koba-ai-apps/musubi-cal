package io.github.kobaaiapps.style;

/**
 * 状態の帯（{@link StatusBand}）の色の組を選ぶ所。Android に頼らない＝試験（StatusBandTest）が javac と java だけで回る。
 * 強さ（Level）ごとに「塗り＋白い字」か「pad の地＋controlLine の枠＋字の役の色」かを、{@link Tokens#contrast} で実行時に決める
 * （色の決め打ちの表は持たない・2026-12-18 つむぎの画面刷新の計画 7.2）。
 * 塗りの上の字は {@link Tokens#ON_STATUS}（白）。白と塗りのコントラストが {@link #MIN_TEXT} に届かない組は枠の形に落とす。
 */
public final class BandLook {
    private BandLook() {
    }

    /** 字と地のコントラストの下限（WCAG 2.x AA）。 */
    public static final double MIN_TEXT = 4.5;

    /**
     * 強さ。CALM＝普段の正常（待ち受け中）・MUTED＝静かな案内（初期設定中・通話終了）・RING＝着信・TALK＝通話中・WARN＝注意・BAD＝異常。
     * CALM・MUTED は塗りなし（点と字だけ）・ほかの4つは強い（塗り、届かなければ枠）。
     */
    public enum Level {
        CALM, MUTED, RING, TALK, WARN, BAD
    }

    /** ピルの見た目。filled なら fill の塗り＋text の字・outlined なら pad の地＋stroke の枠＋text の字・どちらでもなければ（dot なら点つき）字だけ。 */
    public static final class Look {
        public final boolean filled, outlined, dot;
        /** 塗り（filled の時だけ）。 */
        public final int fill;
        /** 枠（outlined の時だけ・controlLine）。 */
        public final int stroke;
        /** ピルの字（dot の時は点も同じ色）。 */
        public final int text;

        Look(boolean filled, boolean outlined, boolean dot, int fill, int stroke, int text) {
            this.filled = filled;
            this.outlined = outlined;
            this.dot = dot;
            this.fill = fill;
            this.stroke = stroke;
            this.text = text;
        }
    }

    /** 強い強さ（RING・TALK・WARN・BAD）か。 */
    public static boolean strong(Level l) {
        return l == Level.RING || l == Level.TALK || l == Level.WARN || l == Level.BAD;
    }

    /** 強い強さの塗りの色（CALM・MUTED は塗りなし＝0）。 */
    static int fillOf(Level l, Tokens.Colors c) {
        switch (l) {
            case RING:
                return c.accent;
            case TALK:
                return c.good;
            case WARN:
                return c.warn;
            case BAD:
                return c.bad;
            default:
                return 0;
        }
    }

    /** 枠の形に落ちた時の字の役の色（CALM/TALK＝goodText・BAD＝badText・RING＝accentText・WARN＝warn・pad に 4.5 届かなければ fg）。 */
    static int roleText(Level l, Tokens.Colors c) {
        switch (l) {
            case CALM:
            case TALK:
                return c.goodText;
            case BAD:
                return c.badText;
            case RING:
                return c.accentText;
            case WARN:
                return Tokens.contrast(c.warn, c.pad) >= MIN_TEXT ? c.warn : c.fg;
            default:
                return c.muted;
        }
    }

    /** 色の役（Tokens.Colors）から、その強さのピルの見た目を選ぶ。帯の地は c.pad。 */
    public static Look pick(Level l, Tokens.Colors c) {
        if (l == Level.CALM) return new Look(false, false, true, 0, 0, c.goodText);
        if (l == Level.MUTED) return new Look(false, false, true, 0, 0, c.muted);
        int fill = fillOf(l, c);
        if (Tokens.contrast(Tokens.ON_STATUS, fill) >= MIN_TEXT) return new Look(true, false, false, fill, 0, Tokens.ON_STATUS);
        return new Look(false, true, false, 0, c.controlLine, roleText(l, c));
    }

    /** 読み上げの前置き（アプリが言語に合わせて替えてよい＝StatusBand.setSpeakPrefix）。 */
    public static final String SPEAK_PREFIX = "状態: ";

    /** 読み上げの名前（「状態: <ピル>、<一言>」・一言が空ならピルだけ・押せる時の › は読まない＝含めない）。 */
    public static String describe(String prefix, String pill, String text) {
        String p = pill == null ? "" : pill;
        String t = text == null ? "" : text;
        String h = (prefix == null ? "" : prefix) + p;
        return t.isEmpty() ? h : h + "、" + t;
    }
}
