package io.github.kobaaiapps.musubi.core;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** 頁が橋で渡す予定表の写し（頁の sync/engine.js の widgetFeed・{v:1, today, from, to, members, events, holidays, rokuyo}）を読んだ物。 */
public final class Feed {
    /** 自分だけの予定の題の頭（頁の予定表の ttl() と同じ）。 */
    public static final String PRIVATE_MARK = "🔒";

    public static final class Member {
        public final String id, name, color;
        Member(String id, String name, String color) { this.id = id; this.name = name; this.color = color; }
    }

    public static final class Ev {
        public final String id, title, color, startTime, endTime;
        public final LocalDate date, endDate;
        public final List<String> members;
        public final boolean birthday, priv;

        public Ev(String id, String title, LocalDate date, LocalDate endDate, String startTime, String endTime,
                  String color, List<String> members, boolean birthday) {
            this(id, title, date, endDate, startTime, endTime, color, members, birthday, false);
        }

        public Ev(String id, String title, LocalDate date, LocalDate endDate, String startTime, String endTime,
                  String color, List<String> members, boolean birthday, boolean priv) {
            this.id = id; this.title = title; this.date = date;
            this.endDate = endDate == null || endDate.isBefore(date) ? date : endDate;
            this.startTime = startTime; this.endTime = endTime; this.color = color;
            this.members = members; this.birthday = birthday; this.priv = priv;
        }

        public boolean allDay() { return startTime == null; }

        public boolean on(LocalDate d) { return !d.isBefore(date) && !d.isAfter(endDate); }
    }

    public final LocalDate today;
    public final Map<String, Member> members;
    public final List<Ev> events;
    public final Map<LocalDate, String> holidays;
    /** 六曜（頁の設定で切ってあれば空）。 */
    public final Map<LocalDate, String> rokuyo;
    /** 写しの範囲（from・to）。この外の日は「予定はありません」ではなく「読めていません」。null＝範囲を持たない＝全部読めた扱い。 */
    public final LocalDate from, to;

    public Feed(LocalDate today, Map<String, Member> members, List<Ev> events, Map<LocalDate, String> holidays) {
        this(today, members, events, holidays, new LinkedHashMap<>());
    }

    public Feed(LocalDate today, Map<String, Member> members, List<Ev> events, Map<LocalDate, String> holidays,
                Map<LocalDate, String> rokuyo) {
        this(today, members, events, holidays, rokuyo, null, null);
    }

    public Feed(LocalDate today, Map<String, Member> members, List<Ev> events, Map<LocalDate, String> holidays,
                Map<LocalDate, String> rokuyo, LocalDate from, LocalDate to) {
        this.today = today; this.members = members; this.events = events; this.holidays = holidays; this.rokuyo = rokuyo;
        this.from = from; this.to = to;
    }

    /** まだ何も読めていない（月送りで写しの外の月を見る時）＝どの日も読めていない。 */
    public static Feed unread(LocalDate today) {
        return new Feed(today, new LinkedHashMap<>(), new ArrayList<>(), new LinkedHashMap<>(), new LinkedHashMap<>(),
                LocalDate.MAX, LocalDate.MIN);
    }

    /** d の日を読めているか（写しの範囲の中か）。 */
    public boolean covers(LocalDate d) {
        if (from == null || to == null) return true;
        return !d.isBefore(from) && !d.isAfter(to);
    }

    /** 設定の「誰の予定を出すか」で外した人（hidden）の予定を除いた物。人の付いていない予定（家族みんな）は残す。
     *  何人か付いた予定は、出す人が1人でも付いていれば残す（誕生日はその人を外せば消える）。 */
    public Feed only(Set<String> hidden) {
        return only(hidden, true);
    }

    /** showPrivate＝自分だけの予定（🔒）を出すか（ウィジェットの設定）。 */
    public Feed only(Set<String> hidden, boolean showPrivate) {
        if ((hidden == null || hidden.isEmpty()) && showPrivate) return this;
        List<Ev> keep = new ArrayList<>();
        for (Ev e : events) {
            if (e.priv && !showPrivate) continue;
            boolean show = e.members.isEmpty() || hidden == null || hidden.isEmpty();
            if (!show) for (String id : e.members) if (!hidden.contains(id)) { show = true; break; }
            if (show) keep.add(e);
        }
        return new Feed(today, members, keep, holidays, rokuyo, from, to);
    }

    /** 前の版の頁（写しを持たない）が渡す「今から先の5件」{title, start（ISO 8601 の瞬間）, by} から作る簡易の写し。
     *  時刻は zone（端末）の日付と時刻に直す。00:00 ちょうどは終日として扱う。範囲は今日〜最後の予定の日（その外は「読めていません」）。 */
    @SuppressWarnings("unchecked")
    public static Feed fromItems(String text, LocalDate today, ZoneId zone) {
        Object o = Json.parse(text);
        if (!(o instanceof List)) throw new IllegalArgumentException("形が違う");
        List<Ev> evs = new ArrayList<>();
        LocalDate last = today;
        int n = 0;
        for (Object x : (List<Object>) o) {
            if (!(x instanceof Map)) continue;
            Map<String, Object> it = (Map<String, Object>) x;
            String start = str(it.get("start"));
            if (start == null) continue;
            java.time.ZonedDateTime z;
            try {
                z = Instant.parse(start).atZone(zone);
            } catch (RuntimeException ex) {
                continue;
            }
            String title = str(it.get("title"));
            boolean allDay = z.toLocalTime().equals(java.time.LocalTime.MIDNIGHT);
            LocalDate d = z.toLocalDate();
            evs.add(new Ev("item" + (n++), title == null ? "" : title, d, d, allDay ? null : String.format("%02d:%02d", z.getHour(), z.getMinute()),
                    null, null, new ArrayList<>(), false));
            if (d.isAfter(last)) last = d;
        }
        return new Feed(today, new LinkedHashMap<>(), evs, new LinkedHashMap<>(), new LinkedHashMap<>(), today, last);
    }

    @SuppressWarnings("unchecked")
    public static Feed parse(String text) {
        Object o = Json.parse(text);
        if (!(o instanceof Map)) throw new IllegalArgumentException("形が違う");
        Map<String, Object> m = (Map<String, Object>) o;
        LocalDate today = LocalDate.parse(str(m.get("today")));
        Map<String, Member> mem = new LinkedHashMap<>();
        for (Object x : list(m.get("members"))) {
            Map<String, Object> p = (Map<String, Object>) x;
            String id = str(p.get("id"));
            mem.put(id, new Member(id, str(p.get("name")), str(p.get("color"))));
        }
        List<Ev> evs = new ArrayList<>();
        for (Object x : list(m.get("events"))) {
            Map<String, Object> e = (Map<String, Object>) x;
            List<String> who = new ArrayList<>();
            for (Object w : list(e.get("members"))) who.add(String.valueOf(w));
            String end = str(e.get("end_date"));
            // 自分だけの予定は題の頭に鍵＝どのウィジェットでも同じ形で出る
            String title = str(e.get("title"));
            boolean priv = Boolean.TRUE.equals(e.get("private"));
            if (priv) title = PRIVATE_MARK + (title == null ? "" : title);
            evs.add(new Ev(str(e.get("id")), title, LocalDate.parse(str(e.get("date"))),
                    end == null ? null : LocalDate.parse(end), str(e.get("start_time")), str(e.get("end_time")),
                    str(e.get("color")), who, Boolean.TRUE.equals(e.get("birthday")), priv));
        }
        Map<LocalDate, String> hol = new LinkedHashMap<>();
        Object h = m.get("holidays");
        if (h instanceof Map) {
            for (Map.Entry<String, Object> en : ((Map<String, Object>) h).entrySet())
                hol.put(LocalDate.parse(en.getKey()), String.valueOf(en.getValue()));
        }
        Map<LocalDate, String> rk = new LinkedHashMap<>();
        Object r = m.get("rokuyo");
        if (r instanceof Map) {
            for (Map.Entry<String, Object> en : ((Map<String, Object>) r).entrySet())
                rk.put(LocalDate.parse(en.getKey()), String.valueOf(en.getValue()));
        }
        String from = str(m.get("from")), to = str(m.get("to"));
        return new Feed(today, mem, evs, hol, rk, from == null ? null : LocalDate.parse(from), to == null ? null : LocalDate.parse(to));
    }

    private static String str(Object o) {
        if (o == null) return null;
        String s = String.valueOf(o);
        return s.isEmpty() ? null : s;
    }

    @SuppressWarnings("unchecked")
    private static List<Object> list(Object o) {
        return o instanceof List ? (List<Object>) o : Collections.emptyList();
    }
}
