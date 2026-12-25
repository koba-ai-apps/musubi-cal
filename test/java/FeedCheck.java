import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.YearMonth;
import java.util.ArrayList;
import java.util.List;

import io.github.kobaaiapps.musubi.core.Feed;
import io.github.kobaaiapps.musubi.core.Month;
import io.github.kobaaiapps.musubi.core.Plan;

/**
 * widget_feed.mjs から呼ばれる確かめ口。頁（engine.js の widgetFeed）が作った本物の写しを、アプリが読む純粋な部品
 * （core の Feed・Plan・Month）に通して、読めた形を1行ずつ返す。Android の部品は使わない（javac だけで動く）。
 * 標準入力は3行1組: 写しの JSON／日付のコンマ区切り／「今日の日付 時刻」（例: 2026-12-20 09:00）。
 * 出力は1組ごとに:
 *   S\t予定数\t家族数\t祝日数\t六曜数\t範囲の始まり\t範囲の終わり\t今日（写しの）\t範囲（月の頭〜月の終わりの升目）
 *   D\t日付\t「題@時刻」を;でつないだ物（その日に掛かる予定・Plan.on の順）
 *   N\t次の予定の題（無ければ null）\t「あと◯分」など
 *   E
 */
public class FeedCheck {
    public static void main(String[] args) throws Exception {
        PrintStream out = new PrintStream(System.out, true, "UTF-8");
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String json;
        while ((json = in.readLine()) != null) {
            String days = in.readLine(), nowLine = in.readLine();
            Feed f = Feed.parse(json);
            LocalDate today = f.today;
            LocalDate[] lo = Month.range(YearMonth.from(today).minusMonths(12)), hi = Month.range(YearMonth.from(today).plusMonths(12));
            out.println("S\t" + f.events.size() + "\t" + f.members.size() + "\t" + f.holidays.size() + "\t" + f.rokuyo.size()
                    + "\t" + f.from + "\t" + f.to + "\t" + f.today + "\t" + lo[0] + "~" + hi[1]);
            for (String d : days.split(",")) {
                if (d.isEmpty()) continue;
                LocalDate day = LocalDate.parse(d);
                List<String> items = new ArrayList<>();
                for (Feed.Ev e : Plan.on(f, day)) items.add(e.title + "@" + (e.birthday ? "誕生日" : e.allDay() ? "終日" : e.startTime));
                out.println("D\t" + d + "\t" + String.join(";", items));
            }
            String[] nt = nowLine.split(" ");
            Feed.Ev nx = Plan.next(f, LocalDate.parse(nt[0]), LocalTime.parse(nt[1]), Plan.NEXT_DAYS);
            out.println("N\t" + (nx == null ? "null" : nx.title) + "\t" + (nx == null ? "" : Plan.until(nx, LocalDate.parse(nt[0]), LocalTime.parse(nt[1]))));
            out.println("E");
        }
    }
}
