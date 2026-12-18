package io.github.kobaaiapps.musubi;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.time.Instant;
import java.time.ZoneId;
import java.util.Date;
import java.util.Locale;

/**
 * ホーム画面のウィジェット「次の予定」。頁が橋で送ってきた「今から先の予定（最大5件）」を SharedPreferences に持ち、
 * RemoteViews で描く。押すとアプリ（Main）を開く。
 * 頁が開いた時・変わった時は頁から、閉じている間は通知の委任（FamilyDelegation）から更新する。
 */
public class NextWidget extends AppWidgetProvider {
    private static final String PREFS = "widget";
    private static final String KEY_ITEMS = "items";
    private static final String KEY_SAVED = "savedAt";
    private static final int[] ROWS = {R.id.row0, R.id.row1, R.id.row2, R.id.row3, R.id.row4};

    /** 頁からの {type:'widget', items:[...], at} を保存してウィジェットを描き直す。主スレッドで呼ぶ。 */
    static boolean save(Context ctx, String message) {
        try {
            JSONArray items = new JSONObject(message).optJSONArray("items");
            if (items == null) items = new JSONArray();
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                    .putString(KEY_ITEMS, items.toString())
                    .putLong(KEY_SAVED, System.currentTimeMillis())
                    .apply();
            updateAll(ctx);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * アプリが閉じている間に家族の変更が届いた時（Chrome が通知をこのアプリへ委任して FamilyDelegation が呼ばれた時）、
     * 通知の本文（sw.js が作る「題\n12月16日(水) 22:32〜23:32」・読み方は NoticeText）から予定を1件足して描き直す。
     * 頁を次に開けば頁の一覧で上書きされる。読めない本文は足さない。
     */
    static void addFromNotification(Context ctx, CharSequence text) {
        String[] parsed = NoticeText.parse(text, System.currentTimeMillis(), ZoneId.systemDefault());
        if (parsed == null) return;
        try {
            SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            JSONArray items = new JSONArray(sp.getString(KEY_ITEMS, "[]"));
            JSONObject add = new JSONObject().put("title", parsed[0]).put("start", parsed[1]);
            java.util.List<JSONObject> list = new java.util.ArrayList<>();
            for (int i = 0; i < items.length(); i++) {
                JSONObject it = items.getJSONObject(i);
                // 同じ予定の変更の通知で二重にならないように（題と開始が同じ物は1件）
                if (parsed[0].equals(it.optString("title")) && parsed[1].equals(it.optString("start"))) return;
                list.add(it);
            }
            list.add(add);
            list.sort((a, b) -> Long.compare(order(a), order(b)));
            JSONArray out = new JSONArray();
            for (JSONObject o : list) out.put(o);
            sp.edit().putString(KEY_ITEMS, out.toString()).putLong(KEY_SAVED, System.currentTimeMillis()).apply();
            updateAll(ctx);
        } catch (Exception ignored) {
            // 本文の形が違う時は描き直さない（頁を開いた時に直る）
        }
    }

    private static long order(JSONObject o) {
        long t = parse(o.optString("start", ""));
        return t == 0 ? Long.MAX_VALUE : t;
    }

    static void updateAll(Context ctx) {
        AppWidgetManager m = AppWidgetManager.getInstance(ctx);
        int[] ids = m.getAppWidgetIds(new ComponentName(ctx, NextWidget.class));
        for (int id : ids) m.updateAppWidget(id, build(ctx));
    }

    @Override
    public void onUpdate(Context ctx, AppWidgetManager m, int[] ids) {
        for (int id : ids) m.updateAppWidget(id, build(ctx));
    }

    private static RemoteViews build(Context ctx) {
        RemoteViews v = new RemoteViews(ctx.getPackageName(), R.layout.widget_next);
        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        long saved = sp.getLong(KEY_SAVED, 0);
        v.setTextViewText(R.id.updated, saved == 0 ? "" : new SimpleDateFormat("M/d HH:mm 更新", Locale.JAPAN).format(new Date(saved)));

        // 今から先の予定だけ（描き直しの時にも過ぎた物は外す）
        long now = System.currentTimeMillis();
        int n = 0;
        try {
            JSONArray items = new JSONArray(sp.getString(KEY_ITEMS, "[]"));
            for (int i = 0; i < items.length() && n < ROWS.length; i++) {
                JSONObject it = items.getJSONObject(i);
                long start = parse(it.optString("start", ""));
                if (start != 0 && start < now) continue;
                String when = start == 0 ? it.optString("start", "") : new SimpleDateFormat("M/d HH:mm", Locale.JAPAN).format(new Date(start));
                v.setTextViewText(ROWS[n], when + "  " + it.optString("title", "(題なし)"));
                v.setViewVisibility(ROWS[n], View.VISIBLE);
                n++;
            }
        } catch (Exception e) {
            n = 0;
        }
        for (int i = n; i < ROWS.length; i++) v.setViewVisibility(ROWS[i], View.GONE);
        v.setViewVisibility(R.id.empty, n == 0 ? View.VISIBLE : View.GONE);

        Intent open = new Intent(ctx, Main.class);
        v.setOnClickPendingIntent(R.id.root, PendingIntent.getActivity(ctx, 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        return v;
    }

    /** ISO 8601（例 2026-12-16T07:30:00.000Z）をミリ秒へ。読めなければ 0。 */
    private static long parse(String iso) {
        try {
            return Instant.parse(iso).toEpochMilli();
        } catch (Exception e) {
            return 0;
        }
    }
}
