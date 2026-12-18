package io.github.kobaaiapps.musubi;

import java.time.DateTimeException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 通知の本文（頁の sync/calendar.js の noticeWhen が作る「題\n12月16日(水) 22:32〜23:32」）を読む。
 * Android の部品に依らない純粋な関数だけ（javac だけで単体試験できる＝test/widget_text.mjs）。
 * 形を変える時は noticeWhen と両方を直す。
 *   2行目の例: 「12月16日(水) 22:32〜23:32」「12月16日(水) 終日」「12月16日(水) 22:32〜12月17日(木) 01:00」
 *   読むのは開始（「〜」より前）だけ。年は書かれないので「今日から見て一番近い将来の年」で補う。
 */
final class NoticeText {
    private NoticeText() {}

    /** 開始の部分: 月日・（曜日）・時刻か「終日」（無ければ日の頭）。 */
    private static final Pattern START = Pattern.compile(
            "^\\s*(\\d{1,2})月(\\d{1,2})日\\s*(?:[(（][日月火水木金土][)）])?\\s*(?:(\\d{1,2}):(\\d{2})|終日)?\\s*$");

    /** 年を補うために先を探す年数（2月29日が閏年まで空く分）。 */
    private static final int YEARS_AHEAD = 8;

    /**
     * 通知の本文から {題, 開始の ISO 8601 の瞬間} を取り出す。題が空・開始が読めない時は null（呼び手は足さない）。
     * nowMs は今（ミリ秒）・zone は予定の時刻を読む時間帯（端末の既定）。
     */
    static String[] parse(CharSequence text, long nowMs, ZoneId zone) {
        if (text == null) return null;
        String[] lines = text.toString().split("\n", 2);
        String title = lines[0].trim();
        if (title.isEmpty() || lines.length < 2) return null;
        String start = startIso(lines[1], nowMs, zone);
        return start == null ? null : new String[] {title, start};
    }

    /** 2行目（「12月16日(水) 22:32〜23:32」の形）の開始を ISO 8601 の瞬間へ。読めなければ null。 */
    static String startIso(String when, long nowMs, ZoneId zone) {
        if (when == null) return null;
        Matcher m = START.matcher(when.split("〜", 2)[0]);
        if (!m.matches()) return null;
        try {
            int month = Integer.parseInt(m.group(1));
            int day = Integer.parseInt(m.group(2));
            LocalTime time = m.group(3) == null ? LocalTime.MIDNIGHT
                    : LocalTime.of(Integer.parseInt(m.group(3)), Integer.parseInt(m.group(4)));
            LocalDate today = Instant.ofEpochMilli(nowMs).atZone(zone).toLocalDate(); // LocalDate.ofInstant は Android 14（API 34）から
            for (int y = today.getYear(); y <= today.getYear() + YEARS_AHEAD; y++) {
                LocalDate d;
                try {
                    d = LocalDate.of(y, month, day);
                } catch (DateTimeException e) {
                    continue;   // その年に無い日（閏年でない年の2月29日）
                }
                if (!d.isBefore(today)) return d.atTime(time).atZone(zone).toInstant().toString();
            }
        } catch (RuntimeException e) {
            // 時刻や月日が範囲外
        }
        return null;
    }
}
