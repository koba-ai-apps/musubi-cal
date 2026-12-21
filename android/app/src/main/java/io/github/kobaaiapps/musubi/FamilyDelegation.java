package io.github.kobaaiapps.musubi;

import android.app.Notification;

import androidx.annotation.NonNull;

import com.google.androidbrowserhelper.trusted.DelegationService;

import io.github.kobaaiapps.musubi.core.NoticeEdit;

/**
 * 通知の委任の受け口（部品の DelegationService を継ぐ）。Chrome が Web Push の通知をこのアプリの名前で出す時に呼ばれる＝
 * アプリが閉じていても呼ばれるので、ついでにホーム画面のウィジェットへ届いた予定を足す。
 * 委任が効く条件は android/README.md の「通知の委任の4条件」（4＝SMALL_ICON は PNG）。
 */
public class FamilyDelegation extends DelegationService {
    @Override
    public boolean onNotifyNotificationWithChannel(@NonNull String platformTag, int platformId,
                                                   @NonNull Notification notification, @NonNull String channelName) {
        boolean shown = super.onNotifyNotificationWithChannel(platformTag, platformId, notification, channelName);
        CharSequence text = notification.extras.getCharSequence(Notification.EXTRA_BIG_TEXT);
        if (text == null) text = notification.extras.getCharSequence(Notification.EXTRA_TEXT);
        // 題「{名前}さんが予定を追加／変更／削除」・本文「題\n12月16日(水) 22:32〜23:32」・tag 'ev-{予定の id}'（頁の sw.js・読み方は NoticeText と core/NoticeEdit）。
        // 追加・変更・削除をウィジェットの控えへ反映する（参加の申し込み等、予定の通知でない物は何もしない）
        CharSequence title = notification.extras.getCharSequence(Notification.EXTRA_TITLE);
        String action = NoticeEdit.actionOf(title);
        if (action != null) Widgets.applyNotification(getApplicationContext(), action, platformTag, text);
        return shown;
    }
}
