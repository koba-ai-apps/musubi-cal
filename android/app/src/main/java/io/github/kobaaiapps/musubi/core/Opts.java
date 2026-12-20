package io.github.kobaaiapps.musubi.core;

import java.util.Set;
import java.util.TreeSet;

/** ウィジェット1つの設定（長押し →「設定」の画面・WSet）。控えは1行の文字（Store が id ごとに置く）。 */
public final class Opts {
    /** 透け具合の上限（%）＝これ以上だと地が無くなって字が読めない。 */
    public static final int TRANS_MAX = 90;
    /** 字の大きさ（%・100＝ふつう）の幅とスライダーの刻み。 */
    public static final int FONT_MIN = 70, FONT_MAX = 140, FONT_STEP = 5;

    /** 地の透け具合（0＝不透明〜TRANS_MAX）。 */
    public int trans = 0;
    /** 字の大きさ（%）。本文（予定）の字。 */
    public int font = 100;
    /** 月の暦の升目の字（日付の数字・六曜・祝日名）と頭の字（年月・‹ ›・今月・時刻）の大きさ（%）。控えに g・k が無い時は font と同じ。 */
    public int cellFont = 100, headFont = 100;
    /** 月の暦: 月曜始まり・六曜を出す・祝日の名前を升目に出す。一覧: 祝日の名前（日の見出しの横）。 */
    public boolean monday = false, rokuyo = false, holiday = true;
    /** 自分だけの予定（🔒）を出すか（既定は出す）。 */
    public boolean showPrivate = true;
    /** 出さない人（家族の id）。新しく増えた人は出す側になるよう「外した人」を持つ。 */
    public final Set<String> hidden = new TreeSet<>();

    public float scale() { return font / 100f; }
    public float cellScale() { return cellFont / 100f; }
    public float headScale() { return headFont / 100f; }

    /** 地の不透明さ（0〜255）。 */
    public int bgAlpha() { return Math.round(255 * (100 - trans) / 100f); }

    static int clamp(int v, int lo, int hi) { return Math.max(lo, Math.min(hi, v)); }

    public String save() {
        return "t=" + trans + ";f=" + font + ";g=" + cellFont + ";k=" + headFont + ";m=" + (monday ? 1 : 0) + ";r=" + (rokuyo ? 1 : 0)
                + ";h=" + (holiday ? 1 : 0) + ";p=" + (showPrivate ? 1 : 0) + ";x=" + String.join(",", hidden);
    }

    /** 読めない所は既定のまま（古い版の控え・壊れた控えでも落ちない）。 */
    public static Opts load(String s) {
        Opts o = new Opts();
        if (s == null) return o;
        boolean gotCell = false, gotHead = false;
        for (String part : s.split(";")) {
            int eq = part.indexOf('=');
            if (eq < 1) continue;
            String k = part.substring(0, eq), v = part.substring(eq + 1);
            try {
                switch (k) {
                    case "t": o.trans = clamp(Integer.parseInt(v), 0, TRANS_MAX); break;
                    case "f": o.font = clamp(Integer.parseInt(v), FONT_MIN, FONT_MAX); break;
                    case "g": o.cellFont = clamp(Integer.parseInt(v), FONT_MIN, FONT_MAX); gotCell = true; break;
                    case "k": o.headFont = clamp(Integer.parseInt(v), FONT_MIN, FONT_MAX); gotHead = true; break;
                    case "m": o.monday = "1".equals(v); break;
                    case "r": o.rokuyo = "1".equals(v); break;
                    case "h": o.holiday = "1".equals(v); break;
                    case "p": o.showPrivate = !"0".equals(v); break;
                    case "x": for (String id : v.split(",")) if (!id.isEmpty()) o.hidden.add(id); break;
                    default: break;
                }
            } catch (NumberFormatException ignored) {
                // 既定のまま
            }
        }
        if (!gotCell) o.cellFont = o.font;      // g・k が無い控え: 升目・頭も字の大きさに付いていた＝同じ値で今の見た目のまま
        if (!gotHead) o.headFont = o.font;
        return o;
    }
}
