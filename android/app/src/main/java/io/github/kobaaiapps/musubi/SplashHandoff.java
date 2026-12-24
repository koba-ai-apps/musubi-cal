package io.github.kobaaiapps.musubi;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Insets;
import android.graphics.drawable.Drawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.WindowInsets;
import android.widget.ImageView;

import androidx.browser.customtabs.CustomTabsSession;
import androidx.browser.customtabs.TrustedWebUtils;
import androidx.browser.trusted.TrustedWebActivityIntentBuilder;
import androidx.browser.trusted.splashscreens.SplashScreenParamKey;
import androidx.browser.trusted.splashscreens.SplashScreenVersion;
import androidx.core.content.FileProvider;

import com.google.androidbrowserhelper.trusted.splashscreens.SplashScreenStrategy;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.lang.ref.WeakReference;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 起動画面の絵を Chrome へ渡す（TWA の公式の受け渡し）。Chrome は頁の最初の描きまでその絵を上に出し、薄くして消す
 * ＝アイコンの画面と頁の間に、中身の無い白い画面を挟まない。
 * 部品の PwaWrapperSplashScreenStrategy は使わない: Main の中身を絵に置き換える（setContentView）ので、
 * 「開いています…」「もう一度開く」の案内が出なくなる。Main の窓はもう同じ絵（drawable/launch_bg）。
 * Chrome が対応しない・書けない・渡せない・1 秒で終わらない時は、何も足さずに開く＝起動画面から頁へのフェード（page_in・page_out）。
 */
final class SplashHandoff implements SplashScreenStrategy {
    /** 絵の大きさ。drawable/launch_bg のアイコンと同じ（違うと、Chrome の画面に替わる所で絵が動く）。 */
    private static final int ICON_DP = 288;
    private static final int FADE_MS = 200;
    /** これで渡せなければ絵なしで開く（Main が前に出たままの時の出し直し＝2.5 秒より先に開く）。 */
    private static final long TIMEOUT_MS = 1000;
    private static final ExecutorService IO = Executors.newSingleThreadExecutor();

    private final Context app;
    /** 上下のバーの高さを読む入口の画面（弱い参照＝終わった画面を抱え込まない）。 */
    private final WeakReference<Activity> screen;
    private String provider;

    SplashHandoff(Activity a) {
        app = a.getApplicationContext();
        screen = new WeakReference<>(a);
    }

    /**
     * 上のバーと下のバーの高さの差。Main のアイコンは画面全体の真ん中、Chrome は絵を上下のバーの間の真ん中に置く＝
     * この差の半分だけ下にずれるので、絵の下（差が負なら上）に差の分の余白を足して合わせる。読めなければ 0。
     */
    private int barDifference() {
        Activity a = screen.get();
        WindowInsets in = a == null ? null : a.getWindow().getDecorView().getRootWindowInsets();
        if (in == null) return 0;
        Insets bars = in.getInsets(WindowInsets.Type.systemBars());
        return bars.top - bars.bottom;
    }

    @Override
    public void onTwaLaunchInitiated(String providerPackage, TrustedWebActivityIntentBuilder builder) {
        provider = providerPackage;
    }

    @Override
    public void configureTwaBuilder(TrustedWebActivityIntentBuilder builder, CustomTabsSession session, Runnable onReady) {
        boolean supported = false;
        try {
            supported = provider != null && TrustedWebUtils.areSplashScreensSupported(app, provider, SplashScreenVersion.V1);
        } catch (RuntimeException e) {
            Bridge.note("起動画面の受け渡し: 確かめに失敗 " + e.getClass().getSimpleName());
        }
        if (!supported) {
            Bridge.note("起動画面の受け渡し: この Chrome は対応しない");
            onReady.run();
            return;
        }
        final Handler main = new Handler(Looper.getMainLooper());
        final boolean[] done = {false};    // 主スレッドだけで読み書きする（開くのは一度だけ）
        final Runnable giveUp = () -> {
            if (done[0]) return;
            done[0] = true;
            Bridge.note("起動画面の受け渡し: " + TIMEOUT_MS + "ms で終わらない・絵なしで開く");
            onReady.run();
        };
        main.postDelayed(giveUp, TIMEOUT_MS);
        final int shift = barDifference();    // 画面の値は主スレッドで読む
        IO.execute(() -> {
            final boolean ok = transfer(session, shift);
            main.post(() -> {
                if (done[0]) return;
                done[0] = true;
                main.removeCallbacks(giveUp);
                if (ok) builder.setSplashScreenParams(params());
                Bridge.note("起動画面の受け渡し: 渡した=" + ok);
                onReady.run();
            });
        });
    }

    /** 裏の thread: 絵を files/splash/ に置いて（アプリの入れ替えごとに作り直す）、Chrome へ渡す。 */
    private boolean transfer(CustomTabsSession session, int shift) {
        try {
            File dir = new File(app.getFilesDir(), "splash");
            int px = Math.round(ICON_DP * app.getResources().getDisplayMetrics().density);
            File file = new File(dir, "icon-" + px + "-" + shift + ".png");
            long installed = app.getPackageManager().getPackageInfo(app.getPackageName(), 0).lastUpdateTime;
            if (!file.isFile() || file.lastModified() < installed) {
                if (!dir.isDirectory() && !dir.mkdirs()) return false;
                Bitmap bitmap = Bitmap.createBitmap(px, px + Math.abs(shift), Bitmap.Config.ARGB_8888);
                Drawable icon = app.getDrawable(R.drawable.ic_launcher_foreground);
                int top = Math.max(0, -shift);
                icon.setBounds(0, top, px, top + px);
                icon.draw(new Canvas(bitmap));
                File tmp = new File(dir, file.getName() + ".tmp");
                try (OutputStream out = new FileOutputStream(tmp)) {
                    if (!bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)) return false;
                }
                if (!tmp.renameTo(file)) return false;
            }
            String authority = app.getPackageName() + ".splash";
            allowSelf(FileProvider.getUriForFile(app, authority, file));
            return TrustedWebUtils.transferSplashImage(app, file, authority, provider, session);
        } catch (IOException | android.content.pm.PackageManager.NameNotFoundException | RuntimeException e) {
            Bridge.note("起動画面の受け渡し: 失敗 " + e.getClass().getSimpleName());
            return false;
        }
    }

    /**
     * 新しい Chrome は、絵を受け取る前に「渡してきたアプリ自身に、この絵を読む許しがあるか」を見る（checkUriPermission）。
     * 置き場の持ち主（このアプリ）には、Android が許しの記録を作らないので、いつも断られていた（実機の Chrome 159）。
     * 前方一致（PREFIX）を付けて自分へ許すと、持ち主でも記録が残る。見せる相手は増えない（自分だけ）。
     */
    private void allowSelf(Uri uri) {
        int pid = android.os.Process.myPid(), uid = android.os.Process.myUid(), read = Intent.FLAG_GRANT_READ_URI_PERMISSION;
        boolean before = app.checkUriPermission(uri, pid, uid, read) == PackageManager.PERMISSION_GRANTED;
        if (!before) app.grantUriPermission(app.getPackageName(), uri, read | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
        boolean after = app.checkUriPermission(uri, pid, uid, read) == PackageManager.PERMISSION_GRANTED;
        Bridge.note("起動画面の受け渡し: 自分の読む許し 前=" + before + " 後=" + after);
    }

    private Bundle params() {
        Bundle b = new Bundle();
        b.putString(SplashScreenParamKey.KEY_VERSION, SplashScreenVersion.V1);
        b.putInt(SplashScreenParamKey.KEY_FADE_OUT_DURATION_MS, FADE_MS);
        b.putInt(SplashScreenParamKey.KEY_BACKGROUND_COLOR, app.getColor(R.color.ic_bg));
        b.putInt(SplashScreenParamKey.KEY_SCALE_TYPE, ImageView.ScaleType.CENTER.ordinal());
        return b;
    }
}
