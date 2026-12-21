package io.github.kobaaiapps.musubi.core;

import java.net.URI;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;

/**
 * 押した日を開く（ホーム画面のウィジェット → アプリ → 頁）。ウィジェットは起動の URL に ?d=YYYY-MM-DD を付けた住所で Main を開き、
 * Main はその日付だけを読んで、起動の URL（組む時に決まる住所）から作り直した URL で頁（TWA）を開く＝渡された住所そのものは開かない
 * （Main は他のアプリからも https の VIEW で呼べるため）。頁は ?d= を読んでその日を選び、URL から外す（web/ui/app.js の takeLaunchDay）。
 * Android に頼らない純粋な関数（CoreTest で確かめる）。
 */
public final class DayLink {
    private DayLink() {}

    public static final String PARAM = "d";

    /** 頁が受ける年の範囲（web/ui/app.js の takeLaunchDay と同じ）。 */
    private static final int YEAR_MIN = 1970, YEAR_MAX = 2100;

    /** "2026-12-21" の形だけ受ける（月・日が足りない・存在しない日・範囲の外・前後の余計な字は null）。 */
    public static LocalDate parse(String s) {
        if (s == null || s.length() != 10) return null;
        for (int i = 0; i < 10; i++) {
            char c = s.charAt(i);
            if (i == 4 || i == 7 ? c != '-' : c < '0' || c > '9') return null;
        }
        try {
            LocalDate d = LocalDate.parse(s);
            return d.getYear() < YEAR_MIN || d.getYear() > YEAR_MAX ? null : d;
        } catch (DateTimeParseException e) {
            return null;
        }
    }

    /** 起動の URL にその日を付けた住所（起動の URL に問い合わせがあれば & で足す・# 以降は付けない）。 */
    public static String url(String startUrl, LocalDate d) {
        String base = startUrl;
        int hash = base.indexOf('#');
        if (hash >= 0) base = base.substring(0, hash);
        return base + (base.indexOf('?') >= 0 ? "&" : "?") + PARAM + "=" + d;
    }

    /** 押された intent の住所（data）から日付だけを読む。住所が無い・日付が無い・読めなければ null。 */
    public static LocalDate dayOf(String data) {
        if (data == null || data.length() > 2048) return null;
        String q;
        try {
            q = new URI(data).getRawQuery();
        } catch (java.net.URISyntaxException e) {
            return null;
        }
        if (q == null) return null;
        for (String kv : q.split("&")) {
            if (kv.startsWith(PARAM + "=")) return parse(kv.substring(PARAM.length() + 1));     // 最初の d だけ見る
        }
        return null;
    }

    /** 頁を開く住所: 押された日があれば起動の URL にその日を付けた物・無ければ起動の URL そのまま。 */
    public static String target(String startUrl, String data) {
        LocalDate d = dayOf(data);
        return d == null ? startUrl : url(startUrl, d);
    }
}
