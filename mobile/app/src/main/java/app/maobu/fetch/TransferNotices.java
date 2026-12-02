package app.maobu.fetch;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.res.Resources;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.text.TextUtils;
import org.json.JSONObject;

final class TransferNotices {
    static final int RESULT_NOTICE = 101;
    static final String ACTION_DETAILS = "app.maobu.fetch.COMPLETED";
    static final String COMPLETED_CHANNEL = "completed", FAILED_CHANNEL = "failed";

    private TransferNotices() {}

    static void post(Context context, JSONObject payload) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (!NotificationAccess.appEnabled(context, manager)) return;
        Notification notice = build(context, payload);
        if (notice == null) return;
        String channel = notice.getChannelId();
        Resources strings = AndroidUiLanguage.resources(context);
        syncChannel(manager, channel, strings.getString(channelLabel(channel)),
                NotificationManager.IMPORTANCE_DEFAULT, true);
        manager.notify(payload.optString("id"), RESULT_NOTICE, notice);
    }

    static void refreshChannelLabels(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        Resources strings = AndroidUiLanguage.resources(context);
        syncChannel(manager, COMPLETED_CHANNEL, strings.getString(R.string.transfer_completed),
                NotificationManager.IMPORTANCE_DEFAULT, false);
        syncChannel(manager, FAILED_CHANNEL, strings.getString(R.string.transfer_failed),
                NotificationManager.IMPORTANCE_DEFAULT, false);
    }

    static void syncChannel(NotificationManager manager, String id, String label, int importance, boolean create) {
        if (manager == null) return;
        NotificationChannel channel = manager.getNotificationChannel(id);
        if (channel == null) {
            if (create) manager.createNotificationChannel(new NotificationChannel(id, label, importance));
        } else if (!TextUtils.equals(channel.getName(), label)) {
            channel.setName(label);
            manager.createNotificationChannel(channel);
        }
    }

    private static int channelLabel(String outcome) {
        return COMPLETED_CHANNEL.equals(outcome) ? R.string.transfer_completed : R.string.transfer_failed;
    }

    static Notification build(Context context, JSONObject payload) {
        String id = payload.optString("id");
        String outcome = payload.optString("kind", COMPLETED_CHANNEL);
        boolean completed = COMPLETED_CHANNEL.equals(outcome);
        if (id.isEmpty() || (!completed && !FAILED_CHANNEL.equals(outcome))) return null;
        Resources strings = AndroidUiLanguage.resources(context);
        Notification.Builder notice = new Notification.Builder(context, outcome)
                .setSmallIcon(completed ? android.R.drawable.stat_sys_download_done : android.R.drawable.stat_notify_error)
                .setContentTitle(payload.optString("title", strings.getString(channelLabel(outcome))))
                .setContentText(payload.optString("body"))
                .setAutoCancel(true).setOnlyAlertOnce(true)
                .setContentIntent(taskIntent(context, id, ACTION_DETAILS, outcome));
        if (!payload.optBoolean("sound", completed)) {
            // Silence this notification without replacing or bypassing the user's OS notification channel.
            notice.setGroup("maobu-quiet-" + outcome + "-" + id)
                    .setGroupAlertBehavior(Notification.GROUP_ALERT_SUMMARY);
        }
        if (completed) {
            notice.addAction(fileAction(context, id, TransferService.ACTION_OPEN_TASK, "open",
                    strings.getString(R.string.transfer_open), android.R.drawable.ic_menu_view));
            notice.addAction(fileAction(context, id, TransferService.ACTION_SHARE_TASK, "share",
                    strings.getString(R.string.transfer_share), android.R.drawable.ic_menu_share));
        }
        return notice.build();
    }

    private static Notification.Action fileAction(Context context, String id, String action, String host,
                                                   String title, int icon) {
        return new Notification.Action.Builder(Icon.createWithResource(context, icon), title,
                taskIntent(context, id, action, host)).build();
    }

    private static PendingIntent taskIntent(Context context, String id, String action, String host) {
        Uri data = new Uri.Builder().scheme("maobu-task").authority(host).appendPath(id).build();
        Intent target = new Intent(context, MainActivity.class).setAction(action).setData(data)
                .putExtra(TransferService.EXTRA_TASK_ID, id).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(context, 0, target,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }
}
