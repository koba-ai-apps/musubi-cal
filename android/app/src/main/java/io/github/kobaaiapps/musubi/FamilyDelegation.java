package io.github.kobaaiapps.musubi;

import android.app.Notification;

import androidx.annotation.NonNull;

import com.google.androidbrowserhelper.trusted.DelegationService;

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
        // 本文は「題\n12月16日(水) 22:32〜23:32」（読み方は NoticeText）。削除の通知（「…さんが予定を削除」）は足さない
        CharSequence title = notification.extras.getCharSequence(Notification.EXTRA_TITLE);
        boolean deleted = title != null && title.toString().endsWith("を削除");
        if (!deleted) Widgets.addFromNotification(getApplicationContext(), text);
        return shown;
    }
}
