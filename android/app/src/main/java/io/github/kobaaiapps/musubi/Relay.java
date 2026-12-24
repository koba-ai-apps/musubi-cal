package io.github.kobaaiapps.musubi;

import android.content.Context;
import android.util.Base64;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.Locale;

/**
 * 頁から来た連絡を処理する。頁は暗号化と署名まで済ませてある。ここは POST するだけ（本文は触らない）。
 *   {"type":"send","reqId":"r1","endpoint":"https://...","headers":{...},"bodyBase64":"..."}
 *     → {"type":"result","reqId":"r1","ok":true,"status":201,"body":"頭300バイト"}
 *       断った時・つなげなかった時は ok=false と error（status は 0）
 *   {"type":"ping","reqId":"p1"} → {"type":"pong","reqId":"p1"}
 * 呼ぶ側はバックグラウンドのスレッドで呼ぶこと（通信をする）。
 */
final class Relay {
    private static final int MAX_BODY = 4096;      // Web Push の本文の上限
    private static final int HEAD_BYTES = 300;
    // 頁から受け取ってよいヘッダ（Web Push が使う物だけ）
    private static final String[] HEADERS = {"authorization", "content-encoding", "content-type", "ttl", "urgency", "topic"};

    private Relay() {}

    static String handle(String text) {
        return handle(null, text);
    }

    static String handle(Context ctx, String text) {
        String reqId = "";
        try {
            JSONObject in = new JSONObject(text);
            reqId = in.optString("reqId", "");
            String type = in.optString("type", "");
            if ("ping".equals(type)) return new JSONObject().put("type", "pong").put("reqId", reqId).toString();
            if (Backup.isBackupType(type)) return ctx == null ? null : Backup.handle(ctx, type, in);
            if (!"send".equals(type)) return fail(reqId, "知らない種類です: " + type);
            return send(reqId, in);
        } catch (JSONException e) {
            return fail(reqId, "JSON が読めません");
        } catch (Exception e) {
            return fail(reqId, e.getClass().getSimpleName() + ": " + String.valueOf(e.getMessage()));
        }
    }

    /** 送り先を確かめて（許可外は断る）POST し、結果の JSON を返す。 */
    private static String send(String reqId, JSONObject in) throws Exception {
        String endpoint = in.optString("endpoint", "");
        String refuse = Allow.check(endpoint);
        if (refuse != null) return fail(reqId, "断りました: " + refuse);

        JSONObject hs = in.optJSONObject("headers");
        if (hs == null) return fail(reqId, "headers がありません");
        byte[] body;
        try {
            body = Base64.decode(in.optString("bodyBase64", ""), Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
            return fail(reqId, "bodyBase64 が不正です");
        }
        if (body.length == 0 || body.length > MAX_BODY) return fail(reqId, "本文の大きさが不正です（" + body.length + " バイト）");

        HttpURLConnection c = (HttpURLConnection) new URL(endpoint).openConnection();
        try {
            c.setRequestMethod("POST");
            c.setConnectTimeout(10000);
            c.setReadTimeout(15000);
            c.setInstanceFollowRedirects(false);   // 許可していないホストへ飛ばされないように
            c.setUseCaches(false);
            c.setDoOutput(true);
            for (Iterator<String> it = hs.keys(); it.hasNext(); ) {
                String name = it.next();
                String value = hs.optString(name, "");
                if (!headerAllowed(name)) return fail(reqId, "許可していないヘッダです: " + name);
                if (value.indexOf('\r') >= 0 || value.indexOf('\n') >= 0) return fail(reqId, "ヘッダの値が不正です: " + name);
                c.setRequestProperty(name, value);
            }
            c.setFixedLengthStreamingMode(body.length);
            try (OutputStream os = c.getOutputStream()) {
                os.write(body);
            }
            int status = c.getResponseCode();
            InputStream is = status >= 400 ? c.getErrorStream() : c.getInputStream();
            String head = is == null ? "" : readHead(is);
            return new JSONObject().put("type", "result").put("reqId", reqId).put("ok", true)
                    .put("status", status).put("body", head).toString();
        } finally {
            c.disconnect();
        }
    }

    private static boolean headerAllowed(String name) {
        String n = name.toLowerCase(Locale.ROOT);
        for (String h : HEADERS) if (h.equals(n)) return true;
        return false;
    }

    private static String readHead(InputStream is) throws java.io.IOException {
        try (InputStream in = is) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[512];
            int n;
            while (out.size() < HEAD_BYTES && (n = in.read(buf)) > 0) out.write(buf, 0, Math.min(n, HEAD_BYTES - out.size()));
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static String fail(String reqId, String error) {
        try {
            return new JSONObject().put("type", "result").put("reqId", reqId).put("ok", false)
                    .put("status", 0).put("error", error).toString();
        } catch (JSONException e) {
            return "{\"type\":\"result\",\"ok\":false,\"status\":0}";
        }
    }
}
