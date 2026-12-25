package io.github.kobaaiapps.musubi.core;

import java.time.LocalDate;
import java.time.YearMonth;
import java.util.ArrayList;
import java.util.List;
import java.util.function.ToDoubleFunction;

/** 月の暦の升目の決め方（Android に頼らない＝test/CoreTest で確かめる）。描くのは MonthDraw（Canvas）。
 *  升目には予定を文字で出す（点ではなく題を）:
 *    誕生日・終日（何日も続く物・何日も続く時刻つきも）＝濃い帯に白い字（明るい帯は濃い字）
 *    時刻のある予定＝帯にせず、左に予定の色の短い縦線＋濃い字（時刻は出さない）
 *  入りきらない時は最後の行を「+n」。大きさは置いた幅・高さで決める（大きいほど字も大きく行も多く）。
 *  1.3: 字の大きさはウィジェットの設定で倍率を掛けられる・題は升目の幅で「…」に詰める・‹ › で月を送る。 */
public final class Month {
    private Month() {}

    /** 字の大きさの下限・上限（sp）。 */
    public static final float FONT_MIN = 7.5f, FONT_MAX = 16f;
    /** 「ふつう」（倍率 1）の字の大きさの幅（sp・升目の幅と高さで決める）。小さめの機種でも見切れないように下げてある。 */
    public static final float BASE_MIN = 8.5f, BASE_MAX = 13f;
    /** 題を出せる升目の幅の下限（dp）＝下限の字で2字＋縦線。 */
    public static final float TEXT_MIN_W = 28f;

    public enum Kind { BAND, LINE, MORE }

    /** 升目の1行。textColor は帯の上の字の色（Colors.WHITE／DARK）・LINE と MORE は 0（＝画面の字の色で描く）。 */
    public static final class Item {
        public final Kind kind;
        public final String text, color;
        public final int textColor;
        Item(Kind kind, String text, String color, int textColor) {
            this.kind = kind; this.text = text; this.color = color; this.textColor = textColor;
        }
        @Override public String toString() { return kind + ":" + text; }
    }

    /** 大きさから決めた描き方（単位は dp・sp＝密度を掛けるのは描く側）。 */
    public static final class Fit {
        public final float cellW, cellH, dowH, numSp, numH, fontSp, rowH;
        /** 六曜と祝日の名前の小さな字（Web の 9px÷日付の 14px）と、祝日の名前の段の高さ（1.4）。 */
        public final float subSp, holH;
        public final int weeks, rows;
        public final boolean text;      // false＝題を出さず色の点（3つまで）
        Fit(float cellW, float cellH, float dowH, float numSp, float numH, float fontSp, float rowH, int weeks, int rows, boolean text) {
            this.cellW = cellW; this.cellH = cellH; this.dowH = dowH; this.numSp = numSp; this.numH = numH;
            this.fontSp = fontSp; this.rowH = rowH; this.weeks = weeks; this.rows = rows; this.text = text;
            this.subSp = Math.max(6.5f, numSp * 0.64f);
            this.holH = subSp * 1.2f;
        }
    }

    /** その升目に入る予定の行の数。hol＝日付の下に祝日の名前の段を取る升目。 */
    public static int rows(Fit fit, boolean hol) {
        if (!hol || !fit.text) return fit.rows;
        return Math.max(0, (int) Math.floor((fit.cellH - fit.numH - fit.holH - 1f) / fit.rowH));
    }

    /** 日付の下に小さく出す祝日の名前（Web の升目の .dnum i＝六曜と同じ小さな赤い字・予定の行は取らない・1.4）。
     *  段を取ると出せる予定が減る時（その日の予定が段の分の行に入りきらない）は出さない＝日付の赤で分かる。
     *  出さない設定・祝日でない・点の大きさ・升目に段が入らない時も null。 */
    public static String holiday(Feed f, LocalDate d, boolean on, Fit fit) {
        if (!on || !fit.text) return null;
        String h = f.holidays.get(d);
        if (h == null || fit.cellH < fit.numH + fit.holH) return null;
        return rows(fit, true) >= Math.min(fit.rows, Plan.on(f, d).size()) ? h : null;
    }

    // ---- 頭（‹ 10月 ›・今月・時刻・↻）

    /** ‹ › の押せる枠の下限（dp・Android の押せる大きさの目安）。 */
    public static final float HIT = 48f;
    /** ‹ › の押せる枠の幅（dp・入る時・1.4.3 で 48→66）。 */
    public static final float ARROW_W = 66f;
    /** 頭の高さ（dp）。高く置いた時は 56（‹ › の枠の高さ・1.4.3）、低い時は 48（升目を削らない）。 */
    public static final float HEAD_H = 56f;
    /** 頭を 56dp にする置いた高さ（dp）の下限。 */
    public static final float HEAD_TALL = 200f;
    /** ウィジェットの左右の余白の合計（w_month.xml の paddingStart＋paddingEnd）。 */
    public static final float HEAD_PAD = 10f;
    /** ↻（アプリを開いて同期する）の押せる枠の幅（dp）。 */
    public static final float REFRESH_W = 44f;
    /** 年の字の大きさ（月の字に対する割合・1.5）。「2026年」は少し小さく、「10月」を主に。 */
    public static final float YEAR_REL = 0.75f;

    /** 頭の並べ方（dp・sp）。arrow＝‹ › それぞれの枠の幅・rowH＝頭の高さ（‹ › の枠の高さも同じ）・titleW＝年月の枠の幅（「12月」が入る幅で固定）・
     *  gap＝› と右のボタン（今月・↻）の間・used＝頭が使う幅（入るか試験で見る）。
     *  title＝出す字の全部（「2026年 10月」か「10月」）・year＝年の字（「2026年」・省いた時は null）・month＝月の字（「10月」）。 */
    public static final class Head {
        public final float arrow, rowH, arrowSp, titleSp, titleW, backSp, gap, used;
        public final String title, year, month;
        public final boolean back, status, refresh;
        Head(float arrow, float rowH, float arrowSp, float titleSp, float titleW, float backSp, float gap, float used, String year, String month,
             boolean back, boolean status, boolean refresh) {
            this.arrow = arrow; this.rowH = rowH; this.arrowSp = arrowSp; this.titleSp = titleSp; this.titleW = titleW; this.backSp = backSp;
            this.gap = gap; this.used = used; this.year = year; this.month = month; this.title = year == null ? month : year + " " + month;
            this.back = back; this.status = status; this.refresh = refresh;
        }
    }

    /** 字の幅の見積もり（数字は 0.6 字・空白は 0.3 字・他は 1 字）。 */
    static float textW(String s, float sp) {
        float w = 0;
        for (int i = 0; i < s.length(); i++) w += Character.isDigit(s.charAt(i)) ? 0.6f : s.charAt(i) == ' ' ? 0.3f : 1f;
        return w * sp;
    }

    /** 置いた幅 wDp・高さ hDp（ウィジェット全体）と字の大きさの倍率で頭を決める。
     *  ‹ › の枠は 66dp×56dp・字 34sp。低く置いた時（200dp 未満）は高さ 48dp。
     *  ‹ › は字の大きさに付いてくるが、押せる枠は 48dp 四方を削らない。入らない時は 時刻→‹ › の幅を 48dp まで→今月（題を押しても今月）→
     *  月の字を小さく→年→↻ の順に詰める。
     *  年はいつも出す（「2026年 10月」・年の字は月の字の YEAR_REL）。scale は頭の字の倍率
     *  （Opts.headScale・本文の字とは別）。狭い時に年を省く順は、見ている月が今年なら早く（時刻→年→‹ › の幅→今月→月の字→↻）、
     *  他の年なら遅く（時刻→‹ › の幅→今月→月の字→年→↻＝他の年を見ている時は年が分かる方を残す）。 */
    public static Head head(float wDp, float hDp, float scale, YearMonth ym, YearMonth cur) {
        boolean away = !ym.equals(cur), thisYear = ym.getYear() == cur.getYear();
        float arrowSp = clamp(34f * scale, 26f, 40f), arrow = ARROW_W, rowH = hDp > 0 && hDp < HEAD_TALL ? HIT : HEAD_H;
        float titleSp = clamp(19f * scale, 14f, 24f), backSp = clamp(12f * scale, 10f, 15f), gap = 12f;
        String year = ym.getYear() + "年", month = ym.getMonthValue() + "月";
        float inner = wDp > 0 ? wDp - HEAD_PAD : 320f;
        boolean status = true, back = away, refresh = true, withYear = true;
        for (int step = 0; ; step++) {
            float yw = withYear ? textW(year + " ", titleSp * YEAR_REL) : 0f;
            float tw = yw + Math.max(textW(month, titleSp), textW("12月", titleSp)) + 8f;
            float backW = back ? gap + textW("今月", backSp) + 16f : 0f;
            float right = (refresh ? gap + REFRESH_W : 0f) + (status ? gap + textW("12:34", 11f * scale) + 4f : 0f);
            float used = 2 * arrow + tw + backW + right;
            String y = withYear ? year : null;
            if (used <= inner || step > 40) return new Head(arrow, rowH, arrowSp, titleSp, tw, backSp, gap, used, y, month, back, status, refresh);
            if (status) status = false;
            else if (withYear && thisYear) withYear = false;          // 今年の年は早めに省く
            else if (arrow > HIT) arrow = Math.max(HIT, arrow - 6f);
            else if (back) back = false;
            else if (titleSp > 14f) titleSp = Math.max(14f, titleSp - 1f);
            else if (withYear) withYear = false;                      // 他の年の年は遅く省く
            else if (refresh) refresh = false;                        // ↻ は最後まで残す（アプリを開いて同期する唯一の押し口）
            else if (titleSp > 11f) titleSp -= 1f;
            else {          // それでも入らない（2列より細い）: ‹ › は削らず、月の名前の枠を残りの幅に
                float rest = Math.max(0f, inner - 2 * arrow);
                return new Head(arrow, rowH, arrowSp, titleSp, rest, backSp, gap, 2 * arrow + rest, y, month, back, status, refresh);
            }
        }
    }

    static float clamp(float v, float lo, float hi) { return Math.max(lo, Math.min(hi, v)); }

    /** 一覧を細く置いた時（幅 dp）は時刻の欄を詰め、人の点を出さない（題の幅を取る）。 */
    public static boolean narrowList(float wDp) { return wDp > 0 && wDp < 220; }

    /** 次の予定を低く置いた時（高さ dp）は題を1行にして下の名前を出さない（2x1 で題が切れる）。 */
    public static boolean shortNext(float hDp) { return shortNext(hDp, 1f); }

    /** 文字の大きさの倍率を掛けて判定（文字拡大時は早めに1行化する）。 */
    public static boolean shortNext(float hDp, float scale) { return hDp > 0 && hDp < 64f * scale; }

    /** さらに低い時（2行が入らない）は「あと30分 題」の1行だけ。 */
    public static boolean tinyNext(float hDp) { return tinyNext(hDp, 1f); }

    /** 文字の大きさの倍率を掛けて判定（文字拡大時は早めに1行化する）。 */
    public static boolean tinyNext(float hDp, float scale) { return hDp > 0 && hDp < 50f * scale; }

    /** その月を出すのに要る週の数（4〜6）。 */
    public static int weeks(int year, int month) { return weeks(year, month, false); }

    public static int weeks(int year, int month, boolean monday) {
        LocalDate first = LocalDate.of(year, month, 1);
        int lead = (int) (first.toEpochDay() - Plan.gridStart(year, month, monday).toEpochDay());
        return (lead + first.lengthOfMonth() + 6) / 7;
    }

    /** 升目の場所（曜日の行＋週の段）の幅・高さ（dp）と週の数から、字の大きさと1日の行数を決める（倍率 1＝ふつう）。 */
    public static Fit fit(float wDp, float hDp, int weeks) { return fit(wDp, hDp, weeks, 1f); }

    /** scale＝設定の字の大きさ（本文＝予定の字）の倍率（Opts.scale）。字は升目の幅で決め（ふつうで5字ほど）、倍率を掛け、
     *  行数はその字で決め直す（大きくすると行が減る）。題が1行も入らないか幅が狭すぎれば点。 */
    public static Fit fit(float wDp, float hDp, int weeks, float scale) { return fit(wDp, hDp, weeks, scale, 1f); }

    /** cellScale＝升目の字（日付の数字・六曜・祝日名）の倍率（Opts.cellScale）。本文の字（scale）とは別に掛ける
     *  ＝本文を変えても日付の数字は変わらない・升目の字を変えても本文の字は変わらない（行数は日付の段の高さの分だけ変わりうる）。
     *  どちらも 1 の時が「ふつう」。 */
    public static Fit fit(float wDp, float hDp, int weeks, float scale, float cellScale) {
        float cellW = wDp / 7f;
        float dowH = clamp(hDp * 0.06f, 12f, 20f);
        float cellH = Math.max(1f, (hDp - dowH) / weeks);
        float base = clamp(Math.min(cellW / 5.2f, cellH / 3.6f), BASE_MIN, BASE_MAX);
        float fontSp = clamp(base * scale, FONT_MIN, FONT_MAX);
        float numSp = clamp(Math.min(clamp(base * cellScale, FONT_MIN, FONT_MAX) * 1.12f, cellH * 0.3f), 7.5f, 16f);
        float numH = numSp * 1.35f;
        float rowH = fontSp * 1.25f + 1f;
        int rows = (int) Math.floor((cellH - numH - 1f) / rowH);
        boolean text = rows >= 1 && cellW >= TEXT_MIN_W;
        return new Fit(cellW, cellH, dowH, numSp, numH, fontSp, rowH, weeks, text ? rows : 0, text);
    }

    /** 帯にする予定か（終日・誕生日・何日もまたぐ時刻つき＝予定表の月の升目と同じ）。 */
    public static boolean band(Feed.Ev e) {
        return e.birthday || e.allDay() || !e.date.equals(e.endDate);
    }

    /** 1日の升目に出す行（並びは Plan.ORDER＝誕生日→終日→時刻順）。rows を超える時は rows-1 行と「+n」。
     *  祝日の名前は行にしない（日付の下の小さな字＝holiday・1.4）。 */
    public static List<Item> items(Feed f, LocalDate d, int rows) {
        List<Feed.Ev> evs = Plan.on(f, d);
        List<Item> out = new ArrayList<>();
        if (rows <= 0) return out;
        int show = evs.size() > rows ? rows - 1 : evs.size();
        for (int i = 0; i < show; i++) {
            Feed.Ev e = evs.get(i);
            String c = Plan.colorOf(f, e);
            if (band(e)) out.add(new Item(Kind.BAND, title(f, e), c, Colors.textOn(c)));
            else out.add(new Item(Kind.LINE, e.title, c, 0));
        }
        if (show < evs.size()) out.add(new Item(Kind.MORE, "+" + (evs.size() - show), null, 0));
        return out;
    }

    // ---- 週ごとの行（レーン）の割り当て（頁の月の画面のように、何日も続く予定は週の中で1本につなぐ）
    //  頁の月の画面と同じ規則:
    //  その週に掛かる予定を 誕生日→帯（終日・何日も）→時刻 の順、同じ種類は始まりの早い順・週の中で長い順・時刻順に並べ、
    //  重ならない一番上の行へ詰める。何日も続く予定は週の中で1本（週の頭・終わりで切れる側は cutL・cutR）。
    //  入りきらない時は最後の行を「+n」（その日に隠れた予定の数・日ごと）。

    /** 週の中の1本。a・b＝週の中の列（0〜6・両端を含む）・lane＝上からの行。cutL・cutR＝週の頭・終わり（または読めた範囲の端）の外へ続く。 */
    public static final class Bar {
        public final Kind kind;
        public final String text, color;
        public final int textColor, a, b, lane;
        public final boolean cutL, cutR;
        Bar(Kind kind, String text, String color, int textColor, int a, int b, int lane, boolean cutL, boolean cutR) {
            this.kind = kind; this.text = text; this.color = color; this.textColor = textColor;
            this.a = a; this.b = b; this.lane = lane; this.cutL = cutL; this.cutR = cutR;
        }
        /** 「BAND:旅行@0-2/0<」＝種類:題@列の始まり-終わり/行（< ＞＝前・後ろへ続く）。 */
        @Override public String toString() {
            return kind + ":" + text + "@" + a + "-" + b + "/" + lane + (cutL ? "<" : "") + (cutR ? ">" : "");
        }
    }

    /** 1週の描き方。bars＝帯・縦線の予定と「+n」（列 a＝b）・hol＝列ごとの祝日の名前（出さない日は null）・rows＝予定に使える行の数。 */
    public static final class Week {
        public final List<Bar> bars;
        public final String[] hol;
        public final int rows;
        Week(List<Bar> bars, String[] hol, int rows) { this.bars = bars; this.hol = hol; this.rows = rows; }
    }

    /** start（週の頭の日）からの7日を fit の大きさで並べる。holOn＝祝日の名前を出す設定。 */
    public static Week week(Feed f, LocalDate start, Fit fit, boolean holOn) {
        String[] hol = new String[7];
        if (!fit.text) return new Week(new ArrayList<>(), hol, 0);
        // 祝日の名前の段は週でそろえる（Web は祝日の段を週の全部の日の頭に取る＝帯の行が日ごとにずれない）。
        // 段を取ると出せる予定が減る週（その週の行の数が段の分の行に入りきらない）は出さない＝日付の赤で分かる（1.4 の決まりを週で）
        boolean any = false;
        if (holOn && fit.cellH >= fit.numH + fit.holH) {
            for (int k = 0; k < 7; k++) {
                LocalDate d = start.plusDays(k);
                if (f.covers(d)) hol[k] = f.holidays.get(d);
                any |= hol[k] != null;
            }
        }
        if (any) {
            int withHol = rows(fit, true);
            if (withHol >= Math.min(fit.rows, lanes(place(f, start)))) return new Week(bars(f, start, withHol), hol, withHol);
            hol = new String[7];
        }
        return new Week(bars(f, start, fit.rows), hol, fit.rows);
    }

    /** start からの7日の予定を rows 行に並べた物（入りきらない時は最後の行が日ごとの「+n」）。 */
    public static List<Bar> bars(Feed f, LocalDate start, int rows) {
        List<Bar> out = new ArrayList<>();
        if (rows <= 0) return out;
        List<Placed> ps = place(f, start);
        int last = rows - 1;
        int[] hidden = new int[7];
        boolean[] hide = new boolean[ps.size()];
        for (int i = 0; i < ps.size(); i++) if (ps.get(i).lane > last) hide(ps.get(i), hide, i, hidden);
        // 最後の行の物は、掛かる日のどれかに隠れた予定があれば「+n」に譲る（譲るとその日の数が増えるので、増えなくなるまで）。
        // Web は週のどこかが溢れると最後の行を全部「+n」にする＝1行の大きさ（3x3 など）で、混んだ日が1日あるだけで週じゅう題が
        // 消えた（査読・重要）。ここでは溢れていない日の題は出す（Web より多く出ることはあっても少なくはならない）
        for (boolean changed = true; changed; ) {
            changed = false;
            for (int i = 0; i < ps.size(); i++) {
                Placed p = ps.get(i);
                if (hide[i] || p.lane != last) continue;
                for (int k = p.a; k <= p.b; k++) if (hidden[k] > 0) { hide(p, hide, i, hidden); changed = true; break; }
            }
        }
        for (int i = 0; i < ps.size(); i++) if (!hide[i]) out.add(ps.get(i).bar());
        for (int k = 0; k < 7; k++) if (hidden[k] > 0) out.add(new Bar(Kind.MORE, "+" + hidden[k], null, 0, k, k, last, false, false));
        return out;
    }

    private static void hide(Placed p, boolean[] hide, int i, int[] hidden) {
        hide[i] = true;
        for (int k = p.a; k <= p.b; k++) hidden[k]++;
    }

    /** 並べる前の1本（週の中の列・種類の順位・行）。 */
    private static final class Placed {
        final Feed.Ev e; final String text, color; final int rank, a, b; final boolean cutL, cutR;
        int lane;
        Placed(Feed f, Feed.Ev e, int a, int b, boolean cutL, boolean cutR) {
            this.e = e; this.a = a; this.b = b; this.cutL = cutL; this.cutR = cutR;
            this.rank = e.birthday ? 0 : band(e) ? 1 : 2;
            this.text = rank == 2 ? e.title : title(f, e);
            this.color = Plan.colorOf(f, e);
        }
        Bar bar() {
            return rank == 2 ? new Bar(Kind.LINE, text, color, 0, a, b, lane, cutL, cutR)
                    : new Bar(Kind.BAND, text, color, Colors.textOn(color), a, b, lane, cutL, cutR);
        }
    }

    /** 週に掛かる予定を Web の cmpItems の順に並べ、重ならない一番上の行へ詰める。読めた範囲の外の日には掛けない（範囲の端で切る）。 */
    private static List<Placed> place(Feed f, LocalDate start) {
        int lo = -1, hi = -1;           // 読めた列（読めた範囲は続いている）
        for (int k = 0; k < 7; k++) if (f.covers(start.plusDays(k))) { if (lo < 0) lo = k; hi = k; }
        List<Placed> ps = new ArrayList<>();
        if (lo < 0) return ps;
        LocalDate first = start.plusDays(lo), last = start.plusDays(hi);
        for (Feed.Ev e : f.events) {
            if (e.date.isAfter(last) || e.endDate.isBefore(first)) continue;
            int a = e.date.isBefore(first) ? lo : (int) (e.date.toEpochDay() - start.toEpochDay());
            int b = e.endDate.isAfter(last) ? hi : (int) (e.endDate.toEpochDay() - start.toEpochDay());
            ps.add(new Placed(f, e, a, b, e.date.isBefore(first), e.endDate.isAfter(last)));
        }
        // 誕生日→帯→時刻・始まりの早い順・週の中で長い順・時刻順（同じなら答えの順＝Web の安定な並べ替えと同じ）
        ps.sort((x, y) -> {
            if (x.rank != y.rank) return x.rank - y.rank;
            if (x.a != y.a) return x.a - y.a;
            if (x.b - x.a != y.b - y.a) return (y.b - y.a) - (x.b - x.a);
            String tx = x.e.startTime == null ? "" : x.e.startTime, ty = y.e.startTime == null ? "" : y.e.startTime;
            return tx.compareTo(ty);
        });
        List<List<Placed>> lanes = new ArrayList<>();
        for (Placed p : ps) {
            int L = 0;
            while (L < lanes.size() && overlaps(lanes.get(L), p)) L++;
            if (L == lanes.size()) lanes.add(new ArrayList<>());
            lanes.get(L).add(p);
            p.lane = L;
        }
        return ps;
    }

    private static boolean overlaps(List<Placed> lane, Placed p) {
        for (Placed o : lane) if (!(p.b < o.a || p.a > o.b)) return true;
        return false;
    }

    private static int lanes(List<Placed> ps) {
        int n = 0;
        for (Placed p : ps) n = Math.max(n, p.lane + 1);
        return n;
    }

    /** 誕生日は「🎂 名前」（予定表の升目と同じ）。 */
    static String title(Feed f, Feed.Ev e) {
        if (!e.birthday) return e.title;
        for (String id : e.members) {
            Feed.Member m = f.members.get(id);
            if (m != null && m.name != null && !m.name.isEmpty()) return "🎂" + m.name;
        }
        return "🎂" + e.title.replaceAll("\\s*の誕生日$", "");
    }

    /** 題を幅 maxW に収める: 入らなければ1字ずつ詰めて「…」を付ける（字の途中で切らない・絵文字も1字）。
     *  幅は描く側の物差し（Paint.measureText）で測る。1字も入らなければ「…」だけ（それも入らなければ空）。 */
    public static String ellipsize(String s, float maxW, ToDoubleFunction<String> width) {
        if (s == null) return "";
        if (s.isEmpty() || width.applyAsDouble(s) <= maxW) return s;
        int end = s.length();
        while (end > 0) {
            end = s.offsetByCodePoints(end, -1);
            String t = s.substring(0, end) + "…";
            if (width.applyAsDouble(t) <= maxW) return t;
        }
        return "";
    }

    /**
     * 升目の絵の地の色（ARGB）。目に見えない薄さ（濃さ 3/255）で、続く 64 回は全部ちがう値＝同じ月を描き直しても、絵の全部の画素がちがう。
     * HyperOS 4 のホーム画面は、描いた絵を中身で覚えて数枚で捨てる。前と同じ中身の絵が来ると、捨てた方を使おうとして
     * 「RawBitmapProvider disposed」で何も描けない＝月を進めて戻すと升目が消えた（2026-12-25 試験機）。
     */
    public static int ground(int n) {
        return 3 << 24 | (n & 3) * 85 << 16 | (n >> 2 & 3) * 85 << 8 | (n >> 4 & 3) * 85;
    }

    // ---- 月送り（‹ ›・ウィジェットごと）

    /** 見ている月の控え（「2026-11@2026-10-30」＝その月を、その日に選んだ）。 */
    public static String saveView(YearMonth ym, LocalDate today) { return ym + "@" + today; }

    /** 今見る月。選んだ日が今日でなければ（日付が変わったら）今月に戻す。控えが無い・読めない時も今月。 */
    public static YearMonth view(LocalDate today, String saved) {
        YearMonth now = YearMonth.from(today);
        if (saved == null) return now;
        int at = saved.indexOf('@');
        try {
            if (at < 0 || !LocalDate.parse(saved.substring(at + 1)).equals(today)) return now;
            return YearMonth.parse(saved.substring(0, at));
        } catch (RuntimeException ex) {
            return now;
        }
    }

    /** ‹（-1）・›（+1）・今月（0）を押した後の月。 */
    public static YearMonth step(LocalDate today, String saved, int delta) {
        return delta == 0 ? YearMonth.from(today) : view(today, saved).plusMonths(delta);
    }

    /** 月送りで行ける月か: その月の頭か終わりの日が写し f の範囲の中にある（写しがまだ無い・範囲の外の月へは送らない）。 */
    public static boolean reachable(Feed f, YearMonth ym) {
        return f != null && (f.covers(ym.atDay(1)) || f.covers(ym.atEndOfMonth()));
    }

    /** その月の升目の幅 [始まり, 終わり]（日曜始まりと月曜始まりの両方の升目を含む）。頁の widgetFeed の範囲（前1か月〜先3か月）と同じ作り方。 */
    public static LocalDate[] range(YearMonth ym) {
        LocalDate sun = Plan.gridStart(ym.getYear(), ym.getMonthValue(), false),
                mon = Plan.gridStart(ym.getYear(), ym.getMonthValue(), true);
        LocalDate from = sun.isBefore(mon) ? sun : mon;
        LocalDate toS = sun.plusDays(41), toM = mon.plusDays(41);
        return new LocalDate[]{from, toS.isAfter(toM) ? toS : toM};
    }
}
