package app.maobu.fetch;

import android.app.Instrumentation;
import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

/** Changes only the isolated emulator's standard test Wi-Fi network, then restores its override. */
final class BackgroundMeteredChecks {
    private static final String WIFI = "AndroidWifi";

    private BackgroundMeteredChecks() {}

    static void run(Instrumentation test, LoopbackMedia http, Bundle result) throws Exception {
        EngineSmokeRunner.check("1".equals(shell(test, "getprop ro.kernel.qemu"))
                || "1".equals(shell(test, "getprop ro.boot.qemu")), "此测试只在隔离 Android 模拟器执行");
        Context context = test.getTargetContext().getApplicationContext();
        ConnectivityManager manager = context.getSystemService(ConnectivityManager.class);
        NetworkCapabilities caps = manager.getNetworkCapabilities(manager.getActiveNetwork());
        EngineSmokeRunner.check(caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI), "测试需使用当前模拟器 Wi-Fi");
        String originalOverride = wifiOverride(test);
        EngineSmokeRunner.check(originalOverride != null, "内置模拟 Wi-Fi 缺少一致的初始计量配置");
        TransferRuntime.init(context);
        assertIdle();
        boolean originalUpdates = AppUpdater.updatePrefsGet(context).optBoolean("auto_check_update", true);
        boolean originalPause = settings().optBoolean("metered_auto_pause", true);
        MainActivity activity = null;
        String task = "";
        String freshTask = "";
        try {
            AppUpdater.updatePrefsSet(context, NativeEngine.args("auto_check_update", false));
            setAutoPause(true);
            switchWifi(test, manager, "false", "启动下载前");
            activity = (MainActivity) test.startActivitySync(new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            await(() -> MainActivity.visible, "下载界面未进入前台");
            task = addTransfer(context, http);
            final String id = task;
            await(() -> "downloading".equals(status(id)) && TransferRuntime.task(id).optLong("downloaded_bytes") > 0,
                    "回环下载未写入数据");
            await(TransferService::isRunning, "缺少真实前台下载服务");
            final MainActivity running = activity;
            test.runOnMainSync(() -> running.moveTaskToBack(true));
            await(() -> !MainActivity.visible && TransferRuntime.observer == null && TransferService.isRunning(),
                    "Activity 未进入后台或下载服务已退出");

            switchWifi(test, manager, "true", "应用进入后台后");
            await(() -> "paused-by-metered".equals(status(id)), "后台切到计量网络后未暂停下载");
            JSONObject paused = TransferRuntime.task(id);
            EngineSmokeRunner.check(paused.optLong("downloaded_bytes") > 0 && paused.optInt("active_connections") == 0,
                    "计量暂停须保留分片并关闭连接");

            freshTask = addTransfer(context, http);
            final String newlyStarted = freshTask;
            await(() -> "paused-by-metered".equals(status(newlyStarted)), "计量状态未变化时，新进入下载的任务也应暂停");

            NativeEngine.run("task_action", NativeEngine.args("id", id, "action", "resume"));
            await(() -> "downloading".equals(status(id)) && settings().optBoolean("user_resumed_after_metered"),
                    "用户应可在同一计量网络继续下载");
            TransferRuntime.refreshNetwork();
            settleCommands();
            EngineSmokeRunner.check("downloading".equals(status(id)), "刷新计量状态时应保留手动继续");

            switchWifi(test, manager, "false", "离开计量网络");
            await(() -> !settings().optBoolean("user_resumed_after_metered"), "非计量网络须清除旧豁免");
            setAutoPause(false);
            switchWifi(test, manager, "true", "关闭自动暂停后");
            settleCommands();
            EngineSmokeRunner.check("downloading".equals(status(id)), "关闭自动暂停后仍须继续下载");
            result.putString("meteredBackground", "后台 Wi-Fi 变化和计量中新启动的任务均已暂停，手动继续和关闭策略有效");
        } finally {
            try {
                if (!task.isEmpty()) NativeEngine.run("task_remove", NativeEngine.args("id", task, "deleteFiles", true));
                if (!freshTask.isEmpty()) NativeEngine.run("task_remove", NativeEngine.args("id", freshTask, "deleteFiles", true));
                if (activity != null) test.runOnMainSync(activity::finish);
                setAutoPause(originalPause);
                AppUpdater.updatePrefsSet(context, NativeEngine.args("auto_check_update", originalUpdates));
            } finally {
                switchWifi(test, manager, originalOverride, "恢复初始 Wi-Fi 配置");
            }
        }
    }

    private static String addTransfer(Context context, LoopbackMedia http) throws Exception {
        String name = "metered-background-" + UUID.randomUUID() + ".bin";
        http.serve("/" + name, LoopbackMedia.RANGE_FILE);
        return MobileCommands.add(context, NativeEngine.args("url", http.url("/" + name), "filename", name,
                "connection_count", 1, "per_task_speed_limit", 16 * 1024)).getString("id");
    }

    private static void assertIdle() throws Exception {
        JSONArray rows = (JSONArray) NativeEngine.run("tasks_list", new JSONObject());
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.getJSONObject(i);
            EngineSmokeRunner.check(!TransferRuntime.transferring(row) && !"scheduled".equals(row.optString("status")),
                    "此测试需要无进行中或计划下载的独立应用数据");
        }
    }

    private static JSONObject settings() throws Exception {
        return (JSONObject) NativeEngine.run("settings_get", new JSONObject());
    }

    private static void setAutoPause(boolean value) throws Exception {
        NativeEngine.run("settings_save", NativeEngine.args("metered_auto_pause", value));
        TransferRuntime.setMeteredAutoPause(value);
        settleCommands();
    }

    private static void settleCommands() throws Exception {
        TransferRuntime.commands.submit(() -> {}).get(5, TimeUnit.SECONDS);
    }

    private static String status(String task) {
        JSONObject state = TransferRuntime.task(task);
        return state == null ? "" : state.optString("status");
    }

    private static boolean matchesWifi(ConnectivityManager manager, boolean metered) {
        NetworkCapabilities caps = manager.getNetworkCapabilities(manager.getActiveNetwork());
        return caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) != metered;
    }

    private static String networkDetails(ConnectivityManager manager) {
        NetworkCapabilities caps = manager.getNetworkCapabilities(manager.getActiveNetwork());
        String system = caps == null ? "offline"
                : (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ? "Wi-Fi" : "非 Wi-Fi")
                + " metered=" + !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED);
        TransferNetwork.State state = TransferRuntime.currentNetwork();
        return "系统=" + system + "，运行时 online=" + state.online + " metered=" + state.metered;
    }

    private interface Check { boolean ready() throws Exception; }

    private static void await(Check check, String message) throws Exception {
        if (!waitUntil(check, 12_000)) throw new AssertionError(message);
    }

    private static boolean waitUntil(Check check, long timeout) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + timeout;
        while (!check.ready()) {
            if (SystemClock.elapsedRealtime() >= deadline) return false;
            SystemClock.sleep(50);
        }
        return true;
    }

    private static String wifiOverride(Instrumentation test) throws Exception {
        String prefix = WIFI + ";";
        String found = null;
        for (String row : shell(test, "cmd netpolicy list wifi-networks").split("\\r?\\n")) {
            if (!row.startsWith(prefix)) continue;
            String value = row.substring(prefix.length()).trim();
            if ("none".equals(value)) value = "undefined";
            if (!"true".equals(value) && !"false".equals(value) && !"undefined".equals(value)) return null;
            if (found != null && !found.equals(value)) return null;
            found = value;
        }
        return found;
    }

    private static void switchWifi(Instrumentation test, ConnectivityManager manager, String override, String stage) throws Exception {
        boolean metered = "true".equals(override);
        setMetered(test, override, stage);
        // Android can disconnect this Wi-Fi when applying an explicit metered override.
        if (!waitUntil(() -> matchesWifi(manager, metered), 2_500)) {
            shell(test, "cmd wifi connect-network " + WIFI + " open" + (metered ? " -m" : ""));
            if (!waitUntil(() -> matchesWifi(manager, metered), 20_000)) {
                throw new AssertionError(stage + "：未恢复默认测试 Wi-Fi，预期 metered=" + metered + "，" + networkDetails(manager));
            }
            if (!override.equals(wifiOverride(test))) setMetered(test, override, stage);
        }
        if (!waitUntil(() -> {
            TransferNetwork.State state = TransferRuntime.currentNetwork();
            return matchesWifi(manager, metered) && state.online && state.metered == metered;
        }, 12_000)) {
            throw new AssertionError(stage + "：预期 Wi-Fi metered=" + metered + "，" + networkDetails(manager));
        }
    }

    private static void setMetered(Instrumentation test, String override, String stage) throws Exception {
        shell(test, "cmd netpolicy set metered-network " + WIFI + " " + override);
        if (!waitUntil(() -> override.equals(wifiOverride(test)), 12_000)) {
            throw new AssertionError(stage + "：计量覆盖预期=" + override + "，保存值=" + wifiOverride(test));
        }
    }

    private static String shell(Instrumentation test, String command) throws Exception {
        try (InputStream stream = new ParcelFileDescriptor.AutoCloseInputStream(test.getUiAutomation().executeShellCommand(command));
             ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[512];
            for (int size; (size = stream.read(buffer)) != -1; ) output.write(buffer, 0, size);
            return new String(output.toByteArray(), StandardCharsets.UTF_8).trim();
        }
    }
}
