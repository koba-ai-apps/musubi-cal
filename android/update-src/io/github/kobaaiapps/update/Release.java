package io.github.kobaaiapps.update;

import java.net.MalformedURLException;
import java.net.URL;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 2026-12-18: 公開アプリの更新の道＝GitHub の Releases（共通の部品・Android に頼らない所だけ＝試験は test/ReleaseTest）。
 *
 * 公開アプリの決まり（リポジトリの AGENTS.md の「公開するアプリ」の節）:1アプリ1リポジトリ・版ごとにタグ {@code v<版>} の Release・
 * apk の名前は {@code <アプリの英字名>-<版>.apk}・その sha256 を Release の本文に載せる。
 *
 * <h3>Release の本文の sha256 の書式（1つだけ）</h3>
 * {@code sha256sum} の出力の行をそのまま1行で置く＝{@code <小文字の16進64字><空白2つ><apk の名前>}（{@code sha256sum -b} の {@code " *"} も読む）。
 * 例（Markdown の ``` で囲ってよい＝囲いの行は読み飛ばす）:
 * <pre>
 * ```
 * 3f0c…(64字)…9a  tsumugi-1.2.0.apk
 * ```
 * </pre>
 * 作り方の例: {@code (cd build && sha256sum tsumugi-1.2.0.apk) > sha.txt} を本文に貼る（{@code gh release create v1.2.0 build/tsumugi-1.2.0.apk --notes-file sha.txt}）。
 * 行の前後の空白・行末の \r は落とす。同じ名前の行が2つあって値が違えば断る。大文字の16進は断る（書式は1つ）。
 *
 * <h3>確かめ（1つでも合わなければ入れない）</h3>
 * ここ: タグ {@code v<版>}（版は Update と同じ 2〜3 つ組）・apk の名前がちょうど {@code <アプリ>-<版>.apk}・大きさ（1〜64MB）・
 * 取る先がちょうど {@code https://github.com/<owner>/<repo>/releases/download/<タグ>/<名前>}・本文に sha256 の行。
 * Updater: https だけでリダイレクトに付いていく（{@link #next}）・大きさと sha256・パッケージ名・版の名前がタグと同じ・版の番号が今より上・署名が今のアプリと同じ。
 */
public final class Release {
    private Release() {}

    /** 聞く先（未認証＝1時間60回まで・1日1回と開いた時（1時間に1回まで）なら足りる）。 */
    public static final String API = "https://api.github.com/repos/";

    private static final Pattern REPO = Pattern.compile("[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})/[A-Za-z0-9._-]{1,100}");
    private static final Pattern APP = Pattern.compile("[a-z0-9][a-z0-9-]{0,62}");
    private static final Pattern NAME = Pattern.compile("\\d{1,3}\\.\\d{1,3}(\\.\\d{1,3})?");   // Update と同じ版の名前
    private static final Pattern SHA_LINE = Pattern.compile("([0-9a-f]{64}) [ *](\\S+)");

    private static volatile String repo = "", app = "";

    /**
     * 公開の組みで GitHub の道を使う（アプリの起動の最初・組む時の既定から）。repo＝{@code owner/repo}・app＝apk の名前の頭（英小文字と数字と -）。
     * どちらかが null・空＝切（私たちの組み＝今までどおり Update.hosts() の道）。形が違えば IllegalArgumentException（組み違いを黙って通さない）。
     */
    public static void use(String r, String a) {
        if (r == null || a == null || r.isEmpty() || a.isEmpty()) {
            repo = "";
            app = "";
            return;
        }
        if (!REPO.matcher(r).matches()) throw new IllegalArgumentException("repo の形（owner/repo）: " + r);
        if (!APP.matcher(a).matches()) throw new IllegalArgumentException("アプリの英字名の形: " + a);
        app = a;
        repo = r;
    }

    /** GitHub の道を使うか。 */
    public static boolean on() { return !repo.isEmpty(); }

    public static String repo() { return repo; }

    public static String app() { return app; }

    /** 聞く先の住所。 */
    public static String latestUrl(String r) { return API + r + "/releases/latest"; }

    /** apk の名前。 */
    public static String apkName(String a, String ver) { return a + "-" + ver + ".apk"; }

    /** タグ {@code v<版>} の版（形が違えば null）。 */
    public static String version(String tag) {
        if (tag == null || tag.length() < 2 || tag.charAt(0) != 'v') return null;
        String v = tag.substring(1);
        return NAME.matcher(v).matches() ? v : null;
    }

    /** 版の名前を比べる（数ずつ・足りない所は 0＝1.2 と 1.2.0 は同じ）。どちらかの形が違えば IllegalArgumentException。 */
    public static int compare(String a, String b) {
        int[] x = parts(a), y = parts(b);
        for (int k = 0; k < 3; k++) if (x[k] != y[k]) return x[k] < y[k] ? -1 : 1;
        return 0;
    }

    /** tag の版が今の版の名前より新しいか（今の名前の形が違う＝比べられない＝新しいと見ない）。 */
    public static boolean newer(String ver, String current) {
        if (ver == null || current == null || !NAME.matcher(ver).matches() || !NAME.matcher(current.trim()).matches()) return false;
        return compare(ver, current.trim()) > 0;
    }

    private static int[] parts(String v) {
        if (v == null || !NAME.matcher(v).matches()) throw new IllegalArgumentException("版の名前: " + v);
        String[] s = v.split("\\.");
        int[] out = new int[3];
        for (int k = 0; k < s.length; k++) out[k] = Integer.parseInt(s[k]);
        return out;
    }

    /** 本文から、その名前の apk の sha256（無い・食い違う＝null）。 */
    public static String sha256For(String body, String name) {
        if (body == null || name == null) return null;
        String found = null;
        for (String line : body.split("\n", -1)) {
            Matcher m = SHA_LINE.matcher(line.replace("\r", "").trim());
            if (!m.matches() || !name.equals(m.group(2))) continue;
            if (found != null && !found.equals(m.group(1))) return null;   // 同じ名前で値が2つ＝どちらか分からない
            found = m.group(1);
        }
        return found;
    }

    /** 取る先として許す住所（ちょうどこの形だけ）。 */
    public static String downloadUrl(String r, String tag, String name) {
        return "https://github.com/" + r + "/releases/download/" + tag + "/" + name;
    }

    /** releases/latest の答えから取る物（形が違う・確かめが合わない＝IllegalArgumentException・訳は文で）。 */
    public static Update.Info pick(String json, String r, String a) {
        Object o = parse(json);
        if (!(o instanceof Map)) throw new IllegalArgumentException("形");
        Map<?, ?> m = (Map<?, ?>) o;
        Object tag = m.get("tag_name");
        String ver = tag instanceof String ? version((String) tag) : null;
        if (ver == null) throw new IllegalArgumentException("タグの形（v<版>）");
        if (Boolean.TRUE.equals(m.get("draft")) || Boolean.TRUE.equals(m.get("prerelease"))) throw new IllegalArgumentException("下書き・試しの版");
        String name = apkName(a, ver);
        Object as = m.get("assets");
        if (!(as instanceof List)) throw new IllegalArgumentException("assets が無い");
        Map<?, ?> hit = null;
        for (Object x : (List<?>) as) {
            if (!(x instanceof Map) || !name.equals(((Map<?, ?>) x).get("name"))) continue;
            if (hit != null) throw new IllegalArgumentException("同じ名前の apk が2つ");
            hit = (Map<?, ?>) x;
        }
        if (hit == null) throw new IllegalArgumentException("apk が無い（" + name + "）");
        Object st = hit.get("state");
        if (st != null && !"uploaded".equals(st)) throw new IllegalArgumentException("apk が置き終わっていない");
        Object z = hit.get("size");
        if (!(z instanceof Double)) throw new IllegalArgumentException("大きさ");
        double zd = (Double) z;
        if (zd != Math.rint(zd) || zd < 1 || zd > Update.MAX_SIZE) throw new IllegalArgumentException("大きさ");
        String url = downloadUrl(r, (String) tag, name);
        if (!url.equals(hit.get("browser_download_url"))) throw new IllegalArgumentException("取る先が違う");
        Object body = m.get("body");
        String sha = sha256For(body instanceof String ? (String) body : null, name);
        if (sha == null) throw new IllegalArgumentException("本文に sha256 の行が無い");
        return new Update.Info(Update.Info.BY_NAME, ver, sha, (long) zd, url);
    }

    /**
     * リダイレクトの行き先（相対も解く）。https でなければ IllegalArgumentException＝付いていかない
     * （github.com → objects.githubusercontent.com・release-assets.githubusercontent.com 等。相手は決め打ちせず https だけを縛る＝中身は sha256 と署名で確かめる）。
     */
    public static String next(String base, String location) {
        if (location == null || location.isEmpty()) throw new IllegalArgumentException("行き先が無い");
        URL u;
        try {
            u = new URL(new URL(base), location);
        } catch (MalformedURLException ex) {
            throw new IllegalArgumentException("行き先の形");
        }
        if (!"https".equals(u.getProtocol().toLowerCase(Locale.ROOT)) || u.getHost().isEmpty()) throw new IllegalArgumentException("https でない行き先");
        return u.toString();
    }

    /** 付いていくリダイレクトの数の上限。 */
    public static final int MAX_HOPS = 5;

    // ---- 小さな JSON の読み（入れ子も読む・Update.flat は平らな物だけ＝別に持つ）。物は Map・並びは List・数は Double。

    static Object parse(String s) {
        if (s == null) throw new IllegalArgumentException("空");
        int[] p = {0};
        Object v = value(s, p, 0);
        if (skip(s, p[0]) != s.length()) throw new IllegalArgumentException("後ろに余り");
        return v;
    }

    private static int skip(String s, int i) {
        while (i < s.length() && " \t\r\n".indexOf(s.charAt(i)) >= 0) i++;
        return i;
    }

    private static Object value(String s, int[] p, int depth) {
        if (depth > 32) throw new IllegalArgumentException("入れ子が深すぎる");
        p[0] = skip(s, p[0]);
        if (p[0] >= s.length()) throw new IllegalArgumentException("値が無い");
        char c = s.charAt(p[0]);
        if (c == '{') {
            p[0]++;
            Map<String, Object> m = new HashMap<String, Object>();
            p[0] = skip(s, p[0]);
            if (p[0] < s.length() && s.charAt(p[0]) == '}') {
                p[0]++;
                return m;
            }
            while (true) {
                p[0] = skip(s, p[0]);
                if (p[0] >= s.length() || s.charAt(p[0]) != '"') throw new IllegalArgumentException("鍵の形");
                String k = Update.str(s, p);
                p[0] = skip(s, p[0]);
                if (p[0] >= s.length() || s.charAt(p[0]) != ':') throw new IllegalArgumentException("「:」が無い");
                p[0]++;
                m.put(k, value(s, p, depth + 1));
                p[0] = skip(s, p[0]);
                if (p[0] >= s.length()) throw new IllegalArgumentException("途中で終わる");
                char e = s.charAt(p[0]++);
                if (e == '}') return m;
                if (e != ',') throw new IllegalArgumentException("区切り");
            }
        }
        if (c == '[') {
            p[0]++;
            List<Object> l = new ArrayList<Object>();
            p[0] = skip(s, p[0]);
            if (p[0] < s.length() && s.charAt(p[0]) == ']') {
                p[0]++;
                return l;
            }
            while (true) {
                l.add(value(s, p, depth + 1));
                p[0] = skip(s, p[0]);
                if (p[0] >= s.length()) throw new IllegalArgumentException("途中で終わる");
                char e = s.charAt(p[0]++);
                if (e == ']') return l;
                if (e != ',') throw new IllegalArgumentException("区切り");
            }
        }
        return Update.value(s, p);
    }
}
