package io.github.kobaaiapps.style;

/**
 * 1.31（11/10「文字の大きさ、フォント、配色などにもこだわって」「ui の方向が決まったら、他のアプリ、web ページやアプリにも波及させて」）:
 * 字と色の役（名前の付いた役）。Android に頼らない＝試験で字と地のコントラストを確かめる（WCAG 2.x の比・字 4.5 以上・大きな字と操作部品の輪郭 3 以上）。
 * 2026-12-04（UI の決まり 7本柱改修）: 操作部品の輪郭色 controlLine（card・pad・bg のどれに対しても 3.0 以上）を追加し、
 * 暗い画面の muted を主ラベル（fg）と明度差がはっきり出る濃さに調整（4.5 以上は維持）。
 *
 * 色の役: bg＝地（明るい地は和紙の色・別の自作アプリ と同じ #f3efe7）・card＝カード・line＝区切り線・controlLine＝操作部品の枠（スイッチ OFF・入力欄・小ボタン）・
 * fg＝字・muted＝薄い字（見出し・要約・補足）・accent＝強め（釦の塗り・ON の印）・accentText＝強めの字（地の上の字）・onAccent＝強めの上の字・
 * good＝成功・bad＝失敗・warn＝注意・pad＝窪み枠や触る面・pressed＝押している間。状態の色（good・bad）は強め（accent）と別の色にする。
 * 字の役（sp）: head＝頁の帯の見出し・name＝行の名前・sum＝要約／説明・small＝添え・button＝本体の大きな釦・key＝キーの釦・
 * result＝結果の大きな字・status＝接続状態の詳しく。数字は桁をそろえる（tnum の無い書体は等幅の形で）。
 */
public final class Tokens {
    private Tokens() {
    }

    public static final class Colors {
        public final int bg, card, line, controlLine, fg, muted, accent, accentText, onAccent, good, bad, warn, pad, pressed;
        /** 地の上の失敗の字（確かめの字・「もう一度」・断った訳）。bad は白い字の帯の塗り＝暗い地では字として読めない色もある（電話の査読 重4）。 */
        public final int badText;
        /**
         * 11/11（ほかのアプリへ広げた時の査読）: 地の上の成功の字（「つながっています」「直接」）。good は白い字の帯の塗り＝
         * 暗い地では字として 3.6 しかなく、明るい地も和紙の絵の濃い所で 4.5 を割る。
         */
        public final int goodText;
        /**
         * 11/11（暦のアプリの明るい画面の日曜・祝日の赤を基準に届く濃さに）: 暦の日曜・祝日の赤（sun）と土曜の青（sat）＝地の上の字。
         * 暦のアプリ（colors.xml の w_sun・w_sat）と Web（ud.css の --sun・--sat）が同じ値を読む。
         */
        public final int sun, sat;

        public Colors(int bg, int card, int line, int fg, int muted, int accent, int accentText, int onAccent, int good, int bad, int warn,
                      int pad, int pressed) {
            this(bg, card, line, fg, muted, accent, accentText, onAccent, good, bad, warn, pad, pressed, bad);
        }

        public Colors(int bg, int card, int line, int fg, int muted, int accent, int accentText, int onAccent, int good, int bad, int warn,
                      int pad, int pressed, int badText) {
            this(bg, card, line, fg, muted, accent, accentText, onAccent, good, bad, warn, pad, pressed, badText, good);
        }

        public Colors(int bg, int card, int line, int fg, int muted, int accent, int accentText, int onAccent, int good, int bad, int warn,
                      int pad, int pressed, int badText, int goodText) {
            this(bg, card, line, fg, muted, accent, accentText, onAccent, good, bad, warn, pad, pressed, badText, goodText,
                    luminance(bg) > 0.5 ? 0xFFC0392B : 0xFFF08F80, luminance(bg) > 0.5 ? 0xFF2F6DB5 : 0xFF86B5EC);
        }

        public Colors(int bg, int card, int line, int fg, int muted, int accent, int accentText, int onAccent, int good, int bad, int warn,
                      int pad, int pressed, int badText, int goodText, int sun, int sat) {
            this(bg, card, line, luminance(bg) > 0.5 ? 0xFF787064 : 0xFF828794, fg, muted, accent, accentText, onAccent, good, bad, warn,
                    pad, pressed, badText, goodText, sun, sat);
        }

        public Colors(int bg, int card, int line, int controlLine, int fg, int muted, int accent, int accentText, int onAccent, int good,
                      int bad, int warn, int pad, int pressed, int badText, int goodText, int sun, int sat) {
            this.sun = sun;
            this.sat = sat;
            this.goodText = goodText;
            this.badText = badText;
            this.bg = bg;
            this.card = card;
            this.line = line;
            this.controlLine = controlLine;
            this.fg = fg;
            this.muted = muted;
            this.accent = accent;
            this.accentText = accentText;
            this.onAccent = onAccent;
            this.good = good;
            this.bad = bad;
            this.warn = warn;
            this.pad = pad;
            this.pressed = pressed;
        }
    }

    public static final class Type {
        public final int head, name, sum, small, button, key, result, status;
        /** 和文の書体をアプリに入れた物（BIZ UDPGothic）で描く。 */
        public final boolean udFont;
        /** 本体の釦の字を太く。 */
        public final boolean boldButtons;
        /** 行間を足す（字の大きさに対する倍・1＝足さない）。 */
        public final float leading;

        public Type(int head, int name, int sum, int small, int button, int key, int result, int status, boolean udFont, boolean boldButtons,
                    float leading) {
            this.head = head;
            this.name = name;
            this.sum = sum;
            this.small = small;
            this.button = button;
            this.key = key;
            this.result = result;
            this.status = status;
            this.udFont = udFont;
            this.boldButtons = boldButtons;
            this.leading = leading;
        }
    }

    public static final class Theme {
        public final String id, name, note;
        public final Colors light, dark;
        public final Type type;

        public Theme(String id, String name, String note, Colors light, Colors dark, Type type) {
            this.id = id;
            this.name = name;
            this.note = note;
            this.light = light;
            this.dark = dark;
            this.type = type;
        }
    }

    /** A＝1.30 までの形（比べる用・書体は端末の物）。 */
    public static final Theme NOW = new Theme("now", "標準（端末書体）", "端末の書体・落ち着いた配色",
            new Colors(0xFFF3EFE7, 0xFFFBF8F2, 0xFFDDD6C8, 0xFF787166, 0xFF26262A, 0xFF6B665B, 0xFFC8553D, 0xFFC8553D, 0xFFFFFFFF, 0xFF2E7D32, 0xFFC62828,
                    0xFFB45309, 0xFFEAE4D8, 0xFFE6DCCB, 0xFFC62828, 0xFF2E7D32, 0xFFD0402F, 0xFF2F6DB5),
            new Colors(0xFF111214, 0xFF1D1F24, 0xFF34373E, 0xFF7F8490, 0xFFF2F0EC, 0xFF9E9C97, 0xFFE07A5F, 0xFFE07A5F, 0xFFFFFFFF, 0xFF3E9A4C, 0xFFF0665A,
                    0xFFC2690E, 0xFF181A1F, 0xFF2A2D34, 0xFFF0665A, 0xFF3E9A4C, 0xFFF08F80, 0xFF86B5EC),
            new Type(19, 17, 14, 14, 22, 19, 20, 20, false, false, 1f));

    /**
     * B＝UD すっきり（おすすめ）: 書体を BIZ UDPGothic（UD＝読み間違えにくい形・端末で違わない）に。色は朱のまま濃さを整え、
     * 字と地はどれも 4.5 以上・操作部品の輪郭（controlLine）は 3.0 以上・白い字の帯も 4.5 以上。失敗の赤は朱と離した臙脂。
     */
    public static final Theme UD = new Theme("ud", "UD すっきり", "BIZ UDPGothic・見やすく落ち着いた配色（おすすめ）",
            new Colors(0xFFF3EFE7, 0xFFFBF8F2, 0xFFD8D0C0, 0xFF787064, 0xFF222226, 0xFF5C574D, 0xFFB4472F, 0xFFA8402A, 0xFFFFFFFF, 0xFF2D7A35, 0xFF9E1F2A,
                    0xFF9A5508, 0xFFEAE4D8, 0xFFE6DCCB, 0xFF9E1F2A, 0xFF1B6026, 0xFFC0392B, 0xFF2F6DB5),
            new Colors(0xFF121315, 0xFF1E2025, 0xFF3A3D45, 0xFF828794, 0xFFF3F1ED, 0xFFA09D97, 0xFFB8503A, 0xFFEE8A6F, 0xFFFFFFFF, 0xFF2F7D3A, 0xFFA8323F,
                    0xFFD08A2A, 0xFF17191D, 0xFF2B2E35, 0xFFF07A72, 0xFF6BCB77, 0xFFF08F80, 0xFF86B5EC),
            new Type(20, 17, 15, 14, 22, 19, 22, 20, true, false, 1.15f));

    /**
     * C＝UD くっきり: 字を一段大きく・本体の釦の字を太く・強めの色を藍に（状態の緑と赤がいちばん見分けやすい）。
     */
    public static final Theme UD_BOLD = new Theme("udbold", "UD くっきり", "BIZ UDPGothic・文字を大きく太く・アクセントは藍",
            new Colors(0xFFF3EFE7, 0xFFFFFDF8, 0xFFCFC6B4, 0xFF6E6659, 0xFF1A1A1E, 0xFF4F4A40, 0xFF2F5D8C, 0xFF2A5580, 0xFFFFFFFF, 0xFF2B7A33, 0xFFB3261E,
                    0xFF945006, 0xFFE8E1D3, 0xFFE2D7C3, 0xFFB3261E, 0xFF1B6026, 0xFFC0392B, 0xFF2F6DB5),
            new Colors(0xFF0F1012, 0xFF1C1E23, 0xFF40444C, 0xFF888E9B, 0xFFF6F4F0, 0xFFACA9A3, 0xFF3A6EA5, 0xFF8DB6E8, 0xFFFFFFFF, 0xFF2E7D38, 0xFFB3332B,
                    0xFFD99A3A, 0xFF16181C, 0xFF2A2E36, 0xFFF4877E, 0xFF6BCB77, 0xFFF08F80, 0xFF86B5EC),
            new Type(21, 18, 16, 15, 23, 20, 24, 21, true, true, 1.2f));

    public static final Theme[] THEMES = {NOW, UD, UD_BOLD};

    /**
     * 状態の帯（成功 good・失敗 bad の塗り）の上の字＝どの組も白（画面の決まり「色の帯の上の字は白が基本」・試験は白と good／bad で 4.5 以上）。
     */
    public static final int ON_STATUS = 0xFFFFFFFF;

    /**
     * 寸法（dp・2026-12-18 つむぎの画面刷新・段 A）。押す物は 画面の決まり の 44 以上。角丸はここに入れない（見た目の組ごとの角丸を使う）。
     * Web の kit.css（.kit-band）も同じ数字。
     */
    public static final class Dims {
        private Dims() {
        }

        /** 状態の帯の高さ（最小・字が大きめの設定では中身に合わせて伸びる）。 */
        public static final int band = 44;
        /** 状態のピルの高さ。 */
        public static final int pill = 28;
        /** 状態の点の直径。 */
        public static final int dot = 8;
        /** 一覧の行の最小の高さ。 */
        public static final int listRowMin = 64;
        /** 丸バッジの直径。 */
        public static final int badge = 36;
        /** 設定の行の最小の高さ。 */
        public static final int setRowMin = 56;
        /** 主ボタンの高さ。 */
        public static final int primary = 56;
        /** 主ボタン（着信の「出る」など目立たせる物）の高さ。 */
        public static final int primaryTall = 64;
        /** 副ボタンの高さ。 */
        public static final int secondary = 48;
        /** 控えめなボタンの高さ。 */
        public static final int quiet = 44;
        /** 通知（下に重ねるバナー）の高さ。 */
        public static final int toastH = 44;
        /** 大きな間（上の段と下の段の間など）。 */
        public static final int gapBig = 16;
    }

    /**
     * 2026-11-28（つむぎの公開版の既定の見た目・使う人の決め「公開版は Material」）: Google の Material の色（地は薄い青みの白・強めは Google の青）。
     */
    public static final Theme MATERIAL = new Theme("material", "Material", "Google Material カラー（書体は UD すっきり）",
            new Colors(0xFFF8FAFD, 0xFFFFFFFF, 0xFFDADCE0, 0xFF747775, 0xFF1F1F1F, 0xFF5F6368, 0xFF0B57D0, 0xFF0B57D0, 0xFFFFFFFF, 0xFF146C2E, 0xFFB3261E,
                    0xFF8C4A00, 0xFFEEF2F8, 0xFFDDE3EA, 0xFFB3261E, 0xFF146C2E, 0xFFC0392B, 0xFF2F6DB5),
            new Colors(0xFF131314, 0xFF1E1F20, 0xFF444746, 0xFF8E918F, 0xFFE3E3E3, 0xFFA8ACA9, 0xFFA8C7FA, 0xFFA8C7FA, 0xFF062E6F, 0xFF2F7D3A, 0xFFA8323F,
                    0xFFD08A2A, 0xFF17191D, 0xFF2B2E35, 0xFFF2B8B5, 0xFF6DD58C, 0xFFF08F80, 0xFF86B5EC),
            UD.type);
    /** おすすめ（既定）。 */
    public static final int DEFAULT = 1;

    public static Theme theme(int i) {
        return i >= 0 && i < THEMES.length ? THEMES[i] : THEMES[DEFAULT];
    }

    // ---- コントラスト（WCAG 2.x）

    private static double lin(int c8) {
        double c = c8 / 255.0;
        return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    }

    /** 相対輝度（0〜1）。 */
    public static double luminance(int argb) {
        return 0.2126 * lin((argb >> 16) & 0xFF) + 0.7152 * lin((argb >> 8) & 0xFF) + 0.0722 * lin(argb & 0xFF);
    }

    /** 2つの色のコントラスト比（1〜21）。 */
    public static double contrast(int a, int b) {
        double la = luminance(a), lb = luminance(b);
        return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
    }

    // ---- Web 用（CSS の変数へ写す・広げる時に使う）

    private static String hex(int c) {
        return String.format("#%06x", c & 0xFFFFFF);
    }

    /** ":root{…}" と暗い画面の上書き（画面の決まりの守り＝prefers-color-scheme と data-theme）。 */
    public static String css(Theme t) {
        String[] names = {"bg", "card", "line", "control-line", "fg", "muted", "accent", "accent-text", "on-accent", "good", "bad", "warn",
                "pad", "pressed", "bad-text", "sun", "sat"};
        int[] l = vals(t.light), d = vals(t.dark);
        StringBuilder b = new StringBuilder(":root{");
        for (int i = 0; i < names.length; i++) b.append("--").append(names[i]).append(':').append(hex(l[i])).append(';');
        b.append("--t-head:").append(t.type.head).append("px;--t-name:").append(t.type.name).append("px;--t-sum:").append(t.type.sum)
                .append("px;--t-small:").append(t.type.small).append("px;--t-button:").append(t.type.button).append("px;--t-result:")
                .append(t.type.result).append("px;--leading:").append(t.type.leading).append(";}");
        String dark = darkVars(names, d);
        b.append("@media (prefers-color-scheme: dark){:root:not([data-theme=\"light\"]){").append(dark).append("}}");
        b.append(":root[data-theme=\"dark\"]{").append(dark).append('}');
        return b.toString();
    }

    private static String darkVars(String[] names, int[] d) {
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < names.length; i++) b.append("--").append(names[i]).append(':').append(hex(d[i])).append(';');
        return b.toString();
    }

    static int[] vals(Colors c) {
        return new int[]{c.bg, c.card, c.line, c.controlLine, c.fg, c.muted, c.accent, c.accentText, c.onAccent, c.good, c.bad, c.warn,
                c.pad, c.pressed, c.badText, c.sun, c.sat};
    }
}
