package io.github.kobaaiapps.update;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;

import java.io.IOException;
import java.util.Locale;

/**
 * 2026-12-18: 公開アプリ（GitHub の道＝{@link Release#on}）の「開いた時と1日1回」の確かめと「更新があります（<版>）」の通知。
 *
 * 1日1回は JobScheduler（ネットがある時だけ＝Wi-Fi でもモバイル回線でも・電池が少ない時は待つ・時刻は Android が電池に合わせて寄せる）。
 * 開いた時（{@link #atOpen}）は 1時間に1回まで（未認証の API は1時間60回まで）。
 * 新しい版があれば通知を1回（同じ版では2度出さない＝出した版を覚える）。押すと {@link Fetch}（取ってきて確かめ、インストールの画面）。
 * 通知の許可が無い（Android 13〜で断られた）時は出さず、出した事にもしない（許可された後の確かめで出す）。
 * 確かめに要る設定（repo・アプリの名前）は開いた時に覚える＝1日1回の確かめと通知から開いた画面は、アプリの画面を通らずに動く。
 * 必要な manifest の行は {@link Updater} の頭の例。
 */
public class Daily extends JobService {
    /** JobScheduler の番号（アプリの中で一意・この部品が使う）。 */
    static final int JOB = 0x6b757064;
    private static final int NOTE = 0x6b757064;
    private static final String CHANNEL = "app_update";
    /** Updater の "update"（forgetOldKey が中を全部消す）とは別にする。 */
    private static final String PREFS = "update_release";
    static final long DAY = 24L * 60 * 60 * 1000;
    static final long OPEN_GAP = 60L * 60 * 1000;

    private static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    /** 覚えた設定を読む（アプリの画面を通らずに起きた時・形が違えば切のまま）。GitHub の道なら真。 */
    static boolean load(Context c) {
        if (Release.on()) return true;
        SharedPreferences s = prefs(c);
        try {
            Release.use(s.getString("repo", ""), s.getString("app", ""));
        } catch (IllegalArgumentException ex) {
            return false;
        }
        return Release.on();
    }

    /**
     * 画面の文の言葉を決める（English は公開アプリの道だけ・アプリの言葉の選びがあれば先・無ければ端末の言語）。
     * 更新の道の設定（{@link Release}）は変えない。
     */
    static void speak(Context c) {
        SharedPreferences s = prefs(c);
        boolean pub = Release.on() || !s.getString("repo", "").isEmpty();
        Update.english(Update.englishFor(pub, s.getString("lang", ""), Locale.getDefault().getLanguage()));
    }

    static void language(Context c, String choice) {
        prefs(c).edit().putString("lang", choice == null ? "" : choice).apply();
        speak(c);
    }

    /**
     * アプリを開いた時に1回（起動の Activity の onCreate・{@link Release#use} の後）。GitHub の道でなければ、前の予約と覚えた設定を消すだけ（配り口の道は今までどおり）。
     * GitHub の道なら: 設定を覚える・1日1回を予約・通知の許可を1回だけ聞く（Android 13〜）・前の確かめから1時間たっていれば裏で確かめる。
     */
    public static void atOpen(Activity a, boolean askNotify) {
        final Context c = a.getApplicationContext();
        SharedPreferences s = prefs(c);
        if (!Release.on()) {
            if (s.contains("repo")) {
                try {
                    c.getSystemService(JobScheduler.class).cancel(JOB);
                } catch (RuntimeException ignored) {
                }
                s.edit().clear().apply();
            }
            return;
        }
        if (!Release.repo().equals(s.getString("repo", "")) || !Release.app().equals(s.getString("app", "")))
            s.edit().putString("repo", Release.repo()).putString("app", Release.app()).remove("noticed").apply();
        speak(c);
        schedule(c);
        if (askNotify && Build.VERSION.SDK_INT >= 33 && !s.getBoolean("asked", false)
                && a.checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
            s.edit().putBoolean("asked", true).apply();
            try {
                a.requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, JOB & 0xffff);
            } catch (RuntimeException ignored) {
            }
        }
        long now = System.currentTimeMillis(), last = s.getLong("last", 0);
        if (now >= last && now - last < OPEN_GAP) return;
        new Thread(new Runnable() {
            public void run() {
                check(c);
            }
        }, "update-check").start();
    }

    /** 1日1回の予約（済んでいれば何もしない）。manifest に Daily が無い等で予約できなければ黙る（開いた時の確かめは動く）。 */
    static void schedule(Context c) {
        try {
            JobScheduler js = c.getSystemService(JobScheduler.class);
            if (js.getPendingJob(JOB) != null) return;
            JobInfo.Builder b = new JobInfo.Builder(JOB, new ComponentName(c, Daily.class))
                    .setPeriodic(DAY, 6L * 60 * 60 * 1000)
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setRequiresBatteryNotLow(true);
            if (c.checkSelfPermission("android.permission.RECEIVE_BOOT_COMPLETED") == PackageManager.PERMISSION_GRANTED) b.setPersisted(true);
            js.schedule(b.build());
        } catch (RuntimeException ignored) {
        }
    }

    /** 確かめて、新しい版で まだ知らせていなければ通知（裏の thread で呼ぶ）。届かない・断られた時は黙る。 */
    static void check(Context c) {
        if (!load(c) || Updater.running()) return;
        speak(c);
        SharedPreferences s = prefs(c);
        s.edit().putLong("last", System.currentTimeMillis()).apply();
        Update.Info i;
        try {
            i = Updater.checkRelease(c, Release.repo(), Release.app());
        } catch (IOException | RuntimeException ex) {
            return;
        }
        if (i == null || i.name.equals(s.getString("noticed", ""))) return;
        if (notice(c, i)) s.edit().putString("noticed", i.name).apply();
    }

    /** 「更新があります（<版>）」の通知（出せたら真）。 */
    static boolean notice(Context c, Update.Info i) {
        if (Build.VERSION.SDK_INT >= 33
                && c.checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) return false;
        try {
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, Update.say("アプリの更新", "App updates"), NotificationManager.IMPORTANCE_DEFAULT));
            PendingIntent tap = PendingIntent.getActivity(c, 0, new Intent(c, Fetch.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            Notification n = new Notification.Builder(c, CHANNEL)
                    .setSmallIcon(android.R.drawable.stat_sys_download)
                    .setContentTitle(Update.say("更新があります（" + i.name + "）", "Update available (" + i.name + ")"))
                    .setContentText(Update.say("タップするとダウンロードしてインストールします", "Tap to download and install"))
                    .setContentIntent(tap)
                    .setAutoCancel(true)
                    .build();
            nm.notify(NOTE, n);
            return true;
        } catch (RuntimeException ex) {
            return false;
        }
    }

    /** 自動の確認を切った時（アプリの設定の切り替え）: 1日1回の予約と出ている通知を消す。覚えた設定は残す＝{@link #atOpen} で予約し直す。 */
    static void off(Context c) {
        try {
            c.getSystemService(JobScheduler.class).cancel(JOB);
        } catch (RuntimeException ignored) {
        }
        cancelNotice(c);
    }

    /** 通知を下ろす（取り込みを始めた時）。 */
    static void cancelNotice(Context c) {
        try {
            c.getSystemService(NotificationManager.class).cancel(NOTE);
        } catch (RuntimeException ignored) {
        }
    }

    @Override
    public boolean onStartJob(final JobParameters p) {
        final Context c = getApplicationContext();
        new Thread(new Runnable() {
            public void run() {
                try {
                    check(c);
                } finally {
                    jobFinished(p, false);
                }
            }
        }, "update-daily").start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters p) {
        return false;   // 次の日にまた確かめる
    }
}
