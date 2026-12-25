package io.github.kobaaiapps.update;

import java.security.MessageDigest;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * アプリの新しい版（共通の部品）。
 * 配り口（配り口のサーバー・HOSTS の住所）の /app/<パッケージ名>/latest の答えの読みと、新しいかどうか・取ってきた apk の確かめ（大きさ・sha256・署名の組）。
 * Android に頼らない部分だけ（試験は各アプリの test.sh の UpdateTest）。
 */
public final class Update {
    private Update() {}

    // ---- 画面の文の言葉。English になるのは公開アプリの道（Releases）の時だけ（Android の側が english を呼ぶ・呼ばなければ日本語）

    private static volatile boolean english;

    /** English で出すか: 公開アプリの道で、アプリの言葉の選び（"ja"・"en"）か、選びが無ければ端末の言語が日本語でない時。 */
    public static boolean englishFor(boolean publicRoad, String choice, String device) {
        if (!publicRoad || "ja".equals(choice)) return false;
        return "en".equals(choice) || !"ja".equalsIgnoreCase(device);
    }

    public static void english(boolean on) { english = on; }

    public static String say(String ja, String en) { return english ? en : ja; }

    /** 画面の登録の置き場（外す時は自分の物だけ＝重なった画面が閉じても下の画面の登録を消さない）。画面の糸で使う。 */
    public static final class Slot<T> {
        private volatile T v;

        public void set(T s) { v = s; }

        public T get() { return v; }

        public void clear(T own) {
            if (v == own) v = null;
        }
    }

    /**
     * 読む先の順（1.26.1: 外で新しい版を取れなかった）。先に許可した網の配り口のサーバー、
     * 届かない（つながらない・時間切れ）時だけ配り口のサーバーの Tailscale の住所（外の Tailscale の電話から届く）。
     * Tailscale の無いスマホは、外ではどちらにも届かない。
     */
    public static final String[] HOSTS = {};   // 公開用の写し: 配り口の道なし

    private static volatile String[] hosts = HOSTS;

    /**
     * 2026-12-17（段1a・Tact を公開前提に）: 実際に読む先。既定は上の HOSTS（この部品を使うほかのアプリは今のまま）。
     * アプリは起動の最初に {@link #useHosts} で、組む時の既定（core/Defaults.UPDATE_HOSTS）に替える＝私たちの組み方は HOSTS と同じ並び・公開の組み方は空（読む先なし）。
     */
    public static String[] hosts() {
        return hosts;
    }

    /** 読む先を替える（null は無視・空は「読む先なし」＝firstReached が IOException）。 */
    public static void useHosts(String[] h) {
        if (h != null) hosts = h.clone();
    }

    /** 1つの住所で試す事（試験は偽物）。届かない時は IOException・届いて断られた（形が違う等）時は Answered。 */
    public interface At<T> {
        T at(String host) throws java.io.IOException;
    }

    /** 届いて答えがあった上での失敗（Updater.Fail の元）＝次の住所は試さない。 */
    public static class Answered extends java.io.IOException {
        public Answered(String why) {
            super(why);
        }
    }

    /** 届いた住所と答え。 */
    public static final class Got<T> {
        public final String host;
        public final T value;

        Got(String host, T value) {
            this.host = host;
            this.value = value;
        }
    }

    /**
     * hosts を順に試し、最初に答えた住所と答え。届かなかった（Answered でない IOException＝つながらない・時間切れ）時だけ次の住所を試す＝
     * 届いて断られた・形が違う等（Answered）はそのまま投げる。全部届かなければ最後の例外。
     */
    public static <T> Got<T> firstReached(String[] hosts, At<T> at) throws java.io.IOException {
        java.io.IOException last = null;
        for (String h : hosts) {
            try {
                return new Got<>(h, at.at(h));
            } catch (Answered ex) {
                throw ex;
            } catch (java.io.IOException ex) {
                last = ex;
            }
        }
        throw last != null ? last : new java.io.IOException("no host");
    }

    /**
     * 1.28（査読 R6 重要1）: apk の取り込みの途中の失敗の画面の言葉。届いて答えがあった上での失敗（Answered＝Updater.Fail）は null（そのまま）・
     * それ以外（切れた・時間切れ・書けない）は「途中で切れた」（前は「Wi-Fi につないでから」と出ていた）。
     * latest を答えた住所から取っている＝届かなかったのではない。
     */
    public static String cutWhy(java.io.IOException ex) {
        String n = ex.getClass().getSimpleName();
        return ex instanceof Answered ? null : say("ダウンロードが途中で切れました（" + n + "）", "The download was interrupted (" + n + ")");
    }

    /** 1.28（査読 R6 重要1）: 取り込みに要る空きが足りない時の画面の言葉（足りていれば null）。 */
    public static String spaceWhy(long usable, long size) {
        long mb = (size + 1048575) / 1048576;
        return usable >= size ? null : say("空きが足りません（" + mb + " MB 要ります）", "Not enough storage (" + mb + " MB needed)");
    }

    /** 読む先（パッケージ名は英数とドットだけ＝そのまま道に入れる）。 */
    public static String url(String host, String pkg, String what) {
        return host + "/app/" + pkg + "/" + what;
    }

    public static final long MAX_SIZE = 64L * 1024 * 1024;
    /** 版の名前（1.6.2 のような2つ組も通す・配り口のサーバーの決まりと同じ）。 */
    private static final Pattern NAME = Pattern.compile("\\d{1,3}\\.\\d{1,3}(\\.\\d{1,3})?");
    private static final Pattern SHA = Pattern.compile("[0-9a-f]{64}");

    public static final class Info {
        /**
         * 2026-12-18: GitHub の道（Release）の版の番号＝apk を取るまで分からない。名前で今より新しいと確かめた物だけ返す（古ければ null）＝
         * {@link #newer} は今のまま真。取った apk は「版の名前がタグと同じ・版の番号が今より上」で確かめる（{@link #verifyWhy}）。
         */
        public static final int BY_NAME = Integer.MAX_VALUE;

        public final int code;
        public final String name, sha256;
        public final long size;
        /** 2026-12-18: 取る先（GitHub の道だけ・配り口の道は null＝HOSTS の /apk）。 */
        public final String url;

        public Info(int code, String name, String sha256, long size) {
            this(code, name, sha256, size, null);
        }

        public Info(int code, String name, String sha256, long size, String url) {
            this.code = code;
            this.name = name;
            this.sha256 = sha256;
            this.size = size;
            this.url = url;
        }
    }

    /**
     * 2026-12-18: 取ってきた apk が このアプリの・その版の・いつもの鍵で署名された物か（合えば null・合わなければ画面の言葉）。
     * Updater.verify が PackageManager で読んだ値を渡す（Android に頼らない所を試験で縛るため・訳と順は前の Updater.verify と同じ）。
     * 配り口の道: 版の番号が答えと同じで今より上。GitHub の道（i.url あり）: 版の名前がタグと同じで、版の番号が今より上。
     */
    public static String verifyWhy(String myPkg, String gotPkg, long gotCode, String gotName, Info i, long current, byte[][] mine, byte[][] theirs) {
        if (myPkg == null || !myPkg.equals(gotPkg)) return say("別のアプリのファイルです", "The file is for a different app");
        if (i.url == null ? gotCode != i.code || gotCode <= current : gotName == null || !gotName.equals(i.name) || gotCode <= current)
            return say("バージョンが合いません", "The version doesn't match");
        if (!sameSigners(mine, theirs)) return say("署名がいつもと違うため、更新しません", "Not updated: the signature differs from this app's");
        return null;
    }

    /** 答えを読む（形が違えば IllegalArgumentException）。 */
    public static Info parse(String body) {
        Map<String, Object> m = flat(body);
        Object c = m.get("version_code"), n = m.get("version_name"), s = m.get("sha256"), z = m.get("size");
        if (!(c instanceof Double) || !(n instanceof String) || !(s instanceof String) || !(z instanceof Double))
            throw new IllegalArgumentException("鍵が足りない");
        double cd = (Double) c, zd = (Double) z;
        // 1.28（査読 R6 軽微8）: 上限は配り口のサーバー（0 < code < 2**31）と同じ＝2147483647 は通す（前は >= で断っていた）
        if (cd != Math.rint(cd) || cd < 1 || cd > Integer.MAX_VALUE) throw new IllegalArgumentException("versionCode");
        if (zd != Math.rint(zd) || zd < 1 || zd > MAX_SIZE) throw new IllegalArgumentException("大きさ");
        if (!NAME.matcher((String) n).matches()) throw new IllegalArgumentException("版の名前");
        if (!SHA.matcher((String) s).matches()) throw new IllegalArgumentException("sha256");
        return new Info((int) cd, (String) n, (String) s, (long) zd);
    }

    /** 答えを読み、そのアプリの物か確かめる（配り口のサーバーは答えに "package" を付けて名乗る。無い・違う＝別の物の答え＝IllegalArgumentException）。 */
    public static Info parseFor(String body, String pkg) {
        Info i = parse(body);
        if (pkg == null || !pkg.equals(flat(body).get("package"))) throw new IllegalArgumentException("別のアプリの答え");
        return i;
    }

    /** 今の版より新しいか。 */
    public static boolean newer(Info i, int current) { return i != null && i.code > current; }

    /** 取ってきた中身（大きさと SHA-256 の digest）が答えと合うか。 */
    public static boolean matches(Info i, long size, byte[] digest) { return size == i.size && i.sha256.equals(hex(digest)); }

    /** 取ってきた apk の署名（証明書の並び）が今のアプリと同じか＝どちらも空でなく、同じ証明書の組（順は問わない）。 */
    public static boolean sameSigners(byte[][] mine, byte[][] theirs) {
        if (mine == null || theirs == null || mine.length == 0 || mine.length != theirs.length) return false;
        Set<String> a = new HashSet<String>(), b = new HashSet<String>();
        for (byte[] x : mine) {
            if (x == null || x.length == 0) return false;
            a.add(hex(x));
        }
        for (byte[] x : theirs) {
            if (x == null || x.length == 0) return false;
            b.add(hex(x));
        }
        return a.equals(b);
    }

    public static String hex(byte[] d) {
        StringBuilder b = new StringBuilder();
        for (byte x : d) b.append(String.format("%02x", x & 0xff));
        return b.toString();
    }

    public static MessageDigest digest() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (java.security.NoSuchAlgorithmException ex) {
            throw new IllegalStateException(ex);
        }
    }

    /** 平らな JSON の物（値は文字・数・true/false/null だけ）を読む。入れ子・形の違いは IllegalArgumentException。
     *  各アプリの Json に頼らない（共通の部品を1ファイルずつで組み込めるように）。 */
    static Map<String, Object> flat(String s) {
        if (s == null) throw new IllegalArgumentException("空");
        int[] p = {skip(s, 0)};
        Map<String, Object> m = new HashMap<String, Object>();
        expect(s, p, '{');
        p[0] = skip(s, p[0]);
        if (p[0] < s.length() && s.charAt(p[0]) == '}') {
            p[0]++;
        } else {
            while (true) {
                p[0] = skip(s, p[0]);
                String k = str(s, p);
                p[0] = skip(s, p[0]);
                expect(s, p, ':');
                p[0] = skip(s, p[0]);
                m.put(k, value(s, p));
                p[0] = skip(s, p[0]);
                if (p[0] >= s.length()) throw new IllegalArgumentException("途中で終わる");
                char c = s.charAt(p[0]++);
                if (c == '}') break;
                if (c != ',') throw new IllegalArgumentException("区切り");
            }
        }
        if (skip(s, p[0]) != s.length()) throw new IllegalArgumentException("後ろに余り");
        return m;
    }

    private static int skip(String s, int i) {
        while (i < s.length() && " \t\r\n".indexOf(s.charAt(i)) >= 0) i++;
        return i;
    }

    private static void expect(String s, int[] p, char c) {
        if (p[0] >= s.length() || s.charAt(p[0]) != c) throw new IllegalArgumentException("「" + c + "」が無い");
        p[0]++;
    }

    static Object value(String s, int[] p) {   // 2026-12-18: Release の入れ子の読みも使う
        if (p[0] >= s.length()) throw new IllegalArgumentException("値が無い");
        char c = s.charAt(p[0]);
        if (c == '"') return str(s, p);
        for (String w : new String[]{"true", "false", "null"}) {
            if (s.startsWith(w, p[0])) {
                p[0] += w.length();
                return "null".equals(w) ? null : Boolean.valueOf(w);
            }
        }
        int st = p[0];
        while (p[0] < s.length() && "+-0123456789.eE".indexOf(s.charAt(p[0])) >= 0) p[0]++;
        if (st == p[0]) throw new IllegalArgumentException("値の形");
        try {
            return Double.valueOf(s.substring(st, p[0]));
        } catch (NumberFormatException ex) {
            throw new IllegalArgumentException("数の形");
        }
    }

    static String str(String s, int[] p) {
        expect(s, p, '"');
        StringBuilder b = new StringBuilder();
        while (true) {
            if (p[0] >= s.length()) throw new IllegalArgumentException("文字が閉じていない");
            char c = s.charAt(p[0]++);
            if (c == '"') return b.toString();
            if (c != '\\') {
                b.append(c);
                continue;
            }
            if (p[0] >= s.length()) throw new IllegalArgumentException("文字が閉じていない");
            char e = s.charAt(p[0]++);
            switch (e) {
                case '"': case '\\': case '/': b.append(e); break;
                case 'b': b.append('\b'); break;
                case 'f': b.append('\f'); break;
                case 'n': b.append('\n'); break;
                case 'r': b.append('\r'); break;
                case 't': b.append('\t'); break;
                case 'u':
                    if (p[0] + 4 > s.length()) throw new IllegalArgumentException("\\u の形");
                    try {
                        b.append((char) Integer.parseInt(s.substring(p[0], p[0] + 4), 16));
                    } catch (NumberFormatException ex) {
                        throw new IllegalArgumentException("\\u の形");
                    }
                    p[0] += 4;
                    break;
                default: throw new IllegalArgumentException("\\ の形");
            }
        }
    }
}
