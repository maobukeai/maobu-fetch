package app.maobu.fetch;

import android.app.Notification;
import android.app.NotificationManager;
import android.content.Context;
import android.os.Build;
import android.os.SystemClock;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Arrays;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

final class MobileTransferNoticeChecks {
    private MobileTransferNoticeChecks() {}

    static void run(Context context, LoopbackMedia http) throws Exception {
        http.serve("/notice-ready.bin", new byte[] {1, 2, 3});
        http.serve("/notice-failed.bin", (range, auth, cookie, out) -> out.write(
                "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                        .getBytes(StandardCharsets.US_ASCII)));
        NativeEngine.run("settings_save", NativeEngine.args("default_retry_max", 0, "notifications", true,
                "notify_on_complete", true, "completion_sound_enabled", false,
                "notify_on_failure", true, "notify_failure_sound_enabled", true));
        String ready = add(http, "notice-ready.bin");
        String failed = add(http, "notice-failed.bin");
        try {
            Map<String, JSONObject> notices = awaitNotices(ready, failed);
            JSONObject readyNotice = notices.get(ready);
            JSONObject failedNotice = notices.get(failed);
            EngineSmokeRunner.check("completed".equals(readyNotice.getString("kind")) && !readyNotice.getBoolean("sound"),
                    "普通 HTTP 下载完成事件保留静音偏好");
            EngineSmokeRunner.check("failed".equals(failedNotice.getString("kind")) && failedNotice.getBoolean("sound"),
                    "下载失败事件保留失败结果和独立提示音偏好");
            verifySystemNotification(context, readyNotice, failedNotice);
        } finally {
            NativeEngine.run("task_remove", NativeEngine.args("id", ready, "deleteFiles", true));
            NativeEngine.run("task_remove", NativeEngine.args("id", failed, "deleteFiles", true));
        }
    }

    private static String add(LoopbackMedia http, String filename) throws Exception {
        JSONObject task = (JSONObject) NativeEngine.run("task_add", NativeEngine.args(
                "url", http.url("/" + filename), "filename", filename));
        return task.getString("id");
    }

    private static Map<String, JSONObject> awaitNotices(String ready, String failed) throws Exception {
        Map<String, JSONObject> notices = new HashMap<>();
        long deadline = SystemClock.elapsedRealtime() + 12_000;
        while (notices.size() < 2 && SystemClock.elapsedRealtime() < deadline) {
            JSONArray batch = (JSONArray) NativeEngine.run("events", NativeEngine.args("timeoutMs", 500));
            for (int i = 0; i < batch.length(); i++) {
                JSONObject event = batch.getJSONObject(i);
                if (!"system-notification".equals(event.optString("name"))) continue;
                JSONObject payload = event.getJSONObject("payload");
                String id = payload.optString("id");
                if (ready.equals(id) || failed.equals(id)) notices.put(id, payload);
            }
        }
        EngineSmokeRunner.check(notices.size() == 2, "应获取已隔离任务的完成和失败通知");
        return notices;
    }

    private static void verifySystemNotification(Context context, JSONObject ready, JSONObject failed) throws Exception {
        Notification completed = TransferNotices.build(context, ready);
        Notification failure = TransferNotices.build(context, failed);
        EngineSmokeRunner.check("completed".equals(completed.getChannelId()) && completed.actions.length == 2
                && completed.getGroupAlertBehavior() == Notification.GROUP_ALERT_SUMMARY && completed.getGroup() != null,
                "静音完成通知须沿用完成频道并保留文件操作");
        EngineSmokeRunner.check("failed".equals(failure.getChannelId()) && (failure.actions == null || failure.actions.length == 0)
                && failure.contentIntent != null
                && failure.getGroupAlertBehavior() == Notification.GROUP_ALERT_ALL,
                "失败通知进入独立频道，只打开详情并服从系统声音设置");
        failed.put("sound", false);
        Notification silentFailure = TransferNotices.build(context, failed);
        EngineSmokeRunner.check(failure.getChannelId().equals(silentFailure.getChannelId())
                && silentFailure.getGroupAlertBehavior() == Notification.GROUP_ALERT_SUMMARY,
                "切换静音仍尊重原失败频道的系统权限");
        verifyLocalizedCopy(context, ready, failed);
        if (Build.VERSION.SDK_INT < 33) verifyPostedSilently(context, ready, failed);
    }

    private static void verifyLocalizedCopy(Context context, JSONObject ready, JSONObject failed) throws Exception {
        String previous = AndroidUiLanguage.resources(context).getConfiguration().getLocales().get(0).getLanguage();
        try {
            AndroidUiLanguage.set("en");
            Notification english = TransferNotices.build(context, ready);
            EngineSmokeRunner.check("Open".contentEquals(english.actions[0].title)
                            && "Share".contentEquals(english.actions[1].title),
                    "英文通知应本地化文件操作");
            Notification failure = TransferNotices.build(context, failed);
            EngineSmokeRunner.check(failed.getString("body").contentEquals(failure.extras.getCharSequence(Notification.EXTRA_TEXT)),
                    "英文通知保留后端的实际失败详情");

            JSONObject withoutTitle = new JSONObject(ready.toString());
            withoutTitle.remove("title");
            Notification fallback = TransferNotices.build(context, withoutTitle);
            EngineSmokeRunner.check("Download complete".contentEquals(fallback.extras.getCharSequence(Notification.EXTRA_TITLE)),
                    "缺少后端标题时使用英文完成标题");

            AndroidUiLanguage.set("unknown");
            Notification chinese = TransferNotices.build(context, withoutTitle);
            EngineSmokeRunner.check("下载完成".contentEquals(chinese.extras.getCharSequence(Notification.EXTRA_TITLE))
                            && "打开".contentEquals(chinese.actions[0].title)
                            && "分享".contentEquals(chinese.actions[1].title),
                    "未知语言回退到简体中文并保留完成通知动作");
        } finally {
            AndroidUiLanguage.set(previous);
        }
    }

    private static void verifyPostedSilently(Context context, JSONObject ready, JSONObject failed) throws Exception {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (!manager.areNotificationsEnabled()) return;
        String readyId = ready.getString("id"), failedId = failed.getString("id");
        try {
            TransferNotices.post(context, ready);
            TransferNotices.post(context, failed);
            long deadline = SystemClock.elapsedRealtime() + 2500;
            do {
                var notices = Arrays.asList(manager.getActiveNotifications());
                boolean completed = notices.stream().anyMatch(notice -> readyId.equals(notice.getTag())
                        && "completed".equals(notice.getNotification().getChannelId()));
                boolean failure = notices.stream().anyMatch(notice -> failedId.equals(notice.getTag())
                        && "failed".equals(notice.getNotification().getChannelId()));
                if (completed && failure) return;
                SystemClock.sleep(100);
            } while (SystemClock.elapsedRealtime() < deadline);
            EngineSmokeRunner.check(false, "系统应分别收到真实的完成和失败通知");
        } finally {
            manager.cancel(readyId, TransferNotices.RESULT_NOTICE);
            manager.cancel(failedId, TransferNotices.RESULT_NOTICE);
        }
    }
}
