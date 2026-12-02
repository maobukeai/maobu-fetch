package app.maobu.fetch;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import org.json.JSONObject;

/** Reads Android's controls and opens the app's system notification settings on request. */
final class NotificationAccess {
    private NotificationAccess() {}

    static boolean appEnabled(Context context, NotificationManager manager) {
        return manager != null && (Build.VERSION.SDK_INT < 33
                || context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED)
                && manager.areNotificationsEnabled();
    }

    static JSONObject status(Context context) throws Exception {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) throw new IllegalStateException("系统通知服务不可用");
        return NativeEngine.args("appEnabled", appEnabled(context, manager),
                "completed", channelState(manager, TransferNotices.COMPLETED_CHANNEL),
                "failed", channelState(manager, TransferNotices.FAILED_CHANNEL));
    }

    static String channelState(NotificationManager manager, String id) {
        NotificationChannel channel = manager.getNotificationChannel(id);
        if (channel == null) return "not_created";
        return channel.getImportance() == NotificationManager.IMPORTANCE_NONE ? "blocked" : "enabled";
    }

    static Intent settingsIntent(Context context, String channel) {
        if (!channel.isEmpty() && !TransferNotices.COMPLETED_CHANNEL.equals(channel)
                && !TransferNotices.FAILED_CHANNEL.equals(channel)) {
            throw new IllegalArgumentException("通知渠道无效");
        }
        String action = channel.isEmpty() ? Settings.ACTION_APP_NOTIFICATION_SETTINGS : Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS;
        Intent intent = new Intent(action).putExtra(Settings.EXTRA_APP_PACKAGE, context.getPackageName());
        if (!channel.isEmpty()) intent.putExtra(Settings.EXTRA_CHANNEL_ID, channel);
        return intent;
    }

    static void openSettings(MainActivity activity, int reply, String channel) {
        try {
            Intent intent = settingsIntent(activity, channel);
            if (tryOpen(activity, intent)
                    || (!channel.isEmpty() && tryOpen(activity, settingsIntent(activity, "")))
                    || tryOpen(activity, new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.fromParts("package", activity.getPackageName(), null)))) {
                activity.done(reply, true);
            } else {
                activity.fail(reply, "无法打开系统通知设置，请在 Android 设置中找到猫步下载器并管理通知");
            }
        } catch (IllegalArgumentException invalid) { activity.fail(reply, "通知渠道无效"); }
    }

    private static boolean tryOpen(MainActivity activity, Intent intent) {
        try { activity.startActivity(intent); return true; }
        catch (RuntimeException unavailable) { return false; }
    }
}
