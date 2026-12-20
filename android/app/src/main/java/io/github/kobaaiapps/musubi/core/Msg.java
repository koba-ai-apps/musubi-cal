package io.github.kobaaiapps.musubi.core;

import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 頁から橋で来た連絡の type を見分ける（Android に頼らない＝CoreTest で確かめる）。 */
public final class Msg {
    private Msg() {}

    /** 先頭の "type" だけを見る（頁は type を最初の欄に書く）。写し全体を主スレッドで JSON に読まない。 */
    private static final Pattern TYPE_FIRST = Pattern.compile("^\\s*\\{\\s*\"type\"\\s*:\\s*\"([A-Za-z0-9_-]{0,32})\"");
    /** type が先頭に無い時だけ全体を読む上限。これより長い物は読まずに空（＝送る頼み側）へ回す（Relay が裏で読んで断る）。 */
    public static final int SCAN_MAX = 16384;

    /** type（widget・alarms・send・ping など）。無い・読めなければ空。 */
    @SuppressWarnings("unchecked")
    public static String typeOf(String message) {
        if (message == null) return "";
        Matcher m = TYPE_FIRST.matcher(message.length() > 128 ? message.substring(0, 128) : message);
        if (m.find()) return m.group(1);
        if (message.length() > SCAN_MAX) return "";
        try {
            Object o = Json.parse(message);
            Object t = o instanceof Map ? ((Map<String, Object>) o).get("type") : null;
            return t instanceof String ? (String) t : "";
        } catch (RuntimeException e) {
            return "";
        }
    }
}
