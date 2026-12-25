package io.github.kobaaiapps.update;

import android.app.Activity;
import android.content.Context;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import java.io.IOException;

/**
 * 2026-12-18: 「更新があります（<版>）」の通知を押した先の小さな画面（公開アプリ・GitHub の道）。
 * 取ってきて確かめ（{@link Updater#update}）、Android のインストールの画面を出す（「インストール」を押すのは人）。
 * 画面が前にある間だけ {@link Updater#setScreen}＝Done がインストールの確認を開ける（裏からは開けない＝Android 14 から）。
 * アプリの画面を通らずに開く＝設定は {@link Daily#load} で読む。
 */
public class Fetch extends Activity implements Updater.Screen {
    private TextView msg;
    private ProgressBar bar;
    private Button allow;
    private volatile boolean started;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        Daily.speak(this);
        setTitle(Update.say("アプリの更新", "App update"));
        int pad = (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, 20, getResources().getDisplayMetrics());
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(pad, pad, pad, pad);
        msg = new TextView(this);
        msg.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(100);
        bar.setIndeterminate(true);
        allow = new Button(this);
        allow.setText(Update.say("設定を開く", "Open settings"));
        allow.setVisibility(View.GONE);
        allow.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                startActivity(Updater.allowInstall(Fetch.this));
            }
        });
        Button close = new Button(this);
        close.setText(Update.say("閉じる", "Close"));
        close.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                finish();
            }
        });
        box.addView(msg);
        box.addView(bar);
        box.addView(allow);
        box.addView(close);
        setContentView(box);
        msg.setText(Update.say("更新を確かめています…", "Checking for updates…"));
    }

    @Override
    protected void onStart() {
        super.onStart();
        Updater.setScreen(this);
    }

    @Override
    protected void onResume() {
        super.onResume();
        Updater.setScreen(this);   // 下の画面の onStop が後から外しても入れ直す
        go();
    }

    @Override
    protected void onStop() {
        Updater.clearScreen(this);
        super.onStop();
    }

    private void go() {
        if (started) return;
        if (!Daily.load(this)) {
            show(Update.say("更新の設定がありません。アプリを開き直してください", "Updates aren't set up. Please reopen the app."), false);
            return;
        }
        if (Updater.running()) {
            show(Updater.confirming() ? Update.say("インストール画面で「インストール」をタップしてください", "Tap “Install” on the install screen")
                    : Update.say("更新しています…", "Updating…"), true);
            return;
        }
        if (!Updater.canInstall(this)) {
            show(Update.say("このアプリからのインストールを許可してください（「設定を開く」→ 許可して戻る）",
                    "Allow installs from this app (tap “Open settings”, allow it, then come back)"), false);
            allow.setVisibility(View.VISIBLE);
            return;
        }
        allow.setVisibility(View.GONE);
        started = true;
        Daily.cancelNotice(this);
        final Context app = getApplicationContext();
        new Thread(new Runnable() {
            public void run() {
                String done;
                try {
                    Updater.update(app, new Updater.Progress() {
                        public void found(final Update.Info i) {
                            post(Update.say("更新があります（" + i.name + "）。ダウンロードしています…", "Update available (" + i.name + "). Downloading…"), -1);
                        }

                        public void at(int percent) {
                            post(Update.say("ダウンロードしています… ", "Downloading… ") + percent + "%", percent);
                        }
                    });
                    done = Update.say("インストール画面で「インストール」をタップしてください", "Tap “Install” on the install screen");
                } catch (IOException ex) {
                    done = Updater.why(ex);
                }
                post(done, 100);
            }
        }, "update-fetch").start();
    }

    private void post(final String text, final int percent) {
        runOnUiThread(new Runnable() {
            public void run() {
                msg.setText(text);
                if (percent < 0) {
                    bar.setIndeterminate(true);
                } else {
                    bar.setIndeterminate(false);
                    bar.setProgress(percent);
                }
            }
        });
    }

    private void show(String text, boolean busy) {
        msg.setText(text);
        bar.setIndeterminate(busy);
        bar.setVisibility(busy ? View.VISIBLE : View.GONE);
    }

    @Override
    public void installResult(final String m) {
        runOnUiThread(new Runnable() {
            public void run() {
                msg.setText(m);
                bar.setVisibility(View.GONE);
            }
        });
    }
}
