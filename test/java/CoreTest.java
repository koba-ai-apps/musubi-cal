import java.time.LocalDate;
import java.time.LocalTime;
import java.util.List;

import io.github.kobaaiapps.musubi.core.BackupRule;
import io.github.kobaaiapps.musubi.core.Colors;
import io.github.kobaaiapps.musubi.core.NoticeEdit;
import io.github.kobaaiapps.musubi.core.DayLink;
import io.github.kobaaiapps.musubi.core.Feed;
import io.github.kobaaiapps.musubi.core.Json;
import io.github.kobaaiapps.musubi.core.Month;
import io.github.kobaaiapps.musubi.core.Msg;
import io.github.kobaaiapps.musubi.core.Opts;
import io.github.kobaaiapps.musubi.core.Plan;

/** core（JSON の読み・並べ方・暦・色・設定）と、manifest・ウィジェットの定義・色の表の決まりの試験。javac と java だけ（node test/widget_core.mjs）。 */
public class CoreTest {
    static int n, bad;

    static void eq(Object want, Object got, String what) {
        n++;
        if (want == null ? got != null : !want.equals(got)) {
            bad++;
            System.out.println("NG " + what + ": want=" + want + " got=" + got);
        }
    }

    static final String FEED = "{\"today\":\"2026-10-30\",\"members\":["
            + "{\"id\":\"p1\",\"name\":\"あおい\",\"color\":\"#2f6db5\"},"
            + "{\"id\":\"p2\",\"name\":\"ひなた\",\"color\":\"#f2c94c\"}],"
            + "\"events\":["
            + "{\"id\":\"1:2026-10-30\",\"date\":\"2026-10-30\",\"end_date\":\"2026-10-30\",\"start_time\":\"09:00\",\"end_time\":\"10:30\",\"title\":\"歯医者\",\"color\":null,\"members\":[\"p2\"]},"
            + "{\"id\":\"2:2026-10-30\",\"date\":\"2026-10-30\",\"end_date\":\"2026-10-30\",\"start_time\":\"18:00\",\"end_time\":null,\"title\":\"夕飯 \\\"外\\\"\\u3002\",\"color\":\"#c05a38\",\"members\":[\"p1\",\"p2\"]},"
            + "{\"id\":\"3:2026-10-29\",\"date\":\"2026-10-29\",\"end_date\":\"2026-11-01\",\"start_time\":null,\"end_time\":null,\"title\":\"旅行\",\"color\":null,\"members\":[\"p1\"]},"
            + "{\"id\":\"b:p2\",\"date\":\"2026-11-02\",\"end_date\":\"2026-11-02\",\"start_time\":null,\"title\":\"ひなた の誕生日\",\"members\":[\"p2\"],\"birthday\":true},"
            + "{\"id\":\"4:2026-11-02\",\"date\":\"2026-11-02\",\"end_date\":\"2026-11-02\",\"start_time\":\"07:30\",\"end_time\":\"08:00\",\"title\":\"ゴミ\",\"members\":[]},"
            + "{\"id\":\"5:2026-11-03\",\"date\":\"2026-11-03\",\"end_date\":\"2026-11-04\",\"start_time\":\"23:00\",\"end_time\":\"01:00\",\"title\":\"夜\",\"members\":[\"p1\"]}"
            + "],\"holidays\":{\"2026-11-03\":\"文化の日\"}}";

    public static void main(String[] a) {
        Feed f = Feed.parse(FEED);
        LocalDate t = LocalDate.of(2026, 10, 30);

        // 読み
        eq(t, f.today, "today");
        eq(2, f.members.size(), "members");
        eq(6, f.events.size(), "events");
        eq("夕飯 \"外\"。", f.events.get(1).title, "文字の \\\" と \\u");
        eq(null, f.events.get(1).endTime, "null の終わり");
        eq(true, f.events.get(3).birthday, "誕生日の印");
        eq("文化の日", f.holidays.get(LocalDate.of(2026, 11, 3)), "祝日");
        // 自分だけの予定（1.6.4）: private＝題の頭に鍵・false や無い物はそのまま
        Feed pv = Feed.parse("{\"today\":\"2026-10-30\",\"members\":[],\"events\":["
                + "{\"id\":\"9\",\"date\":\"2026-10-30\",\"end_date\":\"2026-10-30\",\"title\":\"病院\",\"members\":[],\"private\":true},"
                + "{\"id\":\"10\",\"date\":\"2026-10-30\",\"end_date\":\"2026-10-30\",\"title\":\"買い物\",\"members\":[],\"private\":false}]}");
        eq("🔒病院", pv.events.get(0).title, "自分だけは鍵");
        eq("買い物", pv.events.get(1).title, "みんなの予定は鍵なし");
        eq("歯医者", f.events.get(0).title, "private の無い写しは鍵なし");
        boolean threw = false;
        try { Feed.parse("{\"today\":\"2026-10-30\""); } catch (IllegalArgumentException ex) { threw = true; }
        eq(true, threw, "切れた JSON は断る");
        eq(1.5, Json.parse(" [1.5] ") instanceof List ? ((List<?>) Json.parse("[1.5]")).get(0) : null, "数");

        // その日の並び＝誕生日→終日→時刻
        List<Feed.Ev> d30 = Plan.on(f, t);
        eq("旅行", d30.get(0).title, "終日が先");
        eq("歯医者", d30.get(1).title, "時刻の早い順");
        List<Feed.Ev> d2 = Plan.on(f, LocalDate.of(2026, 11, 2));
        eq("ひなた の誕生日", d2.get(0).title, "誕生日が一番上");

        // 日の一覧（空の日を飛ばす・今日は空でも出す）
        List<Plan.Day> days = Plan.days(f, t, 7, false);
        eq(6, days.size(), "空の日を飛ばす（10/30〜11/4 の6日・11/5 は無し）");
        eq("〜1:00", Plan.timeText(Plan.on(f, LocalDate.of(2026, 11, 4)).get(0), LocalDate.of(2026, 11, 4), true), "日をまたぐ（終わり）");
        eq("文化の日", days.get(4).holiday, "祝日の名前");
        Feed empty = Feed.parse("{\"today\":\"2026-10-30\",\"members\":[],\"events\":[]}");
        eq(1, Plan.days(empty, t, 7, false).size(), "予定が無くても今日は出す");
        eq(3, Plan.days(empty, t, 3, true).size(), "空の日も出す形");

        // 見出し・時刻
        eq("今日 10/30(金)", Plan.label(t, t), "今日");
        eq("明日 10/31(土)", Plan.label(t.plusDays(1), t), "明日");
        eq("11/1(日)", Plan.label(t.plusDays(2), t), "その先");
        eq("9:00–10:30", Plan.timeText(d30.get(1), t, true), "時刻の幅");
        eq("9:00", Plan.timeText(d30.get(1), t, false), "始まりだけ");
        eq("18:00", Plan.timeText(d30.get(2), t, true), "終わりが無い");
        Feed.Ev trip = d30.get(0);
        eq("終日〜", Plan.timeText(trip, trip.date, true), "続く終日の始まり");
        eq("〜", Plan.timeText(trip, t, true), "続く終日の途中");
        Feed.Ev night = Plan.on(f, LocalDate.of(2026, 11, 3)).get(0);
        eq("23:00〜", Plan.timeText(night, LocalDate.of(2026, 11, 3), true), "日をまたぐ（始まり）");
        eq("9:05", Plan.hm("09:05"), "頭の0を取る");
        eq("0:00", Plan.hm("00:00"), "0時");

        // 次の予定
        eq("歯医者", Plan.next(f, t, LocalTime.of(8, 0), 14).title, "朝は歯医者");
        eq("歯医者", Plan.next(f, t, LocalTime.of(10, 0), 14).title, "最中も歯医者");
        eq("夕飯 \"外\"。", Plan.next(f, t, LocalTime.of(11, 0), 14).title, "終わったら次");
        eq("旅行", Plan.next(f, t, LocalTime.of(19, 0), 14).title, "時刻の物が済んだら今日の終日");
        Feed noTrip = Feed.parse(FEED.replace("\"2026-10-29\",\"end_date\":\"2026-11-01\"", "\"2026-10-20\",\"end_date\":\"2026-10-21\""));
        eq("ゴミ", Plan.next(noTrip, t, LocalTime.of(19, 0), 14).title, "誕生日は数えずに次の日の先頭");
        eq(null, Plan.next(empty, t, LocalTime.NOON, 14), "無ければ null");
        eq("あと1時間", Plan.until(d30.get(1), t, LocalTime.of(8, 0)), "あと1時間");
        eq("あと1時間半", Plan.until(d30.get(1), t, LocalTime.of(7, 25)), "半");
        eq("あと5分", Plan.until(d30.get(1), t, LocalTime.of(8, 55)), "分");
        eq("いま", Plan.until(d30.get(1), t, LocalTime.of(9, 30)), "最中");
        Feed.Ev gomi = Plan.on(f, LocalDate.of(2026, 11, 2)).get(1);
        eq("明日", Plan.until(gomi, LocalDate.of(2026, 11, 1), LocalTime.NOON), "明日");
        eq("今日", Plan.until(trip, t, LocalTime.NOON), "今日の終日");
        eq("11/3(火)", Plan.until(night, t, LocalTime.NOON), "その先の日");

        // 暦
        eq(LocalDate.of(2026, 9, 27), Plan.gridStart(2026, 10), "10月の升目は 9/27（日）から");
        eq(LocalDate.of(2026, 11, 1), Plan.gridStart(2026, 11), "11/1 は日曜＝その日から");
        eq(2, Plan.kind(f, LocalDate.of(2026, 11, 3)), "祝日は赤");
        eq(1, Plan.kind(f, LocalDate.of(2026, 10, 31)), "土は青");
        eq(2, Plan.kind(f, LocalDate.of(2026, 11, 1)), "日は赤");
        eq(0, Plan.kind(f, t), "平日");
        List<String> dots = Plan.dots(f, t, 3);
        eq(3, dots.size(), "印は3つ");
        eq("#2f6db5", dots.get(0), "旅行＝あおいの色");
        eq("#f2c94c", dots.get(1), "歯医者＝ひなたの色");
        eq("#c05a38", dots.get(2), "予定の色が先");
        eq(Plan.ACCENT, Plan.colorOf(f, Plan.on(f, LocalDate.of(2026, 11, 2)).get(1)), "人の無い予定は朱");
        // 1.6.5 監査: 「今日は空でも出す」は端末の今日（from）で見る＝夜に読んだ控え（答えの today は昨日）を日付が変わった後に
        // 描いても、今日の行が消えない
        LocalDate t31 = LocalDate.of(2026, 10, 31);
        eq(1, Plan.days(empty, t31, 7, false).size(), "日付が変わった後も今日の行だけ出す");
        eq(t31, Plan.days(empty, t31, 7, false).get(0).date, "その行は端末の今日");
        eq(true, Plan.days(f, t31, 7, false).get(0).date.equals(t31), "予定のある控えでも先頭は今日（10/30 の行は出ない）");
        eq(14, Plan.NEXT_DAYS, "先読みは14日");

        // 月のカレンダーの升目（点でなく文字で）
        eq(5, Month.weeks(2026, 10), "10月は5週");
        eq(6, Month.weeks(2026, 8), "8月（土曜始まり・31日）は6週");
        eq(4, Month.weeks(2015, 2), "2015年2月（日曜始まり・28日）は4週");
        eq("[BAND:旅行, LINE:歯医者, LINE:夕飯 \"外\"。]", Month.items(f, t, 3).toString(), "終日→時刻順・入れば全部");
        eq("[BAND:旅行, LINE:歯医者, LINE:夕飯 \"外\"。]", Month.items(f, t, 5).toString(), "行が余っても同じ");
        eq("[BAND:旅行, MORE:+2]", Month.items(f, t, 2).toString(), "入らない時は最後の行を +n");
        eq("[MORE:+3]", Month.items(f, t, 1).toString(), "1行だけなら +n だけ");
        eq("[]", Month.items(f, t, 0).toString(), "0行");
        eq("[BAND:🎂ひなた, LINE:ゴミ]", Month.items(f, LocalDate.of(2026, 11, 2), 3).toString(), "誕生日が一番上・🎂名前");
        eq("[BAND:夜]", Month.items(f, LocalDate.of(2026, 11, 3), 3).toString(), "日をまたぐ時刻つきは帯（予定表と同じ）");
        List<Month.Item> it30 = Month.items(f, t, 3);
        eq(Colors.WHITE, it30.get(0).textColor, "青い帯は白い字");
        eq("#2f6db5", it30.get(0).color, "帯は予定の色");
        eq(0, it30.get(1).textColor, "時刻の予定は画面の濃い字（帯の色の字にしない）");
        eq("#f2c94c", it30.get(1).color, "縦線は予定の色");
        Feed yellow = Feed.parse(FEED.replace("\"title\":\"旅行\",\"color\":null", "\"title\":\"旅行\",\"color\":\"#f2c94c\""));
        eq(Colors.DARK, Month.items(yellow, t, 3).get(0).textColor, "明るい帯は濃い字");

        // 大きさ→字・行数（置いた幅・高さで自動）
        Month.Fit s2 = Month.fit(94, 70, 5), s3 = Month.fit(234, 200, 5), s4 = Month.fit(314, 280, 5),
                s46 = Month.fit(314, 450, 5), s55 = Month.fit(390, 380, 5), big = Month.fit(700, 900, 5);
        eq(false, s2.text, "2x2 は題を出さず点");
        eq(true, s3.text && s3.rows >= 1, "3x3 は題を1行以上");
        eq(true, s4.rows >= 2, "4x4 は2行以上 " + s4.rows);
        eq(true, s46.rows > s4.rows, "縦に伸ばすと行が増える " + s46.rows);
        eq(true, s46.fontSp >= s4.fontSp, "縦に伸ばしても字は小さくならない");
        eq(true, s55.fontSp > s4.fontSp, "横にも伸ばすと字が大きくなる " + s55.fontSp);
        eq(true, s3.fontSp >= Month.FONT_MIN && s4.fontSp >= Month.FONT_MIN, "字は下限より小さくしない");
        eq(true, big.fontSp <= Month.FONT_MAX, "字は上限まで");
        eq(true, s4.numH + s4.rows * s4.rowH <= s4.cellH, "行は升目に収まる");
        eq(true, s46.numH + s46.rows * s46.rowH <= s46.cellH, "行は升目に収まる（縦長）");
        eq(true, Month.fit(314, 280, 6).rows <= s4.rows, "6週の月は行が減ることがある");
        eq(true, Month.fit(160, 600, 5).text == false || Month.fit(160, 600, 5).cellW >= Month.TEXT_MIN_W, "細すぎる幅は点");

        // 字の大きさ（設定の倍率→字・行数）
        Month.Fit sm = Month.fit(314, 280, 5, 0.85f), nm = Month.fit(314, 280, 5, 1f), lg = Month.fit(314, 280, 5, 1.15f);
        eq(true, sm.fontSp < nm.fontSp && nm.fontSp < lg.fontSp, "小さく＜ふつう＜大きく " + sm.fontSp + " " + nm.fontSp + " " + lg.fontSp);
        eq(true, sm.rows >= nm.rows && nm.rows >= lg.rows, "大きくすると行が減る " + sm.rows + " " + nm.rows + " " + lg.rows);
        eq(true, sm.rows > lg.rows, "小さくと大きくでは行の数が違う");
        eq(true, lg.numH + lg.rows * lg.rowH <= lg.cellH, "大きくしても行は升目に収まる");
        eq(true, nm.fontSp < 314 / 7f / 4.6f, "ふつうは 1.2 より小さい（1.2 は幅÷4.6）");
        Month.Fit poco = Month.fit(345, 330, 5, 1f);      // 試験機 の 4x4 くらい
        eq(true, poco.fontSp <= 10f, "試験機 の 4x4 のふつうは 10sp 以下 " + poco.fontSp);
        eq(true, Month.fit(94, 70, 5, 1.4f).text == false, "2x2 は大きくしても点");
        eq(true, Month.fit(700, 900, 5, 1.4f).fontSp <= Month.FONT_MAX, "大きくしても上限まで");
        eq(true, Month.fit(234, 200, 5, 0.7f).fontSp >= Month.FONT_MIN, "小さくしても下限まで");

        // 題の省略（1字ずつ詰めて…・字の途中で切らない＝1字の幅を1とする物差し）
        java.util.function.ToDoubleFunction<String> one = s -> s.codePointCount(0, s.length());
        eq("歯医者", Month.ellipsize("歯医者", 3, one), "入れば そのまま");
        eq("歯医…", Month.ellipsize("歯医者さん", 3, one), "入らなければ 1字ずつ詰めて…");
        eq("🎂…", Month.ellipsize("🎂ひなた", 2, one), "絵文字を半分に切らない");
        eq("…", Month.ellipsize("歯医者", 1, one), "1字も入らなければ…だけ");
        eq("", Month.ellipsize("歯医者", 0.5f, one), "…も入らなければ空");
        eq("", Month.ellipsize(null, 3, one), "null は空");

        // 祝日の名前は予定の行にせず、日付の下に六曜と同じ小さな字の1段（Web の .dnum i と同じ・1.4）
        LocalDate bunka = LocalDate.of(2026, 11, 3);
        eq("[BAND:夜]", Month.items(f, bunka, 3).toString(), "祝日の名前は予定の行に入らない");
        Month.Fit h4 = Month.fit(314, 280, 5), h3 = Month.fit(234, 200, 5);
        eq("文化の日", Month.holiday(f, bunka, true, h4), "祝日の名前を出す");
        eq(null, Month.holiday(f, bunka, false, h4), "出さない設定");
        eq(null, Month.holiday(f, t, true, h4), "祝日でない日は無し");
        eq(null, Month.holiday(f, bunka, true, Month.fit(94, 70, 5)), "点の大きさでは出さない（六曜と同じ）");
        eq(h4.subSp, Math.max(6.5f, h4.numSp * 0.64f), "六曜と祝日名は同じ小さな字（Web の 9px÷14px）");
        eq(true, h4.subSp < h4.fontSp, "予定の字より小さい");
        eq(true, h4.holH < h4.rowH, "祝日名の段は予定の1行より低い");
        eq(true, Month.rows(h4, true) >= h4.rows - 1 && Month.rows(h4, true) <= h4.rows, "祝日の升目は多くても1行減るだけ");
        eq(h4.rows, Month.rows(h4, false), "祝日でない升目は行が減らない");
        eq(true, Month.rows(h3, true) >= 1, "3x3 でも祝日の升目に予定が1行は入る");
        Month.Fit tight = Month.fit(234, 150, 5);    // 1行しか入らない低さ
        eq(1, tight.rows, "低い升目は1行");
        eq(0, Month.rows(tight, true), "低い升目は祝日名の段を取ると予定が入らない");
        eq(null, Month.holiday(f, bunka, true, tight), "予定のある日は祝日名で予定の行を取らない（日付の赤で分かる）");
        Feed noEv = f.only(new java.util.TreeSet<>(java.util.Set.of("p1")));
        eq("[]", Month.items(noEv, bunka, 1).toString(), "（予定の無い祝日）");
        eq("文化の日", Month.holiday(noEv, bunka, true, tight), "予定の無い祝日は低い升目でも名前を出す");
        eq("文化の日", Month.holiday(f, bunka, true, h3), "3x3 で予定が段の残りに入れば出す");

        weekLanes(f, h4);

        noticeEdit();

        // 頭の「‹ 10月 ›」
        java.time.YearMonth oct = java.time.YearMonth.of(2026, 10), jan27 = java.time.YearMonth.of(2027, 1);
        Month.Head hd4 = Month.head(320, 320, 1f, oct, oct), hd2 = Month.head(150, 150, 1f, oct, oct),
                hd2L = Month.head(150, 150, 1.4f, oct, oct), hd2S = Month.head(150, 150, 0.7f, oct, oct), hdAway = Month.head(320, 320, 1f, jan27, oct);
        for (Month.Head h : new Month.Head[]{hd4, hd2, hd2L, hd2S, hdAway, Month.head(110, 110, 1.4f, jan27, oct)})
            eq(true, h.arrow >= Month.HIT && h.rowH >= Month.HIT, "‹ › の押せる枠は 48dp 以上（小さく置いても・字を小さくしても）");
        eq(true, hd4.arrowSp >= 26 && hd4.titleSp >= 17, "4x4 は ‹ › と月の字が大きい（1.3 は 22sp・15sp）");
        // 4x4 は 66dp×56dp＝1.4 の 48dp 四方の 1.5 倍以上・字は 30sp より大きく
        eq(true, hd4.arrow * hd4.rowH >= 1.5f * 48 * 48 && hd4.arrowSp > 30, "4x4 の ‹ › は 1.4 の 1.5 倍以上の広さ・字も大きく");
        eq(true, Month.head(320, 320, 0.7f, oct, oct).arrow * Month.head(320, 320, 0.7f, oct, oct).rowH >= 1.5f * 48 * 48,
                "字を小さくしても 4x4 の ‹ › の枠は広いまま");
        eq(48f, hd2.rowH, "低く置いた時（2x2）は頭の高さ 48dp（升目を削らない）");
        eq(Month.HEAD_H, Month.head(320, 0, 1f, oct, oct).rowH, "高さが分からない時は 56dp");
        Month.Head away4 = Month.head(320, 320, 1f, java.time.YearMonth.of(2026, 11), oct);
        eq(true, away4.back && away4.arrow == Month.ARROW_W, "4x4 で同じ年の他の月は「今月」と広い ‹ › の両方が入る");
        eq(true, hdAway.back && hdAway.used <= 320 - Month.HEAD_PAD, "4x4 で他の年は ‹ › を詰めても「今月」を残す");
        eq(true, Month.head(360, 360, 1f, oct, oct).status && Month.head(360, 360, 1f, oct, oct).year != null, "広い 4x4 は年と時刻も出す（1.5）");
        eq(true, hd4.gap >= 12, "› と隣のボタン（今月・↻）の間を空ける");
        eq(true, hd4.refresh && Month.head(360, 360, 1f, oct, oct).refresh && Month.head(360, 360, 1f, oct, oct).status, "4x4 は ↻（アプリを開いて同期する）を出す・360dp 以上は時刻も");
        eq(true, away4.refresh, "4x4 で他の月（今月つき）でも ↻ は残る");
        eq(true, Month.head(110, 110, 1.4f, oct, oct).used <= 110 - Month.HEAD_PAD, "とても狭くて ↻ が入らない時も頭が幅に入る（↻ は最後に省く）");
        eq(true, Month.head(320, 320, 1.4f, oct, oct).titleSp > Month.head(320, 320, 0.7f, oct, oct).titleSp
                && Month.head(320, 320, 1.4f, oct, oct).arrowSp > Month.head(320, 320, 0.7f, oct, oct).arrowSp, "頭の字のスライダーに頭の字が付いてくる");
        eq(true, hd2S.titleSp <= hd2L.titleSp, "2x2 も小さくすれば字は小さく");
        eq(true, hd2.used <= 150 - Month.HEAD_PAD, "2x2 でも頭が幅に入る");
        eq(true, hd2L.used <= 150 - Month.HEAD_PAD, "2x2 で字を大きくしても頭が幅に入る");
        eq(false, hd2.status, "2x2 は時刻を出さない（題の方を詰める）");
        eq("10月", hd2.title, "月の名前");
        eq("2027年 1月", hdAway.title, "他の年は年も");
        eq(true, hdAway.back, "他の月を見ている時は「今月」");
        eq(false, hd4.back, "今月は「今月」を出さない");
        Month.Head tiny = Month.head(110, 110, 1.4f, jan27, oct);
        eq(true, tiny.used <= 110 - Month.HEAD_PAD, "とても狭い時も頭が幅に入る（‹ › は削らない）");
        eq("1月", tiny.title, "とても狭い時は年を落とす");
        eq(true, Month.head(320, 320, 1f, java.time.YearMonth.of(2026, 9), oct).titleW == Month.head(320, 320, 1f, java.time.YearMonth.of(2026, 12), oct).titleW,
                "月の名前の幅は固定（送っても ‹ › が動かない）");

        // 頭に年（「2026年 10月」）・狭い時は年を省く
        eq("2026年 10月", hd4.title, "4x4 は今月でも年を出す");
        eq("2026年", hd4.year, "年の字");
        eq("10月", hd4.month, "月の字");
        eq(false, hd4.status, "4x4（320dp）は ↻ の幅の分、時刻を先に省く（時刻→年の順・年は残る）");
        eq(true, hd4.year != null && hd4.refresh, "（その時 年と ↻ は残る）");
        eq(false, Month.head(280, 280, 1f, oct, oct).status && Month.head(280, 280, 1f, oct, oct).year == null, "年のために時刻を先に省く（時刻→年の順）");
        eq(false, Month.head(260, 260, 1f, oct, oct).status, "260dp は時刻を省く");
        eq(Month.ARROW_W, hd4.arrow, "4x4（320dp）は年を出しても ‹ › は広いまま");
        eq(null, hd2.year, "2x2 は年を省く");
        eq("10月", Month.head(234, 234, 1f, oct, oct).title, "3x3 も年を省く");
        Month.Head away3 = Month.head(280, 280, 1f, java.time.YearMonth.of(2026, 11), oct);
        eq(null, away3.year, "280dp で今年の他の月は ‹ › の幅・今月より先に年を省く");
        eq(true, away3.back && away3.arrow >= Month.HIT && away3.used <= 280 - Month.HEAD_PAD, "（その時 今月は残り、‹ › は 48dp まで詰めて頭が幅に入る）");
        eq("2027年", hdAway.year, "他の年は ‹ › を詰めても年を残す（他の年は年を遅く省く）");
        eq(true, Month.head(280, 280, 1f, jan27, oct).arrow < Month.ARROW_W && Month.head(280, 280, 1f, jan27, oct).year != null, "（他の年は ‹ › の幅を先に詰める）");
        eq(Month.head(400, 400, 1f, java.time.YearMonth.of(2026, 9), oct).titleW, Month.head(400, 400, 1f, java.time.YearMonth.of(2026, 12), oct).titleW,
                "年を出している時も幅は固定（9月と12月で ‹ › が動かない）");
        eq(Month.head(400, 400, 1f, oct, oct).titleW, Month.head(400, 400, 1f, java.time.YearMonth.of(2027, 1), oct).titleW,
                "年をまたいでも幅は同じ（年は4桁）");
        int sweepBad = 0, orderBad = 0;
        for (int w = 110; w <= 420; w += 2) {       // 110dp＝置ける一番細い 2x2（106dp 未満は ‹ › 2つの 96dp も入らない）
            for (float sc : new float[]{0.7f, 1f, 1.4f}) {
                for (java.time.YearMonth ym : new java.time.YearMonth[]{oct, java.time.YearMonth.of(2026, 11), jan27}) {
                    Month.Head h = Month.head(w, w, sc, ym, oct);
                    if (h.used > w - Month.HEAD_PAD + 0.01f || h.arrow < Month.HIT || h.rowH < Month.HIT) sweepBad++;
                    boolean thisYear = ym.getYear() == oct.getYear();
                    // 決めた順: 今年＝時刻→年→‹ › の幅→今月→月の字→↻／他の年＝時刻→‹ › の幅→今月→月の字→年→↻
                    if (h.status && h.year == null) orderBad++;                                   // 時刻は年より先に省く
                    if (thisYear && h.year != null && h.arrow < Month.ARROW_W) orderBad++;       // 今年は ‹ › の幅より先に年
                    if (!thisYear && h.year == null && (h.back || h.arrow > Month.HIT)) orderBad++;  // 他の年は今月・‹ › の幅の後に年
                }
            }
        }
        eq(0, sweepBad, "どの幅・頭の字でも頭が幅に入り、‹ › は 48dp 以上");
        eq(0, orderBad, "狭い時に詰める順が決めたとおり");

        // 字の大きさは 予定の字・升目の字（日付・六曜・祝日名）・頭の字 を別々に
        Month.Fit c10 = Month.fit(314, 280, 5, 1f, 1f), c07 = Month.fit(314, 280, 5, 1f, 0.7f), c14 = Month.fit(314, 280, 5, 1f, 1.4f);
        eq(true, c07.numSp < c10.numSp && c10.numSp < c14.numSp, "升目の字で日付の数字が変わる " + c07.numSp + " " + c10.numSp + " " + c14.numSp);
        eq(true, c07.subSp <= c10.subSp && c10.subSp <= c14.subSp, "升目の字で六曜・祝日名の字も変わる");
        eq(true, c07.fontSp == c10.fontSp && c14.fontSp == c10.fontSp && c07.rowH == c10.rowH && c14.rowH == c10.rowH,
                "升目の字を変えても予定の字・行の高さは変わらない");
        eq(true, c07.rows >= c10.rows, "升目の字を小さくしても予定の行は減らない");
        eq(true, c14.numH + c14.rows * c14.rowH <= c14.cellH, "升目の字を大きくしても行は升目に収まる");
        Month.Fit b07 = Month.fit(314, 280, 5, 0.7f, 1f), b14 = Month.fit(314, 280, 5, 1.4f, 1f);
        eq(true, b07.numSp == c10.numSp && b14.numSp == c10.numSp && b07.subSp == c10.subSp && b14.numH == c10.numH,
                "予定の字を変えても日付の数字・六曜は変わらない");
        eq(true, b07.fontSp < c10.fontSp && c10.fontSp < b14.fontSp, "予定の字は予定の字のスライダーで変わる");
        eq(c10.numSp, Month.fit(314, 280, 5, 1f).numSp, "升目の字の既定（100%）は今の見た目");
        Month.Fit old85 = Month.fit(314, 280, 5, 0.85f, 0.85f);
        eq(Math.max(7.5f, Math.min(16f, Math.min(old85.fontSp * 1.12f, old85.cellH * 0.3f))), old85.numSp,
                "予定・升目が同じ倍率の時は 1.4.3 と同じ日付の大きさ");
        eq(Month.head(320, 320, 0.7f, oct, oct).rowH, Month.head(320, 320, 1.4f, oct, oct).rowH,
                "頭の字を変えても頭の高さは同じ（升目の場所・予定の行は変わらない）");

        // 次の予定の高さ判定（文字の大きさの倍率付き・1.7.4）
        eq(false, Month.shortNext(76), "通常倍率なら 76dp は short でない");
        eq(true, Month.shortNext(76, 1.4f), "1.4倍なら 76dp は short（64*1.4=89.6 未満）");
        eq(false, Month.shortNext(90, 1.4f), "1.4倍でも 90dp は short でない");
        eq(true, Month.shortNext(63), "1引数版の shortNext 互換");
        eq(false, Month.shortNext(0, 1.4f), "高さ 0 は short でない");
        eq(false, Month.tinyNext(60), "通常倍率なら 60dp は tiny でない");
        eq(true, Month.tinyNext(60, 1.4f), "1.4倍なら 60dp は tiny（50*1.4=70 未満）");
        eq(false, Month.tinyNext(70, 1.4f), "1.4倍でも 70dp は tiny でない");
        eq(true, Month.tinyNext(49), "1引数版の tinyNext 互換");
        eq(false, Month.tinyNext(0, 1.4f), "高さ 0 は tiny でない");

        // 月送り（‹ ›・年の境・31日→2月・日付が変わったら今月）
        LocalDate dec31 = LocalDate.of(2026, 12, 31), jan31 = LocalDate.of(2027, 1, 31);
        eq(java.time.YearMonth.of(2027, 1), Month.step(dec31, null, 1), "12月の › は次の年の1月");
        eq(java.time.YearMonth.of(2026, 12), Month.step(jan31, null, -1), "1月の ‹ は前の年の12月");
        eq(java.time.YearMonth.of(2027, 2), Month.step(jan31, null, 1), "1/31 の › は2月（31日が無くても）");
        String sv = Month.saveView(java.time.YearMonth.of(2027, 2), jan31);
        eq(java.time.YearMonth.of(2027, 2), Month.view(jan31, sv), "同じ日のうちは選んだ月");
        eq(java.time.YearMonth.of(2027, 3), Month.step(jan31, sv, 1), "続けて › で3月");
        eq(java.time.YearMonth.of(2027, 1), Month.step(jan31, sv, 0), "今月に戻る");
        eq(java.time.YearMonth.of(2027, 2), Month.view(LocalDate.of(2027, 2, 1), sv), "次の日は今月（2月）に戻る");
        eq(java.time.YearMonth.of(2027, 1), Month.view(jan31, "こわれた"), "読めない控えは今月");
        eq(java.time.YearMonth.of(2027, 1), Month.view(jan31, null), "控えが無ければ今月");
        LocalDate[] feb = Month.range(java.time.YearMonth.of(2027, 2));
        eq(LocalDate.of(2027, 1, 31), feb[0], "2027年2月の升目は 1/31（日）から");
        eq(true, java.time.temporal.ChronoUnit.DAYS.between(feb[0], feb[1]) + 1 <= 62, "読む日数は口の上限 62 の内");
        LocalDate[] nov = Month.range(java.time.YearMonth.of(2026, 11));      // 11/1 が日曜＝月曜始まりは 10/26 から
        eq(LocalDate.of(2026, 10, 26), nov[0], "月曜始まりの升目も含む");
        eq(LocalDate.of(2026, 12, 12), nov[1], "日曜始まりの升目の終わり");

        // 月曜始まり（設定）
        eq(LocalDate.of(2026, 9, 28), Plan.gridStart(2026, 10, true), "10月の月曜始まりは 9/28 から");
        eq(LocalDate.of(2026, 10, 26), Plan.gridStart(2026, 11, true), "11/1 が日曜なら月曜始まりは前の週から");
        eq(6, Month.weeks(2026, 11, true), "11月の月曜始まりは6週");
        eq(5, Month.weeks(2026, 11, false), "11月の日曜始まりは5週");
        eq(5, Month.weeks(2027, 2, false), "2027年2月（月曜始まりの月）の日曜始まりは5週");
        eq(4, Month.weeks(2027, 2, true), "2027年2月の月曜始まりは4週");

        // 設定の控え（保存→読み出し・古い版・壊れた控え）
        Opts o = new Opts();
        o.trans = 35; o.font = 85; o.monday = true; o.rokuyo = true; o.holiday = false; o.hidden.add("p2"); o.hidden.add("p1");
        Opts o2 = Opts.load(o.save());
        eq(o.save(), o2.save(), "保存して読むと同じ " + o.save());
        eq(true, o2.hidden.contains("p2") && o2.hidden.size() == 2, "外した人");
        eq(0.85f, o2.scale(), "字の倍率");
        Opts d0 = Opts.load(null);
        eq(0, d0.trans, "既定は不透明");
        eq(100, d0.font, "既定はふつう");
        eq(255, d0.bgAlpha(), "不透明は 255");
        eq(128, Opts.load("t=50").bgAlpha(), "半分は 128");
        eq(Opts.TRANS_MAX, Opts.load("t=999").trans, "透けすぎは上限まで");
        eq(Opts.FONT_MIN, Opts.load("f=10").font, "小さすぎは下限まで");
        eq(100, Opts.load("f=abc;t=;zz").font, "壊れた控えは既定");
        // 升目の字・頭の字（1.5）: 既定は 100・1.4.3 までの控え（g・k が無い）は字の大きさと同じ＝今の見た目のまま
        eq(100, d0.cellFont, "升目の字の既定は 100%");
        eq(100, d0.headFont, "頭の字の既定は 100%");
        eq(true, new Opts().cellFont == 100 && new Opts().headFont == 100, "新しく置いたウィジェットも 100%");
        Opts old = Opts.load("t=0;f=85;m=0;r=0;h=1;x=");
        eq(85, old.cellFont, "1.4.3 の控え（字 85%）は升目も 85%（今の見た目のまま）");
        eq(85, old.headFont, "1.4.3 の控え（字 85%）は頭も 85%");
        eq(100, Opts.load("t=0;m=0").cellFont, "字の大きさも無い古い控えは 100%");
        Opts sep = Opts.load("f=85;g=120;k=75");
        eq(true, sep.font == 85 && sep.cellFont == 120 && sep.headFont == 75, "3つは別々に読む");
        eq(1.2f, sep.cellScale(), "升目の字の倍率");
        eq(0.75f, sep.headScale(), "頭の字の倍率");
        eq(sep.save(), Opts.load(sep.save()).save(), "保存して読むと同じ（升目・頭）");
        sep.font = 140;
        eq(true, Opts.load(sep.save()).cellFont == 120 && Opts.load(sep.save()).headFont == 75, "予定の字を変えても升目・頭の値は変わらない");
        eq(Opts.FONT_MAX, Opts.load("g=999").cellFont, "升目の字の上限");
        eq(Opts.FONT_MIN, Opts.load("k=1").headFont, "頭の字の下限");
        eq(100, Opts.load("g=abc").cellFont, "壊れた升目の字は既定（字の大きさと同じ）");

        // 誰の予定を出すか
        java.util.Set<String> hideP2 = new java.util.HashSet<>(java.util.List.of("p2"));
        eq("[BAND:旅行, LINE:夕飯 \"外\"。]", Month.items(f.only(hideP2), t, 3).toString(), "ひなたを外す（2人の予定は残る）");
        eq("[LINE:ゴミ]", Month.items(f.only(hideP2), LocalDate.of(2026, 11, 2), 3).toString(), "誕生日も外れる・人の無い予定は残る");
        eq(f, f.only(new java.util.HashSet<>()), "外す人がいなければそのまま");
        Feed rk = Feed.parse("{\"today\":\"2026-10-30\",\"members\":[],\"events\":[],\"rokuyo\":{\"2026-10-30\":\"大安\"}}");
        eq("大安", rk.rokuyo.get(t), "六曜を読む");
        eq(0, f.rokuyo.size(), "六曜が無い写しでも読める");

        eq(true, Month.narrowList(150), "一覧 2x2 は細い形");
        eq(false, Month.narrowList(250), "一覧 4x3 は今の形");
        eq(false, Month.narrowList(0), "大きさが分からない時は今の形");
        eq(true, Month.shortNext(40), "次の予定 2x1 は題1行");
        eq(false, Month.shortNext(110), "次の予定 2x2 は今の形");
        eq(true, Month.tinyNext(40) && !Month.tinyNext(56), "とても低い時だけ1行");

        // 色
        eq(Colors.WHITE, Colors.textOn("#c05a38"), "朱は白い字");
        eq(Colors.WHITE, Colors.textOn("#2f6db5"), "青は白い字");
        eq(Colors.DARK, Colors.textOn("#f2c94c"), "黄は濃い字");
        eq(Colors.DARK, Colors.textOn("#7fd3f0"), "水色は濃い字");
        eq(0xFFC05A38, Colors.argb("#c05a38"), "色の数");
        eq(Colors.argb(Plan.ACCENT), Colors.argb("red"), "読めない色は朱");

        // 読めた範囲（from〜to）の外の日（1.4.2）: 「予定はありません」と出さず「読めていません」
        Feed part = Feed.parse(FEED.replace("{\"today\":\"2026-10-30\",", "{\"today\":\"2026-10-30\",\"from\":\"2026-10-30\",\"to\":\"2026-11-01\","));
        eq(true, part.covers(LocalDate.of(2026, 11, 1)), "範囲の終わりの日は読めている");
        eq(false, part.covers(LocalDate.of(2026, 11, 2)), "範囲の次の日は読めていない");
        eq(false, part.covers(LocalDate.of(2026, 10, 29)), "範囲の前の日も読めていない");
        eq(true, f.covers(LocalDate.of(2030, 1, 1)), "from・to の無い古い答えは全部読めた扱い");
        List<Plan.Day> pd = Plan.days(part, t, 7, false);
        eq(7, pd.size(), "範囲の外の日は飛ばさず出す（10/30〜11/1＋読めていない4日）");
        eq(false, pd.get(2).unread, "11/1 は読めている");
        eq(true, pd.get(3).unread, "11/2 は読めていない");
        eq(0, pd.get(3).events.size(), "読めていない日に予定を並べない（誕生日・ゴミがあっても）");
        eq(true, Plan.days(part, LocalDate.of(2026, 11, 5), 1, true).get(0).unread, "今日だけの形でも読めていない印");
        eq(true, Plan.on(part, LocalDate.of(2026, 11, 2)).isEmpty(), "読めていない日の予定は無し");
        eq(true, Plan.dots(part, LocalDate.of(2026, 11, 3), 3).isEmpty(), "月の暦の点も出さない");
        eq(true, Month.items(part, LocalDate.of(2026, 11, 2), 4).isEmpty(), "月の暦の題も出さない");
        eq(false, Month.items(part, t, 4).isEmpty(), "読めている日は今どおり");
        eq(null, Plan.next(part, LocalDate.of(2026, 11, 2), LocalTime.of(6, 0), 14), "次の予定は読めていない日から拾わない");
        eq("旅行", Plan.next(part, t, LocalTime.of(23, 0), 14).title, "読めている日は今どおり");
        Feed none = Feed.unread(t);
        eq(false, none.covers(t), "まだ読めていない月は全部読めていない");
        eq(true, Plan.days(none, t, 1, true).get(0).unread, "まだ読めていない月の日");

        // ---- むす日（頁が渡す写し・端末の今で描く）で足した所

        // 自分だけの予定（ウィジェットの設定で出し入れできる）
        Feed pv2 = Feed.parse("{\"today\":\"2026-10-30\",\"members\":[],\"events\":["
                + "{\"id\":\"9\",\"date\":\"2026-10-30\",\"end_date\":\"2026-10-30\",\"title\":\"病院\",\"members\":[],\"private\":true},"
                + "{\"id\":\"10\",\"date\":\"2026-10-30\",\"end_date\":\"2026-10-30\",\"title\":\"買い物\",\"members\":[]}]}");
        eq(true, pv2.events.get(0).priv && !pv2.events.get(1).priv, "自分だけの印");
        eq(2, pv2.only(new java.util.HashSet<>(), true).events.size(), "出す設定なら両方");
        eq(pv2, pv2.only(new java.util.HashSet<>(), true), "出す設定・外す人なしならそのまま");
        Feed pv3 = pv2.only(new java.util.HashSet<>(), false);
        eq(1, pv3.events.size(), "出さない設定なら自分だけの予定が消える");
        eq("買い物", pv3.events.get(0).title, "みんなの予定は残る");
        eq(1, pv2.only(new java.util.HashSet<>(java.util.List.of("p9")), false).events.size(), "人を外す設定と一緒でも");
        Opts po = new Opts();
        eq(true, po.showPrivate, "自分だけの予定は既定で出す");
        po.showPrivate = false;
        eq(false, Opts.load(po.save()).showPrivate, "保存して読むと同じ（出さない）");
        eq(true, Opts.load("t=10;f=100").showPrivate, "この欄が無い控えは出す");
        eq(true, Opts.load("p=abc").showPrivate, "壊れた値は出す");

        // 前の版の頁（写しを持たない）が渡す「今から先の5件」から作る簡易の写し（端末の時間帯で日付と時刻を決める）
        java.time.ZoneId jst = java.time.ZoneId.of("Asia/Tokyo");
        String items = "[{\"title\":\"現場\",\"start\":\"2026-12-21T01:30:00.000Z\",\"by\":\"\"},"
                + "{\"title\":\"終日の物\",\"start\":\"2026-12-27T15:00:00Z\"},{\"title\":\"壊れた\",\"start\":\"x\"},{\"by\":\"題なし\"}]";
        Feed li = Feed.fromItems(items, LocalDate.of(2026, 12, 20), jst);
        eq(2, li.events.size(), "読めない物は飛ばす");
        eq(LocalDate.of(2026, 12, 21), li.events.get(0).date, "日本の日付");
        eq("10:30", li.events.get(0).startTime, "日本の時刻");
        eq(true, li.events.get(1).allDay() && LocalDate.of(2026, 12, 28).equals(li.events.get(1).date), "00:00 ちょうどは終日");
        eq(LocalDate.of(2026, 12, 20), li.from, "範囲は今日から");
        eq(LocalDate.of(2026, 12, 28), li.to, "最後の予定の日まで");
        eq(true, li.covers(LocalDate.of(2026, 12, 25)) && !li.covers(LocalDate.of(2026, 12, 29)) && !li.covers(LocalDate.of(2026, 12, 19)), "範囲の外は読めていない");
        Feed ny = Feed.fromItems(items, LocalDate.of(2026, 12, 20), java.time.ZoneId.of("America/New_York"));
        eq(LocalDate.of(2026, 12, 20), ny.events.get(0).date, "端末の時間帯が違えば日付も違う（現地の 20:30）");
        eq("20:30", ny.events.get(0).startTime, "現地の時刻");
        threw = false;
        try { Feed.fromItems("{\"a\":1}", LocalDate.of(2026, 12, 20), jst); } catch (IllegalArgumentException ex) { threw = true; }
        eq(true, threw, "配列でなければ断る");

        // 描き直しの境目は端末の今で見る（写しの today ではない）
        java.time.ZoneId tz = java.time.ZoneId.of("Asia/Tokyo");
        java.time.ZonedDateTime n10 = java.time.ZonedDateTime.of(2026, 10, 30, 10, 0, 0, 0, tz);
        long at10 = n10.toInstant().toEpochMilli();
        eq(at10 + 30 * 60_000L + Plan.LATE_MS, Plan.nextBoundary(f, n10), "歯医者（〜10:30）の最中＝終わる時");
        eq(java.time.ZonedDateTime.of(2026, 10, 30, 18, 0, 0, 0, tz).toInstant().toEpochMilli() + Plan.LATE_MS,
                Plan.nextBoundary(f, n10.withHour(11)), "終わった後は夕飯の始まり（18:00）");
        eq(java.time.ZonedDateTime.of(2026, 10, 31, 0, 0, 0, 0, tz).toInstant().toEpochMilli() + Plan.LATE_MS,
                Plan.nextBoundary(f, n10.withHour(19)), "今日の時刻つきが全部済んだら翌日の 0 時（終日・誕生日は境目にしない）");
        eq(java.time.ZonedDateTime.of(2026, 10, 31, 0, 0, 0, 0, tz).toInstant().toEpochMilli() + Plan.LATE_MS,
                Plan.nextBoundary(null, n10), "写しが無ければ翌日の 0 時");
        java.time.ZonedDateTime n2 = java.time.ZonedDateTime.of(2026, 11, 2, 6, 0, 0, 0, tz);     // 写しの today（10/30）から 3 日後
        eq(java.time.ZonedDateTime.of(2026, 11, 2, 7, 30, 0, 0, tz).toInstant().toEpochMilli() + Plan.LATE_MS, Plan.nextBoundary(f, n2),
                "写しを読んだ日でなく端末の今の日付で見る（11/2 のごみ 7:30）");
        java.time.ZonedDateTime ny8 = java.time.ZonedDateTime.of(2026, 10, 30, 8, 0, 0, 0, java.time.ZoneId.of("America/New_York"));
        eq(java.time.ZonedDateTime.of(2026, 10, 31, 0, 0, 0, 0, java.time.ZoneId.of("America/New_York")).toInstant().toEpochMilli() + Plan.LATE_MS,
                Plan.nextBoundary(null, ny8), "時間帯が違えばその土地の 0 時");
        eq(LocalDate.now(Plan.zone()), Plan.today(), "今日は端末の時間帯の今日");

        // 月送りは写しの範囲の中の月だけ
        Feed partM = Feed.parse(FEED.replace("{\"today\":\"2026-10-30\",", "{\"today\":\"2026-10-30\",\"from\":\"2026-10-01\",\"to\":\"2027-01-31\","));
        eq(true, Month.reachable(partM, java.time.YearMonth.of(2026, 10)) && Month.reachable(partM, java.time.YearMonth.of(2027, 1)), "範囲の中の月");
        eq(false, Month.reachable(partM, java.time.YearMonth.of(2027, 2)) || Month.reachable(partM, java.time.YearMonth.of(2026, 9)), "範囲の外の月へは送らない");
        eq(true, Month.reachable(partM, java.time.YearMonth.of(2027, 1)), "月の終わりだけ範囲にあれば行ける");
        eq(false, Month.reachable(null, java.time.YearMonth.of(2026, 10)), "写しがまだ無ければ送らない");

        // 橋で来た連絡の type は先頭だけ見る（大きな写しを主スレッドで JSON に読まない）
        eq("widget", Msg.typeOf("{\"type\":\"widget\",\"v\":2,\"items\":[]}"), "widget");
        eq("alarms", Msg.typeOf(" { \"type\" : \"alarms\", \"items\":[]}"), "空白があっても先頭の type");
        eq("send", Msg.typeOf("{\"type\":\"send\",\"reqId\":\"r1\"}"), "send");
        StringBuilder bigMsg = new StringBuilder("{\"type\":\"widget\",\"feed\":{\"events\":[");
        for (int i = 0; i < 20000; i++) bigMsg.append(i > 0 ? "," : "").append("{\"id\":\"").append(i).append("\"}");
        eq("widget", Msg.typeOf(bigMsg.append("]}}").toString()), "大きな写しでも先頭だけで分かる");
        eq("ping", Msg.typeOf("{\"reqId\":\"p1\",\"type\":\"ping\"}"), "type が先頭に無い短い連絡は全体を読む");
        StringBuilder bigLate = new StringBuilder("{\"items\":[");
        for (int i = 0; i < 20000; i++) bigLate.append(i > 0 ? "," : "").append("{\"id\":\"").append(i).append("\"}");
        eq("", Msg.typeOf(bigLate.append("],\"type\":\"widget\"}").toString()), "type が先頭に無い大きな連絡は読まずに空（送る頼み側）");
        eq("", Msg.typeOf("壊れた"), "壊れた連絡は空");
        eq("", Msg.typeOf(null), "null は空");

        // 押した日を開く（ウィジェット → Main → 頁）: 日付は厳密に読み、開く住所は起動の URL から作り直す
        eq(LocalDate.of(2026, 12, 21), DayLink.parse("2026-12-21"), "DayLink: 日付");
        for (String bad : new String[]{null, "", "2026-1-1", "20261221", "2026-12-21x", " 2026-12-21", "2026-12-2", "2026-02-29", "2026-13-01", "2026-12-32",
                "1969-12-31", "2101-01-01", "9999-01-01", "\uff12\uff10\uff12\uff16-12-21", "2026/12/21", "abcd-ef-gh"})
            eq(null, DayLink.parse(bad), "DayLink: 読めない値は null " + bad);
        eq(LocalDate.of(2028, 2, 29), DayLink.parse("2028-02-29"), "DayLink: うるう日");
        eq("https://example.com/?d=2026-12-21", DayLink.url("https://example.com/", LocalDate.of(2026, 12, 21)), "DayLink: 住所に日を付ける");
        eq("https://example.com/a/?x=1&d=2026-12-21", DayLink.url("https://example.com/a/?x=1", LocalDate.of(2026, 12, 21)), "DayLink: 問い合わせがあれば & で足す");
        eq("https://example.com/?d=2026-12-21", DayLink.url("https://example.com/#top", LocalDate.of(2026, 12, 21)), "DayLink: # 以降は付けない");
        eq(LocalDate.of(2026, 12, 21), DayLink.dayOf("https://example.com/?d=2026-12-21"), "DayLink: 住所から日付");
        eq(LocalDate.of(2026, 12, 21), DayLink.dayOf("https://example.com/?x=1&d=2026-12-21&y=2"), "DayLink: ほかの値があっても読む");
        eq(LocalDate.of(2026, 12, 21), DayLink.dayOf("https://example.com/?d=2026-12-21&d=2026-12-22"), "DayLink: 最初の d");
        eq(null, DayLink.dayOf("https://example.com/"), "DayLink: 問い合わせが無ければ null");
        eq(null, DayLink.dayOf("https://example.com/?d=abc"), "DayLink: 壊れた値は null");
        eq(null, DayLink.dayOf("https://example.com/?dd=2026-12-21"), "DayLink: d で始まる別の名前は読まない");
        eq(null, DayLink.dayOf("https://example.com/?x=1#d=2026-12-21"), "DayLink: # の後ろは読まない");
        eq(null, DayLink.dayOf("not a uri ?d=2026-12-21"), "DayLink: 住所でない物は null");
        eq(null, DayLink.dayOf(null), "DayLink: null は null");
        eq(null, DayLink.dayOf("https://example.com/?d=2026-12-21" + "a".repeat(3000)), "DayLink: 長すぎる住所は読まない");
        eq("https://example.com/?d=2026-12-21", DayLink.target("https://example.com/", "https://evil.example/x?d=2026-12-21"),
                "DayLink: 開く住所は起動の URL から作り直す（渡された住所の host・道は使わない）");
        eq("https://example.com/", DayLink.target("https://example.com/", "https://evil.example/x?d=abc"), "DayLink: 壊れた日は起動の URL のまま");
        eq("https://example.com/", DayLink.target("https://example.com/", null), "DayLink: 住所が無ければ起動の URL のまま");

        backupRule();

        if (a.length > 0) {
            udColors(a[0]);
            manifest(a[0]);
            api30(a[0]);
            launchFlow(a[0]);
            asyncDraw(a[0]);
            backupRules(a[0]);
            backupFlow(a[0]);
        }

        System.out.println((bad == 0 ? "OK " : "NG ") + (n - bad) + "/" + n);
        if (bad > 0) System.exit(1);
    }
    /** ウィジェットの色の表（values・values-night の colors.xml）の役の色が android-common の Tokens.UD と同じ（写しがずれない）。
     *  レイアウトが読む名前（w_accent_text・w_bad_text）もある。前後の月（w_other）はアプリの決まりの色＝見ない。
     *  土・日祝（w_sat・w_sun）も Tokens.UD の sat・sun と同じか（頁の ud.css の --sat・--sun と同じ値）。 */
    static void udColors(String root) {
        String[] names = {"w_bg", "w_panel", "w_line", "w_fg", "w_muted", "w_accent", "w_accent_text", "w_bad_text", "w_sat", "w_sun"};
        for (int dark = 0; dark < 2; dark++) {
            io.github.kobaaiapps.style.Tokens.Colors c = dark == 1 ? io.github.kobaaiapps.style.Tokens.UD.dark : io.github.kobaaiapps.style.Tokens.UD.light;
            int[] want = {c.bg, c.card, c.line, c.fg, c.muted, c.accent, c.accentText, c.badText, c.sat, c.sun};
            String dir = dark == 1 ? "values-night" : "values", w = dark == 1 ? "暗い" : "明るい";
            try {
                org.w3c.dom.NodeList cs = xml(new java.io.File(root, "app/src/main/res/" + dir + "/colors.xml")).getElementsByTagName("color");
                java.util.Map<String, Integer> got = new java.util.HashMap<>();
                for (int k = 0; k < cs.getLength(); k++) {
                    org.w3c.dom.Element e = (org.w3c.dom.Element) cs.item(k);
                    got.put(e.getAttribute("name"), 0xFF000000 | (int) (Long.parseLong(e.getTextContent().trim().substring(1), 16) & 0xFFFFFF));
                }
                for (int i = 0; i < names.length; i++)
                    eq(String.format("#%06x", want[i] & 0xFFFFFF), got.containsKey(names[i]) ? String.format("#%06x", got.get(names[i]) & 0xFFFFFF) : null,
                            w + "画面の " + names[i] + " が Tokens.UD と同じ");
                // 予定表の決まりの色（土・日祝）は地の上で読める（字 4.5 以上・前後の月 w_other はわざと薄い＝見ない）。
                // 1.7.1（11/11）: 明るい日祝の赤も 4.5 以上（#d0402f の 4.11 → #c0392b の 4.74）
                eq(true, io.github.kobaaiapps.style.Tokens.contrast(got.get("w_sat"), c.bg) >= 4.5, w + ": 土の青と地 4.5 以上");
                eq(true, io.github.kobaaiapps.style.Tokens.contrast(got.get("w_sun"), c.bg) >= 4.5, w + ": 日祝の赤と地 4.5 以上");
            } catch (Exception ex) {
                eq("読める", String.valueOf(ex), dir + "/colors.xml");
            }
        }
    }

    static org.w3c.dom.Document xml(java.io.File f) throws Exception {
        javax.xml.parsers.DocumentBuilderFactory b = javax.xml.parsers.DocumentBuilderFactory.newInstance();
        b.setNamespaceAware(true);
        return b.newDocumentBuilder().parse(f);
    }

    /** 除く物（domain・path）が el の直下にあるか。 */
    static boolean excludes(org.w3c.dom.Element el, String domain, String path) {
        org.w3c.dom.NodeList ex = el.getElementsByTagName("exclude");
        for (int i = 0; i < ex.getLength(); i++) {
            org.w3c.dom.Element e = (org.w3c.dom.Element) ex.item(i);
            if (domain.equals(e.getAttribute("domain")) && path.equals(e.getAttribute("path"))) return true;
        }
        return false;
    }

    static final String PKG = "io.github.kobaaiapps.musubi";

    static String read(String root, String rel) throws java.io.IOException {
        return new String(java.nio.file.Files.readAllBytes(new java.io.File(root, rel).toPath()), java.nio.charset.StandardCharsets.UTF_8);
    }

    /** 自動バックアップの判定（core/BackupRule）: 件数が大きく減った・読み返しの照らし・再試行の上限・固まった書き込みの時間切れ。 */
    static void backupRule() {
        eq(false, BackupRule.shrunk(0, 1), "BackupRule: 前の件数が分からなければ通す");
        eq(false, BackupRule.shrunk(4, 2), "BackupRule: 半分ちょうどは通す");
        eq(true, BackupRule.shrunk(4, 1), "BackupRule: 半分未満は止める");
        eq(true, BackupRule.shrunk(5, 2), "BackupRule: 奇数の半分未満");
        eq(false, BackupRule.shrunk(5, 3), "BackupRule: 奇数の半分以上");

        long r0 = BackupRule.retryDelayMs(0), r1 = BackupRule.retryDelayMs(1), r2 = BackupRule.retryDelayMs(2);
        eq(true, r0 > 0 && r1 > r0 && r2 > r1, "BackupRule: 再試行は間をあけて延ばす");
        eq(0L, BackupRule.retryDelayMs(3), "BackupRule: 3 回で打ち切る");

        byte[] want = "0123456789".getBytes(java.nio.charset.StandardCharsets.UTF_8);
        String[][] reads = {{"0123456789", "true"}, {"01234", "false"}, {"0123456789xx", "false"}, {"012345678X", "false"}, {"", "false"}};
        for (String[] c : reads) {
            try {
                eq(Boolean.valueOf(c[1]), BackupRule.sameContent(want, new java.io.ByteArrayInputStream(c[0].getBytes(java.nio.charset.StandardCharsets.UTF_8))),
                        "BackupRule: 読み返し " + c[0]);
            } catch (java.io.IOException ex) {
                eq("読める", String.valueOf(ex), "sameContent");
            }
        }

        final boolean[] ran = {false};
        try {
            BackupRule.withTimeout(live -> { ran[0] = live.getAsBoolean(); }, 2000, () -> { ran[0] = false; });
        } catch (Exception ex) {
            eq("通る", String.valueOf(ex), "withTimeout");
        }
        eq(true, ran[0], "BackupRule: 時間内の仕事は走る");
        String thrown = "";
        try {
            BackupRule.withTimeout(live -> { throw new java.io.IOException("x"); }, 2000, () -> { });
        } catch (Exception ex) {
            thrown = ex.getClass().getSimpleName();
        }
        eq("IOException", thrown, "BackupRule: 仕事の失敗はそのまま返す");
        java.util.concurrent.CountDownLatch never = new java.util.concurrent.CountDownLatch(1), lateDone = new java.util.concurrent.CountDownLatch(1);
        final boolean[] wroteLate = {true};
        thrown = "";
        try {
            // 中断を聞かない固まり方でも、待つ側は戻る
            BackupRule.withTimeout(live -> {
                while (true) {
                    try { never.await(); break; } catch (InterruptedException ignored) { /* 聞かない */ }
                }
                wroteLate[0] = live.getAsBoolean();
            }, 200, lateDone::countDown);
        } catch (Exception ex) {
            thrown = ex.getClass().getSimpleName();
        }
        eq("TimeoutException", thrown, "BackupRule: 固まった仕事は時間切れ");
        eq(1L, lateDone.getCount(), "BackupRule: 固まっている間は、終わった知らせを出さない");
        never.countDown();
        boolean told = false;
        try { told = lateDone.await(2, java.util.concurrent.TimeUnit.SECONDS); } catch (InterruptedException ex) { /* 下の eq で落ちる */ }
        eq(true, told, "BackupRule: 固まった仕事が後で動いたら知らせる");
        eq(false, wroteLate[0], "BackupRule: 後で動いた仕事には、もう書かないよう伝わる");
    }

    /** 自動バックアップのアプリ側の決まり（Android の部品を使う所は、書き方で確かめる）。 */
    static void backupFlow(String root) {
        String dir = "app/src/main/java/" + PKG.replace('.', '/') + "/";
        try {
            String bk = read(root, dir + "Backup.java"), pick = read(root, dir + "BackupPick.java");
            eq(true, bk.contains(".put(\"count\"") && bk.contains(".put(\"hash\""), "Backup: 件数とハッシュを backup-state で返す");
            eq(true, bk.contains("optBoolean(\"auto\"") && bk.contains("BackupRule.shrunk("), "Backup: 自動の書き込みは、半分未満ならアプリでも書かない");
            eq(true, bk.contains("BackupRule.sameContent("), "Backup: 書いた後に読み返して照らす");
            eq(true, bk.contains("BackupRule.withTimeout("), "Backup: 書き込みに時間切れ");
            eq(true, bk.contains("BackupRule.retryDelayMs("), "Backup: 失敗したら間をあけて再試行");
            eq(true, pick.indexOf("isHierarchical()") >= 0 && pick.indexOf("isHierarchical()") < pick.indexOf("getQueryParameter("),
                    "BackupPick: 階層の無い住所は読まずに閉じる（落ちない）");
        } catch (java.io.IOException ex) {
            eq("読める", String.valueOf(ex), "backupFlow");
        }
    }

    /** 機種変更の写し: 予定表の写し（feed.json・items.json）とウィジェットの設定・前の版の控えを、Google の写しにも機種変更の写しにも入れない
     *  （自分だけの予定の題が入る）。除く名前が Store の保存の名前と同じか。 */
    static void backupRules(String root) {
        String ns = "http://schemas.android.com/apk/res/android";
        java.io.File res = new java.io.File(root, "app/src/main/res/xml");
        try {
            org.w3c.dom.Element app = (org.w3c.dom.Element) xml(new java.io.File(root, "app/src/main/AndroidManifest.xml"))
                    .getElementsByTagName("application").item(0);
            eq("@xml/backup_rules", app.getAttributeNS(ns, "dataExtractionRules"), "manifest: 12 以上の写しの決まり");
            eq("@xml/backup_old", app.getAttributeNS(ns, "fullBackupContent"), "manifest: 11 以下の写しの決まり");
            org.w3c.dom.Document r = xml(new java.io.File(res, "backup_rules.xml"));
            eq("data-extraction-rules", r.getDocumentElement().getTagName(), "12 以上の決まりの形");
            org.w3c.dom.Document o = xml(new java.io.File(res, "backup_old.xml"));
            eq("full-backup-content", o.getDocumentElement().getTagName(), "11 以下の決まりの形");
            java.util.List<org.w3c.dom.Element> parts = new java.util.ArrayList<>();
            for (String part : new String[]{"cloud-backup", "device-transfer"}) {
                org.w3c.dom.NodeList l = r.getElementsByTagName(part);
                eq(1, l.getLength(), part + " がある");
                parts.add((org.w3c.dom.Element) l.item(0));
            }
            parts.add(o.getDocumentElement());
            String store = read(root, "app/src/main/java/" + PKG.replace('.', '/') + "/Store.java");
            String alarms = read(root, "app/src/main/java/" + PKG.replace('.', '/') + "/Alarms.java");
            for (org.w3c.dom.Element el : parts) {
                for (String f : new String[]{"feed.json", "items.json"}) {
                    eq(true, excludes(el, "file", f), el.getTagName() + ": " + f + " を除く");
                    eq(true, store.contains("\"" + f + "\""), "除く " + f + " が Store の保存の名前と同じ");
                }
                for (String p : new String[]{"widget_opts.xml", "widget.xml"}) {
                    eq(true, excludes(el, "sharedpref", p), el.getTagName() + ": " + p + " を除く");
                    eq(true, store.contains("\"" + p.substring(0, p.length() - 4) + "\""), "除く " + p + " が Store の保存の名前と同じ");
                }
                // リマインダーの一覧（予定の題が入る）も除く。名前は Alarms の保存の名前と同じ
                eq(true, excludes(el, "sharedpref", "alarms.xml"), el.getTagName() + ": alarms.xml を除く");
                eq(true, alarms.contains("PREFS = \"alarms\""), "除く alarms.xml が Alarms の保存の名前と同じ");
            }
        } catch (Exception ex) {
            eq("読める", String.valueOf(ex), "写しの決まりの xml");
        }
    }

    /** manifest とウィジェットの定義: 置いてある物を消さない（NextWidget のクラス名）・受け口の宣言・Android 11 で置ける形。 */
    static void manifest(String root) {
        String ns = "http://schemas.android.com/apk/res/android";
        try {
            org.w3c.dom.Document m = xml(new java.io.File(root, "app/src/main/AndroidManifest.xml"));
            java.util.Map<String, org.w3c.dom.Element> recv = new java.util.HashMap<>();
            org.w3c.dom.NodeList rs = m.getElementsByTagName("receiver");
            for (int k = 0; k < rs.getLength(); k++) recv.put(((org.w3c.dom.Element) rs.item(k)).getAttributeNS(ns, "name"), (org.w3c.dom.Element) rs.item(k));
            for (String w : new String[]{".NextWidget", ".WList", ".WToday", ".WMonth"}) {
                eq(true, recv.containsKey(w), "ウィジェットの受け口 " + w + "（前の版の NextWidget は名前を変えない）");
                if (recv.containsKey(w)) eq("false", recv.get(w).getAttributeNS(ns, "exported"), w + " はよそから開けない");
            }
            for (String w : new String[]{".Tick", ".MonthStep"}) eq(true, recv.containsKey(w), "受け口 " + w);
            java.util.Set<String> tickActions = new java.util.HashSet<>();
            org.w3c.dom.NodeList acts = recv.get(".Tick").getElementsByTagName("action");
            for (int k = 0; k < acts.getLength(); k++) tickActions.add(((org.w3c.dom.Element) acts.item(k)).getAttributeNS(ns, "name"));
            eq(false, tickActions.contains("android.intent.action.DATE_CHANGED"), "日付が変わった知らせは Android 8 以降の受け手に届かない＝頼らない（翌日の 0 時の予約で受ける）");
            eq(true, tickActions.contains("android.intent.action.TIMEZONE_CHANGED") && tickActions.contains("android.intent.action.TIME_SET"), "時間帯・時刻の変更は受ける");
            org.w3c.dom.NodeList ss = m.getElementsByTagName("service");
            String perm = null;
            for (int k = 0; k < ss.getLength(); k++) {
                org.w3c.dom.Element e = (org.w3c.dom.Element) ss.item(k);
                if (".ListService".equals(e.getAttributeNS(ns, "name"))) perm = e.getAttributeNS(ns, "permission");
            }
            eq("android.permission.BIND_REMOTEVIEWS", perm, "一覧の行の受け口はホーム画面（システム）だけが束縛できる");
            boolean cfg = false;
            org.w3c.dom.NodeList as = m.getElementsByTagName("activity");
            for (int k = 0; k < as.getLength(); k++) {
                org.w3c.dom.Element e = (org.w3c.dom.Element) as.item(k);
                if (".WSet".equals(e.getAttributeNS(ns, "name"))) cfg = "true".equals(e.getAttributeNS(ns, "exported"));
            }
            eq(true, cfg, "設定の画面はホーム画面から開ける");
            eq(true, new java.io.File(root, "app/src/main/java/" + PKG.replace('.', '/') + "/NextWidget.java").isFile(), "NextWidget のクラスがある");
            // ウィジェットの定義: xml（Android 11 以上）には 31 以上だけの物を書かず、xml-v31 に足す。どちらも設定の画面を指す
            String[] defs = {"next_widget_info.xml", "w_list.xml", "w_today.xml", "w_month.xml"};
            String[] only31 = {"targetCellWidth", "targetCellHeight", "description", "previewLayout"};
            for (String d : defs) {
                org.w3c.dom.Element a = xml(new java.io.File(root, "app/src/main/res/xml/" + d)).getDocumentElement();
                org.w3c.dom.Element b = xml(new java.io.File(root, "app/src/main/res/xml-v31/" + d)).getDocumentElement();
                for (String x : only31) {
                    eq(false, a.hasAttributeNS(ns, x), "xml/" + d + " に 31 以上だけの " + x + " を書かない");
                    eq(true, b.hasAttributeNS(ns, x) == !"previewLayout".equals(x), "xml-v31/" + d + " の " + x);
                }
                // ウィジェットを選ぶ時の見本の絵（Android 11 は previewImage だけ・12 以上も同じ絵＝previewLayout は使わない）。絵は test/preview/make-previews.sh で撮る
                String pv = "@drawable/pv_" + (d.startsWith("next") ? "next" : d.substring(2, d.length() - 4));
                eq(pv, a.getAttributeNS(ns, "previewImage"), d + ": 見本の絵（Android 11）");
                eq(pv, b.getAttributeNS(ns, "previewImage"), d + ": 見本の絵（Android 12 以上）");
                eq(PKG + ".WSet", a.getAttributeNS(ns, "configure"), d + ": 置いた直後の設定の画面（Android 11）");
                eq(PKG + ".WSet", b.getAttributeNS(ns, "configure"), d + ": 設定の画面（Android 12 以上）");
                eq(true, a.getAttributeNS(ns, "widgetFeatures").contains("reconfigurable") && !a.getAttributeNS(ns, "widgetFeatures").contains("configuration_optional"),
                        d + ": Android 11 は置いた直後に設定の画面が開く（configuration_optional は 31 以上）");
                eq(true, b.getAttributeNS(ns, "widgetFeatures").contains("configuration_optional"), d + ": Android 12 以上は置く時は設定の画面を出さない");
                eq(a.getAttributeNS(ns, "minWidth") + "x" + a.getAttributeNS(ns, "minHeight"), b.getAttributeNS(ns, "minWidth") + "x" + b.getAttributeNS(ns, "minHeight"),
                        d + ": 大きさは 11 と 12 以上でそろえる");
            }
        } catch (Exception ex) {
            eq("読める", String.valueOf(ex), "manifest・ウィジェットの定義");
        }
    }

    /** 描き直しは受け口で goAsync して裏の thread（主 thread で月の絵を描かない）・予約は setWindow（境目どおり・API 19 から＝minSdk 30 で使える）。 */
    static void asyncDraw(String root) {
        String dir = "app/src/main/java/" + PKG.replace('.', '/') + "/";
        try {
            String base = read(root, dir + "Base.java"), tick = read(root, dir + "Tick.java"), boot = read(root, dir + "BootReceiver.java");
            eq(true, base.contains("Widgets.runAsync(goAsync()") && base.contains("Widgets.updateIds(app, ids)"), "Base: onUpdate は来た id だけ・goAsync して裏で");
            eq(false, base.contains("Widgets.updateAll(c)") || base.contains("Widgets.update(c, id)"), "Base: 主 thread で描かない");
            eq(true, tick.contains("Widgets.runAsync(goAsync()"), "Tick: 受けたら裏で描く");
            eq(true, base.contains("Alarms.ring(app);"), "Base: ウィジェットの更新でもリマインダーを予約し直す（自動起動が切れた端末の再起動の後）");
            eq(true, boot.contains("Widgets.runAsync(goAsync()"), "BootReceiver: 再起動の後の描き直しも裏で");
            eq(true, tick.contains("am.setWindow(") && !tick.contains("setAndAllowWhileIdle"), "Tick: 予約は setWindow");
            eq(true, tick.contains("WINDOW_MS = 5 * 60 * 1000"), "Tick: 窓は 5 分");
            String bridge = read(root, dir + "Bridge.java");
            eq(true, bridge.contains("Msg.typeOf(message)") && !bridge.contains("new JSONObject(message).optString(\"type\")"), "Bridge: 主 thread で写し全体を JSON に読まない");
        } catch (java.io.IOException ex) {
            eq("読める", String.valueOf(ex), "asyncDraw");
        }
    }

    /**
     * 起動の流れの決まり（2026-12-21・試験機「開いたと思ったら一度消えて、また表示される」）。Main が task の底に残ると、アイコン・ウィジェット・通知で開くたびに
     * singleTask が頁（TWA）を片付けて開き直す。だから Main は頁が前に出たら自分で閉じ（onStop）、底に居ない Main は頁の上に新しく作られて、
     * 生きている頁（橋も開いている）なら何もせず閉じる。この3つのどれかが外れると、また頁が一度消える。実際の動きはエミュレータで確かめる（README）。
     */
    static void launchFlow(String root) {
        String dir = "app/src/main/java/" + PKG.replace('.', '/') + "/";
        try {
            String main = read(root, dir + "Main.java"), bridge = read(root, dir + "Bridge.java"), mf = read(root, "app/src/main/AndroidManifest.xml");
            int a = mf.indexOf("android:name=\".Main\"");
            int e = a < 0 ? -1 : mf.indexOf("</activity>", a);
            eq(true, a >= 0 && e > a && mf.substring(a, e).contains("android:launchMode=\"singleTask\""),
                    "Main は singleTask（底に Main が居ない時、頁の上に新しい Main が作られて決められる）");
            int st = main.indexOf("protected void onStop()");
            int stEnd = st < 0 ? -1 : main.indexOf("@Override", st);
            eq(true, main.contains("private void closeWhenCovered()") && st >= 0 && stEnd > st && main.substring(st, stEnd).contains("closeWhenCovered();"),
                    "Main は onStop で、頁が前に出ていれば自分を閉じる（task の底に残さない）");
            eq(true, main.contains("this::onLaunched") && main.contains("private void onLaunched()"),
                    "Main は頁を開く頼みが通った所でも、もう見えていなければ閉じる");
            eq(true, main.contains("!isTaskRoot() && !getIntent().getBooleanExtra(EXTRA_CLEAN, false)") && main.contains("!day && Bridge.I.keepPage()"),
                    "Main は底に頁が居て、日の付かない開き方で、頁が生きていれば何もせず閉じる（頁を片付けて開き直さない）");
            eq(true, bridge.contains("boolean pageAlive()") && bridge.contains("boolean keepPage()") && bridge.contains("REOPEN_TAP_MS") && bridge.contains("launchAt != 0 && twa != null && session != null && channelReady && navSinceLaunch"),
                    "Bridge.pageAlive は 開いた頁・接続・session・橋が開いている");
            // ウィジェットの ↻: 頁が生きていれば橋で sync-now・Main とは別の task・できない時は案内だけ（アプリは開かない）
            String render = read(root, dir + "Render.java"), refresh = read(root, dir + "Refresh.java");
            int ra = mf.indexOf("android:name=\".Refresh\"");
            int re = ra < 0 ? -1 : mf.indexOf("/>", ra);
            eq(true, ra >= 0 && re > ra && mf.substring(ra, re).contains("android:taskAffinity=\"\"") && mf.substring(ra, re).contains("android:excludeFromRecents=\"true\""),
                    "Refresh は Main とは別の task（taskAffinity が空・頁の task を前に出さない）");
            eq(true, render.contains("new Intent(c, Refresh.class)") && render.contains("static PendingIntent refresh(Context c)"), "↻ は Refresh へ");
            eq(true, bridge.contains("boolean syncNow()") && bridge.contains("sync-now") && bridge.contains("if (!pageAlive()) return false;"), "Bridge.syncNow は頁が生きている時だけ橋で sync-now を送る");
            eq(true, refresh.contains("Bridge.I.syncNow()") && refresh.contains("R.string.refresh_closed") && !refresh.contains("startActivity("), "Refresh: 送れなければ・返事が来なければ案内だけを出す（アプリは開かない）");
            // 返事を画面で待たない（10 秒ホーム画面が止まって見えた）・待ちを外さない（続けて押すと前の画面の後始末が次の待ちを消した・2026-12-25 試験機）
            eq(false, refresh.contains("onDestroy()") || refresh.contains("onFeedSaved(null)"), "Refresh は待たずに閉じ、後始末で次の待ちを外さない");
            // 同じ月を描き直しても、ちがう中身の絵になる（HyperOS 4 のホーム画面は、前と同じ中身の絵が来ると捨てた方を使って何も描けない）
            java.util.Set<Integer> grounds = new java.util.HashSet<>();
            for (int n = -64; n < 0; n++) {
                int g = Month.ground(n), pre = 0;
                for (int sh = 16; sh >= 0; sh -= 8) pre = pre << 8 | Math.round((g >> sh & 255) * 3 / 255f);      // 絵の中の値（濃さを掛けた後）
                eq(3, g >>> 24, "地は見えない薄さ");
                grounds.add(pre);
            }
            eq(64, grounds.size(), "続く 64 回は、絵の中の値が全部ちがう");
            eq(true, read(root, dir + "MonthDraw.java").contains("cv.drawColor(Month.ground(DRAWN.getAndIncrement()));"), "月の絵の地は毎回変える");
            // 月の絵は枠ごと入れ直す
            eq(true, render.contains("rv.removeAllViews(R.id.month_box);") && render.contains("rv.addView(R.id.month_box, imgs);") && !render.contains("rv.setImageViewBitmap("), "月の絵は枠ごと入れ直す");
            // 月の頭の字と枠は px（Android 17 の HyperOS 4 はウィジェットの dp だけ縮める＝dp の枠と sp の字を混ぜると切れる）
            int mo = render.indexOf("private static RemoteViews month(");
            String month = mo < 0 ? "" : render.substring(mo);
            eq(true, month.contains("hd.titleW * density, TypedValue.COMPLEX_UNIT_PX") && month.contains("hd.titleSp * density") && !month.contains("COMPLEX_UNIT_SP") && !month.contains("COMPLEX_UNIT_DIP"), "月の頭は字も枠も px");
            eq(true, read(root, dir + "Widgets.java").contains("onFeedSaved"), "写しを受け取ったら ↻ の待ちへ知らせる");
            // ↻ で上下のバーが黒くならない: onCreate の中で閉じる（窓を出さない）・念のためバーは透明
            String styles = read(root, "app/src/main/res/values/styles.xml");
            int ta = styles.indexOf("<style name=\"RefreshTheme\"");
            int te = ta < 0 ? -1 : styles.indexOf("</style>", ta);
            String theme = ta >= 0 && te > ta ? styles.substring(ta, te) : "";
            for (String item : new String[] {"windowDrawsSystemBarBackgrounds\">true", "statusBarColor\">@android:color/transparent",
                    "navigationBarColor\">@android:color/transparent", "windowIsTranslucent\">true"})
                eq(true, theme.contains("android:" + item), "RefreshTheme の " + item);
            // 起動画面から頁へは横へ滑らせない・フェード（13 以下は起動画面が上で消える・14 以上は頁が現れる）
            eq(true, bridge.contains("handed ? 0 : R.anim.page_in, handed ? 0 : R.anim.page_out"), "TWA を開く時はフェードの指定を足す（部品は渡さない）・起動画面の絵を渡せた時は動きを付けない");
            eq(true, bridge.contains("intent.hasExtra(TrustedWebActivityIntentBuilder.EXTRA_SPLASH_SCREEN_PARAMS)"), "絵を渡せたかは開く指定で見る（渡せなければフェードへ落ちる）");
            // 起動画面の絵を Chrome へ渡す（頁が描けるまで白い画面を挟まない）
            String handoff = read(root, dir + "SplashHandoff.java");
            eq(true, bridge.contains("attemptNo == 1 && a != null ? new SplashHandoff(a) : null"), "絵を渡すのは入口の画面から開く1回目だけ");
            eq(false, handoff.contains("setContentView("), "受け渡しは Main の中身を替えない（開いています…・もう一度開くの案内を残す）");
            eq(true, handoff.contains("TrustedWebUtils.transferSplashImage(") && handoff.contains("main.postDelayed(giveUp, TIMEOUT_MS)") && handoff.contains("TIMEOUT_MS = 1000"),
                    "渡せない・1 秒で終わらない時は絵なしで開く");
            eq(true, handoff.contains("ICON_DP = 288") && read(root, "app/src/main/res/drawable/launch_bg.xml").contains("android:width=\"288dp\""), "渡す絵は起動画面のアイコンと同じ大きさ");
            int pa = mf.indexOf("android:name=\"androidx.core.content.FileProvider\"");
            int pe = pa < 0 ? -1 : mf.indexOf("</provider>", pa);
            eq(true, pa >= 0 && pe > pa && mf.substring(pa, pe).contains("android:exported=\"false\"") && mf.substring(pa, pe).contains("android:authorities=\"${applicationId}.splash\""),
                    "絵を渡す口は外に開かない");
            String paths = read(root, "app/src/main/res/xml/splash_paths.xml");
            eq(true, paths.contains("<files-path name=\"splash\" path=\"splash/\" />") && paths.indexOf("path=") == paths.lastIndexOf("path="), "渡す口が見せるのは files/splash/ だけ");
            String oldIn = read(root, "app/src/main/res/anim/page_in.xml"), oldOut = read(root, "app/src/main/res/anim/page_out.xml");
            String newIn = read(root, "app/src/main/res/anim-v34/page_in.xml"), newOut = read(root, "app/src/main/res/anim-v34/page_out.xml");
            for (String x : new String[] {oldIn, oldOut, newIn, newOut})
                eq(false, x.contains("<translate") || x.contains("<scale") || x.contains("XDelta"), "起動の切り替えは透け具合だけ（動かさない）");
            eq(true, oldIn.contains("android:fromAlpha=\"1.0\"") && oldOut.contains("android:toAlpha=\"0.0\"") && oldOut.contains("android:zAdjustment=\"top\""),
                    "13 以下: 頁は濃いまま（半透明にすると Chrome の下地が透けて暗くなる）・起動画面が上で消える");
            eq(true, newIn.contains("android:fromAlpha=\"0.0\"") && newOut.contains("android:toAlpha=\"1.0\""), "14 以上: 頁が薄くから現れる");
        } catch (java.io.IOException ex) {
            eq("読める", String.valueOf(ex), "launchFlow");
        }
    }

    /** minSdk 30（Android 11）で動く: 31 以上だけの物をウィジェットの組み立てで使わない（使う時は SDK_INT >= 31 の中だけ）。 */
    static void api30(String root) {
        String dir = "app/src/main/java/" + PKG.replace('.', '/') + "/";
        String[] files = {"Render.java", "ListService.java", "Widgets.java", "Tick.java", "MonthStep.java", "MonthDraw.java", "Base.java"};
        String[] banned = {"RemoteCollectionItems", "setColorStateList", "setColor(R.id", ".setColor(R.", "setBackgroundTintList", "FLAG_MUTABLE | PendingIntent.FLAG_ONE_SHOT"};
        String[] guarded = {"setViewLayoutWidth", "setViewLayoutHeight", "setViewLayoutMargin"};
        for (String f : files) {
            try {
                String[] ls = read(root, dir + f).split("\n");
                for (int i = 0; i < ls.length; i++) {
                    String tr = ls[i].trim();
                    if (tr.startsWith("*") || tr.startsWith("/*") || tr.startsWith("//")) continue;       // 説明の文は見ない
                    for (String b : banned) eq(false, ls[i].contains(b), f + ":" + (i + 1) + " は 31 以上だけの " + b);
                    for (String g : guarded) {
                        if (!ls[i].contains(g + "(")) continue;
                        boolean ok = false;
                        for (int j = Math.max(0, i - 3); j <= i; j++) ok |= ls[j].contains("SDK_INT >= 31");
                        eq(true, ok, f + ":" + (i + 1) + " の " + g + " は SDK_INT >= 31 の中だけ");
                    }
                }
            } catch (java.io.IOException ex) {
                eq("読める", String.valueOf(ex), f);
            }
        }
    }

    /** 通知から写しを直す決め方（core/NoticeEdit）: 追加・変更・削除・繰り返しの回・id が合わない時の題と日での当て方。 */
    static void noticeEdit() {
        LocalDate d24 = LocalDate.of(2026, 12, 24), d25 = LocalDate.of(2026, 12, 25);
        java.util.List<NoticeEdit.Row> rows = java.util.Arrays.asList(
                new NoticeEdit.Row("e1", "歯医者", d24, "10:00"),
                new NoticeEdit.Row("e2", "終業式", d24, null),
                new NoticeEdit.Row("r1~2026-12-24", "サッカー", d24, "17:00"),
                new NoticeEdit.Row("r1~2026-12-25", "サッカー", d25, "17:00"));
        eq("add", NoticeEdit.actionOf("あおいさんが予定を追加"), "通知の題: 追加");
        eq("change", NoticeEdit.actionOf("あおいさんが予定を変更"), "通知の題: 変更");
        eq("delete", NoticeEdit.actionOf("誰かさんが予定を削除"), "通知の題: 削除");
        eq(null, NoticeEdit.actionOf("参加の申し込みがあります"), "通知の題: 予定の通知でない物は null");
        eq(null, NoticeEdit.actionOf(null), "通知の題: null");
        eq("evt123", NoticeEdit.eventIdOf("p#https://koba-ai-apps.github.io/#1ev-evt123"), "tag: Chrome の実際の形（エミュレータで確かめた）");
        eq("x1", NoticeEdit.eventIdOf("p#https://dev-x.example/#1ev-x1"), "tag: 出元の名前に ev- が入っていても id を取り違えない");
        eq("e1", NoticeEdit.eventIdOf("p#https://koba-ai-apps.github.io#0ev-e1;tsunagu"), "tag: 区切りが付いていても id だけ");
        eq("abc-9", NoticeEdit.eventIdOf("ev-abc-9"), "tag: 印が無くても ev- から読む");
        eq(null, NoticeEdit.eventIdOf("p#https://x#0tsunagu-sync"), "tag: ev- が無ければ null");
        eq(null, NoticeEdit.eventIdOf(null), "tag: null");
        eq("[SET#0:e1|歯医者（変更）|2026-12-24|11:30]", NoticeEdit.decide(rows, "change", "e1", "歯医者（変更）", d24, "11:30").toString(), "変更: id が合えばその予定を新しい題・時刻に");
        eq("[SET#1:e2|終業式|2026-12-25|null]", NoticeEdit.decide(rows, "change", "e2", "終業式", d25, null).toString(), "変更: 日が動いても id で当てる");
        eq("[]", NoticeEdit.decide(rows, "change", "e1", "歯医者", d24, "10:00").toString(), "変更: 同じ中身なら何もしない");
        eq("[SET#2:r1~2026-12-24|サッカー（雨なら中止）|2026-12-24|17:00]", NoticeEdit.decide(rows, "change", "r1", "サッカー（雨なら中止）", d24, "17:00").toString(),
                "変更: 繰り返しは通知の日の回だけ");
        eq("[RM#0:e1|null|null|null]", NoticeEdit.decide(rows, "delete", "e1", "歯医者", d24, "10:00").toString(), "削除: id が合えばその予定を消す");
        eq("[RM#2:r1~2026-12-24|null|null|null, RM#3:r1~2026-12-25|null|null|null]", NoticeEdit.decide(rows, "delete", "r1", "サッカー", d24, "17:00").toString(),
                "削除: 繰り返しの予定の id は全部の回を消す");
        eq("[RM#1:e2|null|null|null]", NoticeEdit.decide(rows, "delete", "zz", "終業式", d24, null).toString(), "削除: id が合わない時（この日だけ消す等）は題・日・時刻で当てる");
        eq("[RM#3:r1~2026-12-25|null|null|null]", NoticeEdit.decide(rows, "delete", "cancel9", "サッカー", d25, "17:00").toString(), "削除: 繰り返しの1回だけ消す通知も題・日・時刻で当たる");
        eq("[]", NoticeEdit.decide(rows, "delete", null, "無い予定", d24, null).toString(), "削除: 当たらなければ何もしない");
        eq("[ADD:n1|新しい予定|2026-12-26|09:00]", NoticeEdit.decide(rows, "add", "n1", "新しい予定", LocalDate.of(2026, 12, 26), "09:00").toString(), "追加: 足す（tag の id を写しの id に）");
        eq("[]", NoticeEdit.decide(rows, "add", null, "歯医者", d24, "10:00").toString(), "追加: 同じ題・日・時刻がもう写しに有れば足さない");
        eq("[SET#0:e1|歯医者|2026-12-24|09:00]", NoticeEdit.decide(rows, "add", "e1", "歯医者", d24, "09:00").toString(), "追加の通知でも id が既に有れば二重に足さず直す");
        eq("[ADD:n1|題を直した|2026-12-24|10:00]", NoticeEdit.decide(rows, "change", "n1", "題を直した", d24, "10:00").toString(), "変更: 写しに無い id（範囲の外だった等）は足す");
        eq("e1|", NoticeEdit.alarmKeyPrefix("e1"), "リマインダーの鍵の頭: 1つの予定");
        eq("r1|2026-12-24|", NoticeEdit.alarmKeyPrefix("r1~2026-12-24"), "リマインダーの鍵の頭: 繰り返しの回");
    }

    /** 12月の作り物の予定（何日も続く予定・誕生日・時刻つきが混んだ週。家族の本物の予定ではない）。 */
    static final String DEC = "{\"today\":\"2026-12-01\",\"members\":["
            + "{\"id\":\"p1\",\"name\":\"あおい\",\"color\":\"#2f6db5\"},"
            + "{\"id\":\"p2\",\"name\":\"ひなた\",\"color\":\"#f2c94c\"}],"
            + "\"events\":["
            + "{\"id\":\"1\",\"date\":\"2026-12-15\",\"end_date\":\"2026-12-24\",\"title\":\"免許証受取\",\"members\":[\"p1\"]},"
            + "{\"id\":\"2\",\"date\":\"2026-12-15\",\"end_date\":\"2026-12-15\",\"title\":\"受付\",\"members\":[\"p2\"]},"
            + "{\"id\":\"3\",\"date\":\"2026-12-16\",\"end_date\":\"2026-12-16\",\"title\":\"買い物\",\"members\":[\"p2\"]},"
            + "{\"id\":\"b:p2\",\"date\":\"2026-12-17\",\"end_date\":\"2026-12-17\",\"title\":\"ひなた の誕生日\",\"members\":[\"p2\"],\"birthday\":true},"
            + "{\"id\":\"4\",\"date\":\"2026-12-14\",\"end_date\":\"2026-12-14\",\"start_time\":\"09:00\",\"title\":\"歯医者\",\"members\":[\"p2\"]},"
            + "{\"id\":\"5\",\"date\":\"2026-12-18\",\"end_date\":\"2026-12-18\",\"start_time\":\"10:00\",\"title\":\"会議\",\"members\":[\"p1\"]},"
            + "{\"id\":\"6\",\"date\":\"2026-12-18\",\"end_date\":\"2026-12-18\",\"start_time\":\"08:00\",\"title\":\"朝\",\"members\":[\"p1\"]},"
            + "{\"id\":\"7\",\"date\":\"2026-11-28\",\"end_date\":\"2026-12-02\",\"title\":\"出張\",\"members\":[\"p1\"]},"
            + "{\"id\":\"8\",\"date\":\"2026-12-30\",\"end_date\":\"2027-01-03\",\"title\":\"帰省\",\"members\":[\"p1\"]}"
            + "],\"holidays\":{\"2027-01-01\":\"元日\"}}";

    /** 週ごとの行（レーン）の割り当て＝頁の月の画面と同じ（何日も続く予定は週の中で1本）。 */
    static void weekLanes(Feed f, Month.Fit h4) {
        Feed dec = Feed.parse(DEC);
        LocalDate w13 = LocalDate.of(2026, 12, 13), w20 = LocalDate.of(2026, 12, 20), w29 = LocalDate.of(2026, 11, 29),
                w27 = LocalDate.of(2026, 12, 27), n22 = LocalDate.of(2026, 11, 22);
        String all13 = "BAND:🎂ひなた@4-4/0, BAND:免許証受取@2-6/1>, BAND:受付@2-2/0, BAND:買い物@3-3/0, "
                + "LINE:歯医者@1-1/0, LINE:朝@5-5/0, LINE:会議@5-5/2";
        eq("[" + all13 + "]", Month.bars(dec, w13, 4).toString(),
                "誕生日→帯→時刻・始まりの早い順・長い順・時刻順に、重ならない一番上の行へ（何日も続く物は週の中で1本）");
        eq("[" + all13 + "]", Month.bars(dec, w13, 3).toString(), "行がちょうど足りれば全部");
        eq("[BAND:🎂ひなた@4-4/0, BAND:受付@2-2/0, BAND:買い物@3-3/0, LINE:歯医者@1-1/0, LINE:朝@5-5/0, "
                        + "MORE:+1@2-2/1, MORE:+1@3-3/1, MORE:+1@4-4/1, MORE:+2@5-5/1, MORE:+1@6-6/1]",
                Month.bars(dec, w13, 2).toString(), "入りきらない時は最後の行を、隠れた日ごとの +n");
        eq("[LINE:歯医者@1-1/0, MORE:+2@2-2/0, MORE:+2@3-3/0, MORE:+2@4-4/0, MORE:+3@5-5/0, MORE:+1@6-6/0]",
                Month.bars(dec, w13, 1).toString(), "1行だけ: 溢れた日は +n・溢れていない日（12/14）は題を出す");
        // 査読（重要）: 最後の行は、掛かる日のどれにも隠れた予定が無ければ出す（Web は週のどこかが溢れると最後の行を全部 +n にする
        // ＝3x3 など1行の大きさで、混んだ日が1日あるだけで週じゅう題が消えた。混んだ週の結果は Web と同じ）
        Feed few = Feed.parse("{\"today\":\"2026-12-01\",\"members\":[],\"events\":["
                + "{\"id\":\"A\",\"date\":\"2026-12-14\",\"end_date\":\"2026-12-14\",\"title\":\"A\",\"members\":[]},"
                + "{\"id\":\"B\",\"date\":\"2026-12-14\",\"end_date\":\"2026-12-14\",\"start_time\":\"09:00\",\"title\":\"B\",\"members\":[]},"
                + "{\"id\":\"C\",\"date\":\"2026-12-16\",\"end_date\":\"2026-12-16\",\"start_time\":\"10:00\",\"title\":\"C\",\"members\":[]},"
                + "{\"id\":\"E\",\"date\":\"2026-12-18\",\"end_date\":\"2026-12-18\",\"title\":\"E\",\"members\":[]}]}");
        eq("[BAND:E@5-5/0, LINE:C@3-3/0, MORE:+2@1-1/0]", Month.bars(few, w13, 1).toString(), "混んだ日だけ +n・他の日は題");
        Feed few2 = Feed.parse("{\"today\":\"2026-12-01\",\"members\":[],\"events\":["
                + "{\"id\":\"L\",\"date\":\"2026-12-14\",\"end_date\":\"2026-12-16\",\"title\":\"L\",\"members\":[]},"
                + "{\"id\":\"X\",\"date\":\"2026-12-14\",\"end_date\":\"2026-12-14\",\"title\":\"X\",\"members\":[]},"
                + "{\"id\":\"D\",\"date\":\"2026-12-14\",\"end_date\":\"2026-12-14\",\"start_time\":\"08:00\",\"title\":\"D\",\"members\":[]},"
                + "{\"id\":\"C\",\"date\":\"2026-12-16\",\"end_date\":\"2026-12-16\",\"start_time\":\"10:00\",\"title\":\"C\",\"members\":[]}]}");
        eq("[BAND:L@1-3/0, LINE:C@3-3/1, MORE:+2@1-1/1]", Month.bars(few2, w13, 2).toString(), "2行: 帯の下の行も溢れていない日は題");
        eq("[]", Month.bars(dec, w13, 0).toString(), "0行");
        eq("[BAND:免許証受取@0-4/0<]", Month.bars(dec, w20, 3).toString(), "週の頭から続く帯（前の週から続く印・題は出す）");
        List<Month.Bar> b20 = Month.bars(dec, w20, 3);
        eq("免許証受取", b20.get(0).text, "週の頭から続く時も題");
        eq(Colors.WHITE, b20.get(0).textColor, "青い帯は白い字");
        eq("#2f6db5", b20.get(0).color, "帯は予定の色");
        eq(0, Month.bars(dec, w13, 4).get(4).textColor, "時刻の予定は画面の字の色");
        eq("[BAND:出張@0-3/0<]", Month.bars(dec, w29, 3).toString(), "前の月から続く帯（12月の升目の1週目）");
        eq("[BAND:出張@6-6/0>]", Month.bars(dec, n22, 3).toString(), "次の月へ続く帯（11月の升目の 11/22 の週）");
        eq("[BAND:帰省@3-6/0>]", Month.bars(dec, w27, 3).toString(), "年をまたいで続く帯");
        eq("[BAND:🎂ひなた@1-1/0, BAND:旅行@0-0/0<, BAND:夜@2-3/0, LINE:ゴミ@1-1/1]",
                Month.bars(f, LocalDate.of(2026, 11, 1), 4).toString(), "日をまたぐ時刻つきも帯（予定表と同じ）");
        // 読めた範囲の端（12/16〜12/22 だけ読めた）: 外の日には描かず、端で切れる側は続く印
        Feed partDec = Feed.parse(DEC.replace("{\"today\":\"2026-12-01\",", "{\"today\":\"2026-12-01\",\"from\":\"2026-12-16\",\"to\":\"2026-12-22\","));
        String p13 = Month.bars(partDec, w13, 4).toString();
        eq(true, p13.contains("BAND:免許証受取@3-6/") && p13.contains("<>"), "読めた範囲の頭で切れる " + p13);
        eq(false, p13.contains("歯医者") || p13.contains("受付"), "読めていない日の予定は出さない " + p13);
        eq("[BAND:免許証受取@0-2/0<>]", Month.bars(partDec, w20, 3).toString(), "読めた範囲の終わりで切れる");
        eq("[]", Month.bars(partDec, w27, 3).toString(), "読めていない週は空");

        // 週の描き方（祝日の名前の段は週でそろえる＝その週に出す祝日があれば、週の全部の日の予定が段の下から始まる）
        Month.Week wk13 = Month.week(dec, w13, h4, true);
        eq(h4.rows, wk13.rows, "祝日の無い週は行が減らない");
        eq(Month.bars(dec, w13, h4.rows).toString(), wk13.bars.toString(), "週の並びは bars と同じ");
        Month.Week wk27 = Month.week(dec, w27, h4, true);
        eq("元日", wk27.hol[5], "祝日の名前（1/1 は金曜の列）");
        eq(null, wk27.hol[0], "祝日でない日は null");
        eq(Month.rows(h4, true), wk27.rows, "祝日の名前を出す週は、週の全部の日で段の分だけ行が減る");
        eq(null, Month.week(dec, w27, h4, false).hol[5], "出さない設定");
        eq(h4.rows, Month.week(dec, w27, h4, false).rows, "出さない設定では行が減らない");
        Month.Fit tiny = Month.fit(234, 150, 5), dots = Month.fit(94, 70, 5);
        Month.Week wt = Month.week(dec, w27, tiny, true);
        eq(null, wt.hol[5], "段を取ると予定が入らなくなる週は祝日の名前を出さない（日付の赤で分かる）");
        eq(1, wt.rows, "その時は行を減らさない");
        Feed decNoP1 = dec.only(new java.util.TreeSet<>(java.util.Set.of("p1")));
        Month.Week wn = Month.week(decNoP1, w27, tiny, true);
        eq("元日", wn.hol[5], "予定の無い週は低い升目でも祝日の名前を出す");
        eq(0, wn.bars.size(), "（予定の無い週）");
        Month.Week wd = Month.week(dec, w13, dots, true);
        eq(0, wd.bars.size(), "点の大きさでは帯を並べない（点は描く側）");
        eq(null, Month.week(dec, w27, dots, true).hol[5], "点の大きさでは祝日の名前も出さない");
        Feed partNew = Feed.parse(DEC.replace("{\"today\":\"2026-12-01\",", "{\"today\":\"2026-12-01\",\"from\":\"2026-12-16\",\"to\":\"2026-12-31\","));
        eq(null, Month.week(partNew, w27, h4, true).hol[5], "読めていない日の祝日の名前は出さない");
        eq(h4.rows, Month.week(partNew, w27, h4, true).rows, "（その時は行も減らさない）");
    }
}
