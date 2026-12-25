package io.github.kobaaiapps.musubi;

import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.widget.Toast;

/**
 * 自動バックアップの保存先を選ぶ透明の Activity（musubi-backup://pick?k=<使い捨て番号>）。
 * 番号 k が Backup の発行した物と合い期限内の時だけ ACTION_CREATE_DOCUMENT を開く。
 * 回転等で二重に開かない。失敗・キャンセル時は控えを変えず、最後に必ず finish する。
 */
public class BackupPick extends Activity {
    private static final int REQ_PICK = 1001;
    private static final String STATE_LAUNCHED = "io.github.kobaaiapps.musubi.backup_pick.launched";

    private boolean launched;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (savedInstanceState != null) {
            launched = savedInstanceState.getBoolean(STATE_LAUNCHED, false);
            if (!launched) finishQuiet();
            return;
        }
        Intent in = getIntent();
        Uri data = in == null ? null : in.getData();
        if (data != null && !data.isHierarchical()) {
            // 階層の無い URI は getQueryParameter が例外になる（外から直に呼ばれた時）
            Bridge.note("BackupPick: URI の形が違う");
            finishQuiet();
            return;
        }
        String k = data == null ? null : data.getQueryParameter("k");
        if (!Backup.consumeKey(k)) {
            Bridge.note("BackupPick: 番号が合わないか期限切れ");
            Toast.makeText(getApplicationContext(), "保存先を選べませんでした。むす日の設定からもう一度押してください", Toast.LENGTH_LONG).show();
            finishQuiet();
            return;
        }
        Intent pick = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        pick.addCategory(Intent.CATEGORY_OPENABLE);
        pick.setType("application/json");
        pick.putExtra(Intent.EXTRA_TITLE, "musubi-backup.json");
        try {
            launched = true;
            startActivityForResult(pick, REQ_PICK);
        } catch (RuntimeException e) {
            Bridge.note("BackupPick: ファイル選択を開けない " + e.getClass().getSimpleName());
            finishQuiet();
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        outState.putBoolean(STATE_LAUNCHED, launched);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        try {
            if (requestCode != REQ_PICK || resultCode != RESULT_OK || data == null) return;
            Uri uri = data.getData();
            if (uri == null) return;
            int rw = data.getFlags() & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            if ((rw & Intent.FLAG_GRANT_WRITE_URI_PERMISSION) == 0) {
                Bridge.note("BackupPick: 書き込みの許しが無い");
                return;
            }
            try {
                getContentResolver().takePersistableUriPermission(uri, rw);
            } catch (RuntimeException e) {
                Bridge.note("BackupPick: 許しの取得に失敗 " + e.getClass().getSimpleName());
                return;
            }
            Backup.setTarget(this, uri, queryDisplayName(uri));
        } finally {
            finishQuiet();
        }
    }

    private String queryDisplayName(Uri uri) {
        try (Cursor c = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                String n = c.getString(0);
                if (n != null && !n.trim().isEmpty()) return n.trim();
            }
        } catch (RuntimeException ignored) {
            // 表示名が読めない時は既定の名前にする
        }
        return "musubi-backup.json";
    }

    private void finishQuiet() {
        finish();
        if (Build.VERSION.SDK_INT >= 34) overrideActivityTransition(OVERRIDE_TRANSITION_CLOSE, 0, 0);
        else overridePendingTransition(0, 0);
    }
}
