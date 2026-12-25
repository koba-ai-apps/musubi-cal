package io.github.kobaaiapps.musubi;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;

/**
 * ready.json を保存先 URI へ裏スレッドで書き込む JobService（通知は出さない）。
 */
public class BackupJob extends JobService {
    static final int JOB_ID = 0x6b626b70;

    static boolean schedule(Context ctx) {
        return schedule(ctx, 0L);
    }

    /** delayMs が 0 ならすぐ・それより大きければ、その時間の後（再試行）。同じ番号の予約は置き換わる。 */
    static boolean schedule(Context ctx, long delayMs) {
        try {
            JobScheduler js = ctx.getSystemService(JobScheduler.class);
            if (js == null) return false;
            JobInfo.Builder job = new JobInfo.Builder(JOB_ID, new ComponentName(ctx, BackupJob.class));
            if (delayMs > 0) job.setMinimumLatency(delayMs);
            else job.setOverrideDeadline(0);
            return js.schedule(job.build()) == JobScheduler.RESULT_SUCCESS;
        } catch (RuntimeException e) {
            Bridge.note("BackupJob: 予約に失敗 " + e.getClass().getSimpleName());
            return false;
        }
    }

    static void cancel(Context ctx) {
        try {
            JobScheduler js = ctx.getSystemService(JobScheduler.class);
            if (js != null) js.cancel(JOB_ID);
        } catch (RuntimeException ignored) {
            // 既に無い
        }
    }

    @Override
    public boolean onStartJob(JobParameters params) {
        Context app = getApplicationContext();
        if (!Backup.beginJob()) {
            jobFinished(params, false);
            return false;
        }
        Backup.pushState(app);
        new Thread(() -> {
            try {
                Backup.runJob(app);
            } catch (Throwable t) {
                Bridge.note("BackupJob: 予期しない失敗 " + t.getClass().getSimpleName());
            } finally {
                Backup.endJob(app);
                jobFinished(params, false);
            }
        }, "backup-write").start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return false;
    }
}
