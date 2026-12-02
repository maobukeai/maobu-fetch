package app.maobu.fetch;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.Activity;
import android.app.Instrumentation;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.UiAutomation;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.Settings;
import android.view.KeyEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import static app.maobu.fetch.EngineSmokeRunner.check;

/** Exercises the Android settings bridge and real notification controls on the isolated debug target. */
final class NotificationAccessChecks {
    private static final String ENABLED = "Android 系统允许应用发送通知";
    private static final String BLOCKED = "Android 系统已关闭应用通知";
    private static final String SETTINGS_BUTTON = "document.querySelector('[aria-label=\"系统通知状态\"] button')";

    private NotificationAccessChecks() {}

    static void run(Instrumentation test, Bundle report, boolean testOreoSettings) throws Exception {
        Context context = test.getTargetContext();
        check(context.getPackageName().endsWith(".debug"), "通知权限测试只允许使用隔离的调试应用");
        verifyChannelStates(context);
        MainActivity activity = (MainActivity) test.startActivitySync(new Intent(context, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        try {
            check(activity.primaryWebView() != null, "通知状态测试要求可用的 Android WebView");
            await(test, activity, "!!document.querySelector('.bottomNav button[aria-label=\"下载设置\"]')");
            evaluate(test, activity, "document.querySelector('.bottomNav button[aria-label=\"下载设置\"]').click()");
            await(test, activity, "!!document.querySelector('[aria-label=\"系统通知状态\"]')");
            evaluate(test, activity, "document.querySelector('[aria-label=\"系统通知状态\"]').closest('details').open = true");
            boolean allowed = NotificationAccess.status(activity).getBoolean("appEnabled");
            awaitStatus(test, activity, allowed);
            verifySettingsIntent(test, activity);
            verifyForegroundRefresh(test, activity, allowed);
            if (testOreoSettings) verifyOreoSettings(test, activity, allowed);
            report.putBoolean("notificationAppInitiallyEnabled", allowed);
            report.putBoolean("notificationForegroundRefreshVerified", true);
            report.putBoolean("notificationOreoSystemSettingVerified", testOreoSettings);
            report.putString("result", "Android notification status, channel states and app-scoped recovery intent verified");
        } finally { test.runOnMainSync(activity::finish); }
    }

    private static void verifyChannelStates(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        check(manager != null, "系统通知服务不可用");
        String fixture = "maobu-notification-" + UUID.randomUUID();
        String blocked = fixture + "-blocked";
        check("not_created".equals(NotificationAccess.channelState(manager, fixture)), "未创建渠道应与关闭渠道区分");
        try {
            manager.createNotificationChannel(new NotificationChannel(fixture, "猫步测试", NotificationManager.IMPORTANCE_LOW));
            manager.createNotificationChannel(new NotificationChannel(blocked, "猫步测试（关闭）", NotificationManager.IMPORTANCE_NONE));
            check("enabled".equals(NotificationAccess.channelState(manager, fixture))
                            && "blocked".equals(NotificationAccess.channelState(manager, blocked)),
                    "渠道状态应区分 Android 实际启用和关闭的渠道");
        } finally {
            manager.deleteNotificationChannel(fixture);
            manager.deleteNotificationChannel(blocked);
        }
        Intent channel = NotificationAccess.settingsIntent(context, TransferNotices.FAILED_CHANNEL);
        check(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS.equals(channel.getAction())
                        && context.getPackageName().equals(channel.getStringExtra(Settings.EXTRA_APP_PACKAGE))
                        && TransferNotices.FAILED_CHANNEL.equals(channel.getStringExtra(Settings.EXTRA_CHANNEL_ID)),
                "渠道设置入口必须限定到猫步及所选的通知渠道");
    }

    private static void verifySettingsIntent(Instrumentation test, MainActivity activity) throws Exception {
        AtomicReference<Intent> captured = new AtomicReference<>();
        Instrumentation.ActivityMonitor monitor = new Instrumentation.ActivityMonitor() {
            @Override public Instrumentation.ActivityResult onStartActivity(Intent intent) {
                if (!Settings.ACTION_APP_NOTIFICATION_SETTINGS.equals(intent.getAction())) return null;
                captured.set(new Intent(intent));
                return new Instrumentation.ActivityResult(Activity.RESULT_CANCELED, null);
            }
        };
        test.addMonitor(monitor);
        try {
            clickSettings(test, activity);
            long until = SystemClock.elapsedRealtime() + 3000;
            while (captured.get() == null && SystemClock.elapsedRealtime() < until) SystemClock.sleep(50);
            Intent intent = captured.get();
            check(intent != null && activity.getPackageName().equals(intent.getStringExtra(Settings.EXTRA_APP_PACKAGE))
                            && !intent.hasExtra(Settings.EXTRA_CHANNEL_ID),
                    "点击入口应打开本应用的系统通知设置");
        } finally { test.removeMonitor(monitor); }
    }

    private static void verifyForegroundRefresh(Instrumentation test, MainActivity activity, boolean allowed) throws Exception {
        evaluate(test, activity, "(function() { var reply = window.maobuReply; window.notificationResumeReads = 0;"
                + "window.maobuReply = function(id, result) { var value = result && result.value;"
                + " if (value && typeof value.appEnabled === 'boolean' && typeof value.completed === 'string')"
                + " window.notificationResumeReads++; return reply.apply(this, arguments); }; })()");
        test.runOnMainSync(activity::onResume);
        await(test, activity, "window.notificationResumeReads === 1");
        awaitStatus(test, activity, allowed);
    }

    private static void verifyOreoSettings(Instrumentation test, MainActivity activity, boolean initiallyAllowed) throws Exception {
        check(Build.VERSION.SDK_INT == 26, "真实系统通知开关测试要求独立的 Google API 26 模拟器");
        UiAutomation automation = test.getUiAutomation();
        AccessibilityServiceInfo info = automation.getServiceInfo();
        int originalFlags = info.flags;
        info.flags |= AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS;
        automation.setServiceInfo(info);
        String label = activity.getApplicationInfo().loadLabel(activity.getPackageManager()).toString();
        try {
            clickSettings(test, activity);
            setOreoSwitch(automation, label, !initiallyAllowed);
            pressBack(automation);
            awaitStatus(test, activity, !initiallyAllowed);
        } finally {
            try {
                if (NotificationAccess.status(activity).getBoolean("appEnabled") != initiallyAllowed) {
                    if (oreoSwitch(automation, label) == null) clickSettings(test, activity);
                    setOreoSwitch(automation, label, initiallyAllowed);
                }
                if (oreoSwitch(automation, label) != null) pressBack(automation);
                awaitStatus(test, activity, initiallyAllowed);
            } finally {
                info.flags = originalFlags;
                automation.setServiceInfo(info);
            }
        }
    }

    private static void clickSettings(Instrumentation test, MainActivity activity) throws Exception {
        await(test, activity, "!!(" + SETTINGS_BUTTON + " && !" + SETTINGS_BUTTON + ".disabled)");
        evaluate(test, activity, SETTINGS_BUTTON + ".click()");
    }

    private static void setOreoSwitch(UiAutomation automation, String label, boolean checked) {
        AccessibilityNodeInfo toggle = waitForOreoSwitch(automation, label, null);
        if (toggle.isChecked() != checked) {
            check(toggle.performAction(AccessibilityNodeInfo.ACTION_CLICK), "无法切换猫步的 Android 8 通知开关");
            waitForOreoSwitch(automation, label, checked);
        }
    }

    private static AccessibilityNodeInfo waitForOreoSwitch(UiAutomation automation, String label, Boolean checked) {
        long until = SystemClock.elapsedRealtime() + 6000;
        do {
            AccessibilityNodeInfo toggle = oreoSwitch(automation, label);
            if (toggle != null && (checked == null || toggle.isChecked() == checked)) return toggle;
            SystemClock.sleep(80);
        } while (SystemClock.elapsedRealtime() < until);
        throw new AssertionError("未找到已切换到预期状态的猫步系统通知开关");
    }

    private static AccessibilityNodeInfo oreoSwitch(UiAutomation automation, String label) {
        AccessibilityNodeInfo root = automation.getRootInActiveWindow();
        if (root == null || !"com.android.settings".contentEquals(root.getPackageName())) return null;
        List<AccessibilityNodeInfo> names = root.findAccessibilityNodeInfosByViewId("com.android.settings:id/app_detail_title");
        if (names.size() != 1 || names.get(0).getText() == null || !label.contentEquals(names.get(0).getText())) return null;
        List<AccessibilityNodeInfo> switches = root.findAccessibilityNodeInfosByViewId("com.android.settings:id/switch_bar");
        return switches.size() == 1 && switches.get(0).isCheckable() ? switches.get(0) : null;
    }

    private static void pressBack(UiAutomation automation) {
        long time = SystemClock.uptimeMillis();
        check(automation.injectInputEvent(new KeyEvent(time, time, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_BACK, 0), true)
                        && automation.injectInputEvent(new KeyEvent(time, time, KeyEvent.ACTION_UP, KeyEvent.KEYCODE_BACK, 0), true),
                "无法从系统通知设置返回猫步下载器");
    }

    private static void awaitStatus(Instrumentation test, MainActivity activity, boolean allowed) throws Exception {
        await(test, activity, "document.body.innerText.includes('" + (allowed ? ENABLED : BLOCKED) + "')");
    }

    private static void await(Instrumentation test, MainActivity activity, String expression) throws Exception {
        long until = SystemClock.elapsedRealtime() + 8000;
        do {
            if ("true".equals(evaluate(test, activity, expression))) return;
            SystemClock.sleep(80);
        } while (SystemClock.elapsedRealtime() < until);
        throw new AssertionError("通知设置未显示预期状态");
    }

    private static String evaluate(Instrumentation test, MainActivity activity, String expression) throws InterruptedException {
        ArrayBlockingQueue<String> result = new ArrayBlockingQueue<>(1);
        test.runOnMainSync(() -> activity.primaryWebView().evaluateJavascript(expression, result::offer));
        return result.poll(1, TimeUnit.SECONDS);
    }
}
