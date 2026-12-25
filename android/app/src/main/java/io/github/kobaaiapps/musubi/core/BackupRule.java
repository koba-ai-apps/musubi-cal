package io.github.kobaaiapps.musubi.core;

import java.io.IOException;
import java.io.InputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.BooleanSupplier;

/** 自動バックアップの判定（Android に頼らない＝CoreTest で確かめる）。 */
public final class BackupRule {
    /** 1 回の書き込みと読み返しを待つ上限。 */
    public static final long IO_TIMEOUT_MS = 3 * 60_000L;
    private static final long[] RETRY_DELAYS_MS = {15 * 60_000L, 60 * 60_000L, 4 * 60 * 60_000L};

    private BackupRule() {}

    /** 予定の件数が、前に書けた件数の半分より少ないか。前の件数が分からなければ false。 */
    public static boolean shrunk(int prev, int next) {
        return prev > 0 && next * 2L < prev;
    }

    /** 再試行を done 回した後、次まで待つ時間。0 はもう再試行しない。 */
    public static long retryDelayMs(int done) {
        return done >= 0 && done < RETRY_DELAYS_MS.length ? RETRY_DELAYS_MS[done] : 0L;
    }

    /** in を読み返して、want と長さもハッシュも同じか。 */
    public static boolean sameContent(byte[] want, InputStream in) throws IOException {
        MessageDigest md = sha256();
        byte[] buf = new byte[65536];
        long len = 0;
        for (int r; (r = in.read(buf)) >= 0; ) {
            len += r;
            if (len > want.length) return false;
            md.update(buf, 0, r);
        }
        return len == want.length && MessageDigest.isEqual(md.digest(), sha256().digest(want));
    }

    /** 時間切れのある仕事。live が false になったら（待つのをやめた後）、保存先へもう書かない。 */
    public interface Work {
        void run(BooleanSupplier live) throws Exception;
    }

    /**
     * work を別の thread で走らせ、ms で終わらなければ TimeoutException。
     * 固まった保存先への呼び出しは止められないので、待つのをやめるだけ（thread は残る）。
     * 後で動き出した thread が新しい中身の上に古い中身を書かないよう、live を false にして知らせ、終わったら late を呼ぶ。
     */
    public static void withTimeout(Work work, long ms, Runnable late) throws Exception {
        AtomicBoolean live = new AtomicBoolean(true);
        FutureTask<Void> task = new FutureTask<>(() -> {
            try {
                work.run(live::get);
            } finally {
                if (!live.get()) late.run();
            }
            return null;
        });
        Thread t = new Thread(task, "backup-io");
        t.setDaemon(true);
        t.start();
        try {
            task.get(ms, TimeUnit.MILLISECONDS);
        } catch (TimeoutException e) {
            live.set(false);
            task.cancel(true);
            throw e;
        } catch (ExecutionException e) {
            Throwable c = e.getCause();
            if (c instanceof Exception) throw (Exception) c;
            if (c instanceof Error) throw (Error) c;
            throw e;
        }
    }

    private static MessageDigest sha256() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
