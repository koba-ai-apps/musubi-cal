package io.github.kobaaiapps.musubi;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.time.ZoneId;

/**
 * widget_text.mjs から呼ばれる確かめ口。NoticeText（アプリのウィジェットが通知の本文を読む純粋な関数）を、
 * 標準入力の各行「今のミリ秒<TAB>本文（改行は \n と書く）」で呼び、「題<TAB>開始の ISO」か「null」を1行ずつ返す。
 * 時間帯は Asia/Tokyo 固定（端末の既定に左右されない）。Android の部品は使わない（javac だけで動く）。
 */
public class WidgetTextCheck {
    public static void main(String[] args) throws Exception {
        PrintStream out = new PrintStream(System.out, true, "UTF-8");
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        ZoneId zone = ZoneId.of("Asia/Tokyo");
        String line;
        while ((line = in.readLine()) != null) {
            int tab = line.indexOf('\t');
            long now = Long.parseLong(line.substring(0, tab));
            String body = line.substring(tab + 1).replace("\\n", "\n");
            String[] r = NoticeText.parse(body, now, zone);
            out.println(r == null ? "null" : r[0] + "\t" + r[1]);
        }
    }
}
