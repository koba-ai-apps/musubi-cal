package io.github.kobaaiapps.musubi;

import java.net.MalformedURLException;
import java.net.URL;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * 送り先の許可。頁から来た endpoint が次のどれかの時だけ送る（それ以外は断る）:
 *   https で、ホストが fcm.googleapis.com・updates.push.services.mozilla.com・web.push.apple.com の完全一致、
 *   または *.notify.windows.com。ユーザー名付き・443 以外のポートは断る。
 * Android の部品を使わない（Java だけ）ので、単体で試験できる。
 */
final class Allow {
    private static final Pattern HOST = Pattern.compile("[a-z0-9]([a-z0-9.-]*[a-z0-9])?");

    private Allow() {}

    /** 許可なら null、断るなら理由（日本語）を返す。 */
    static String check(String endpoint) {
        if (endpoint == null || endpoint.isEmpty()) return "endpoint がありません";
        if (endpoint.length() > 2048) return "endpoint が長すぎます";
        URL u;
        try {
            u = new URL(endpoint);
        } catch (MalformedURLException e) {
            return "endpoint が URL ではありません";
        }
        if (!"https".equals(u.getProtocol())) return "https 以外は断ります";
        if (u.getUserInfo() != null) return "ユーザー名付きの URL は断ります";
        if (u.getPort() != -1 && u.getPort() != 443) return "443 以外のポートは断ります";
        String host = u.getHost() == null ? "" : u.getHost().toLowerCase(Locale.ROOT);
        if (!HOST.matcher(host).matches()) return "ホスト名が不正です";
        if (host.equals("fcm.googleapis.com")
                || host.equals("updates.push.services.mozilla.com")
                || host.equals("web.push.apple.com")) return null;
        String win = ".notify.windows.com";
        if (host.endsWith(win) && host.length() > win.length()) return null;
        return "許可していないホストです: " + host;
    }
}
