package io.github.kobaaiapps.musubi.core;

import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/** ウィジェットに出す物の並べ方（Android に頼らない＝test/CoreTest で確かめる）。 */
public final class Plan {
    private Plan() {}

    public static final String ACCENT = "#b4472f";   // 予定表の朱（頁の accent と同じ）
    private static final String[] DOW = {"月", "火", "水", "木", "金", "土", "日"};
    /** 今日・今の時刻・「あと◯分」は端末の今で数える（頁が写しを作った日ではない＝日付が変わっても・旅行先でもずれない）。 */
    public static ZoneId zone() { return ZoneId.systemDefault(); }
    /** 「次の予定」が先を見る日数（頁が渡す写しの幅は、これと今月の升目を含む）。 */
    public static final int NEXT_DAYS = 14;

    public static LocalDate today() { return LocalDate.now(zone()); }

    public static LocalTime now() { return LocalTime.now(zone()); }

    /** 1日分（見出し・祝日・その日に掛かる予定）。 */
    public static final class Day {
        public final LocalDate date;
        public final String holiday;
        public final List<Feed.Ev> events;
        /** 読めた範囲の外の日（「予定はありません」と出さない・1.4.2）。 */
        public final boolean unread;
        Day(LocalDate date, String holiday, List<Feed.Ev> events, boolean unread) {
            this.date = date; this.holiday = holiday; this.events = events; this.unread = unread;
        }
    }

    /** 誕生日 → 終日（何日も続く物が先）→ 時刻の順。 */
    public static final Comparator<Feed.Ev> ORDER = (a, b) -> {
        if (a.birthday != b.birthday) return a.birthday ? -1 : 1;
        if (a.allDay() != b.allDay()) return a.allDay() ? -1 : 1;
        if (a.allDay()) {
            int c = a.date.compareTo(b.date);
            if (c != 0) return c;
            return b.endDate.compareTo(a.endDate);
        }
        return a.startTime.compareTo(b.startTime);
    };

    /** その日に掛かる予定（読めた範囲の外の日は無し＝暦の題・点、次の予定もそこから拾わない）。 */
    public static List<Feed.Ev> on(Feed f, LocalDate d) {
        List<Feed.Ev> out = new ArrayList<>();
        if (!f.covers(d)) return out;
        for (Feed.Ev e : f.events) if (e.on(d)) out.add(e);
        out.sort(ORDER);
        return out;
    }

    /** from（＝端末の今日）から n 日。emptyDays＝予定の無い日も出すか（「今日だけ」の今日は出す・一覧は空の日を飛ばす）。
     *  読めた範囲の外の日は飛ばさず unread で出す（空の日と見分ける）。
     *  「今日は空でも出す」は from で見る（1.6.5 監査: 答えの today＝読んだ日で見ていたため、夜に読んだ控えを日付が
     *  変わった後に描くと、今日が空の日は「今日」の行ごと消えて一覧が「明日」から始まった）。 */
    public static List<Day> days(Feed f, LocalDate from, int n, boolean emptyDays) {
        List<Day> out = new ArrayList<>();
        for (int k = 0; k < n; k++) {
            LocalDate d = from.plusDays(k);
            List<Feed.Ev> evs = on(f, d);
            boolean unread = !f.covers(d);
            if (emptyDays || unread || !evs.isEmpty() || d.equals(from)) out.add(new Day(d, f.holidays.get(d), evs, unread));
        }
        return out;
    }

    /** 次の予定1件。今日は「まだ終わっていない時刻つき」を先に、無ければ今日の終日。明日から先はその日に始まる物の先頭。
     *  誕生日は数えない。horizonDays 日の内に無ければ null。 */
    public static Feed.Ev next(Feed f, LocalDate today, LocalTime now, int horizonDays) {
        Feed.Ev todayAllDay = null;
        for (Feed.Ev e : on(f, today)) {
            if (e.birthday) continue;
            if (e.allDay()) { if (todayAllDay == null) todayAllDay = e; continue; }
            if (e.endDate.isAfter(today)) return e;                       // 今日の内には終わらない
            LocalTime end = time(e.endTime != null ? e.endTime : e.startTime);
            if (end == null || !end.isBefore(now)) return e;
        }
        if (todayAllDay != null) return todayAllDay;
        for (int k = 1; k < horizonDays; k++) {
            LocalDate d = today.plusDays(k);
            for (Feed.Ev e : on(f, d)) if (!e.birthday && e.date.equals(d)) return e;
        }
        return null;
    }

    /** 月の暦の升目（日曜始まり・6週＝42日）の始まりの日。 */
    public static LocalDate gridStart(int year, int month) { return gridStart(year, month, false); }

    /** monday＝月曜始まり（ウィジェットの設定・1.3）。 */
    public static LocalDate gridStart(int year, int month, boolean monday) {
        LocalDate first = LocalDate.of(year, month, 1);
        int dow = first.getDayOfWeek().getValue();      // 月1〜日7
        return first.minusDays(monday ? dow - 1 : dow % 7);
    }

    /** 暦の升目1つに出す印の色（人の色・3つまで・重ならない）。 */
    public static List<String> dots(Feed f, LocalDate d, int max) {
        List<String> out = new ArrayList<>();
        for (Feed.Ev e : on(f, d)) {
            String c = colorOf(f, e);
            if (!out.contains(c)) out.add(c);
            if (out.size() >= max) break;
        }
        return out;
    }

    /** 予定の色: 予定に色があればそれ・無ければ最初の人の色・どちらも無ければ朱。 */
    public static String colorOf(Feed f, Feed.Ev e) {
        if (Colors.valid(e.color)) return e.color;
        for (String id : e.members) {
            Feed.Member m = f.members.get(id);
            if (m != null && Colors.valid(m.color)) return m.color;
        }
        return ACCENT;
    }

    /** 「今日 10/30(金)」「明日 10/31(土)」「11/1(日)」。 */
    public static String label(LocalDate d, LocalDate today) {
        String s = d.getMonthValue() + "/" + d.getDayOfMonth() + "(" + dow(d) + ")";
        if (d.equals(today)) return "今日 " + s;
        if (d.equals(today.plusDays(1))) return "明日 " + s;
        return s;
    }

    public static String dow(LocalDate d) { return DOW[d.getDayOfWeek().getValue() - 1]; }

    /** 0＝平日・1＝土・2＝日祝（字の色を決める）。 */
    public static int kind(Feed f, LocalDate d) {
        if (d.getDayOfWeek() == DayOfWeek.SUNDAY || f.holidays.containsKey(d)) return 2;
        return d.getDayOfWeek() == DayOfWeek.SATURDAY ? 1 : 0;
    }

    /** 時刻の欄: 「9:00」「9:00–10:30」「終日」・何日も続く物の途中の日は「〜」・終わりの日は「〜10:00」。 */
    public static String timeText(Feed.Ev e, LocalDate d, boolean withEnd) {
        if (e.allDay()) return e.date.equals(e.endDate) ? "終日" : (d.equals(e.date) ? "終日〜" : "〜");
        boolean first = d.equals(e.date), last = d.equals(e.endDate);
        if (!first && !last) return "〜";
        if (!first) return "〜" + hm(e.endTime);
        String s = hm(e.startTime);
        if (!last) return s + "〜";
        if (withEnd && e.endTime != null) s += "–" + hm(e.endTime);
        return s;
    }

    /** 「09:05」→「9:05」。 */
    public static String hm(String t) {
        if (t == null) return "";
        return t.startsWith("0") && t.length() == 5 ? t.substring(1) : t;
    }

    /** 次の予定の「あと◯分」「あと2時間」「明日」「11/3(火)」。 */
    public static String until(Feed.Ev e, LocalDate today, LocalTime now) {
        if (e.date.isAfter(today)) {
            if (e.date.equals(today.plusDays(1))) return "明日";
            return e.date.getMonthValue() + "/" + e.date.getDayOfMonth() + "(" + dow(e.date) + ")";
        }
        if (e.allDay()) return "今日";
        LocalTime st = time(e.startTime);
        if (e.date.isBefore(today) || st == null || !st.isAfter(now)) return "いま";
        long min = java.time.Duration.between(now, st).toMinutes();
        if (min < 60) return "あと" + Math.max(1, min) + "分";
        return "あと" + (min / 60) + "時間" + (min % 60 >= 30 ? "半" : "");
    }

    /** ウィジェットを描き直す次の境目（ミリ秒・境目の LATE_MS 後）: 翌日の 0 時と、今日の時刻つきの予定の次の始まり・終わりのうち早い方。
     *  今日・今の時刻は now（端末の今）で見る＝頁を開かなくても、日付が変わった時・予定が始まる・終わる時に描き直せる。f が null なら翌日の 0 時。 */
    public static long nextBoundary(Feed f, java.time.ZonedDateTime now) {
        LocalDate today = now.toLocalDate();
        java.time.ZonedDateTime best = today.plusDays(1).atStartOfDay(now.getZone());
        if (f != null) {
            LocalTime t = now.toLocalTime();
            for (Feed.Ev e : on(f, today)) {
                if (e.birthday || e.allDay()) continue;
                for (String s : new String[]{e.startTime, e.endTime}) {
                    LocalTime x = time(s);
                    if (x == null || !x.isAfter(t)) continue;
                    java.time.ZonedDateTime z = today.atTime(x).atZone(now.getZone());
                    if (z.isBefore(best)) best = z;
                }
            }
        }
        return best.toInstant().toEpochMilli() + LATE_MS;
    }

    /** 境目より少し後に起こす（ms）。 */
    public static final long LATE_MS = 5000;

    /** 「9:00」「09:00」→ 時刻（読めなければ null）。 */
    public static LocalTime time(String t) {
        if (t == null) return null;
        try { return LocalTime.parse(t.length() == 4 ? "0" + t : t); } catch (RuntimeException ex) { return null; }
    }
}
