package io.github.kobaaiapps.update;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.widget.Toast;

/**
 * アプリの更新（Updater.install）の答え。「インストール」の確かめが要る時は Android の画面を出す。
 * exported=false＝この知らせは Updater が作った PendingIntent（Android の PackageInstaller が送る）からしか来ない。
 * 画面が前に出ていなければ（取り込み中にホームへ戻った等）裏から画面は開けない（Android 14 から）＝一言だけ出し、
 * もう一度アプリを開いて押してもらう（通知の許可を持たないアプリでも使えるように）。
 */
public class Done extends BroadcastReceiver {
    static String action(Context c) { return c.getPackageName() + ".UPDATE_DONE"; }

    @Override
    @SuppressWarnings("deprecation")          // getParcelableExtra(名前, 型) は Android 13 から（古いスマホは 12 から）
    public void onReceive(Context c, Intent i) {
        if (!action(c).equals(i.getAction())) return;
        Daily.speak(c);
        Updater.Screen sc = Updater.screen();
        int st = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (st == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = i.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm == null) return;
            confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            if (sc != null) {
                c.startActivity(confirm);   // 1.28: 確かめの答えが来るまで Updater.running() は真のまま
            } else {
                int sid = i.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1);   // 確定しないセッションを溜めない（査読 10/31）
                if (sid >= 0) {
                    try {
                        c.getPackageManager().getPackageInstaller().abandonSession(sid);
                    } catch (RuntimeException ignored) {
                    }
                }
                Updater.answered(sid);   // 1.28（査読 R6 軽微7）: 捨てた＝待ちを下ろす（もう一度「更新」を押せる）
                Updater.clean(c);
                Toast.makeText(c, Update.say("アプリを開いて、もう一度「更新」を押してください", "Open the app and tap Update again"), Toast.LENGTH_LONG).show();
            }
            return;
        }
        Updater.answered(i.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1));   // 1.28（査読 R6 軽微7）: 答えが来た＝待ちを下ろす
        Updater.clean(c);
        if (st == PackageInstaller.STATUS_SUCCESS) return;
        String detail = i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
        String msg = st == PackageInstaller.STATUS_FAILURE_ABORTED ? Update.say("更新をキャンセルしました", "Update canceled")
                : Update.say("更新できませんでした（" + st + (detail == null ? "" : "・" + detail) + "）",
                        "Couldn't update (" + st + (detail == null ? "" : ", " + detail) + ")");
        if (sc != null) sc.installResult(msg);
        else if (st != PackageInstaller.STATUS_FAILURE_ABORTED) Toast.makeText(c, msg, Toast.LENGTH_LONG).show();
    }
}
