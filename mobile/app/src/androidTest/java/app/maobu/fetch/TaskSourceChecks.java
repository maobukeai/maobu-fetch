package app.maobu.fetch;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Bundle;
import org.json.JSONObject;
import static app.maobu.fetch.EngineSmokeRunner.check;

final class TaskSourceChecks {
    private TaskSourceChecks() {}

    static void verify() throws Exception {
        String direct = "https://source.example.invalid/archive.bin?edition=2&signature=fixture";
        String id = create(direct, null);
        try {
            Intent intent = TaskSourceBrowser.intentForTask(id);
            check(Intent.ACTION_VIEW.equals(intent.getAction())
                            && intent.hasCategory(Intent.CATEGORY_BROWSABLE)
                            && direct.equals(intent.getDataString())
                            && intent.getExtras() == null,
                    "原直链应保留参数，打开浏览器时无需传递请求头");
        } finally {
            remove(id);
        }

        String signed = "https://cdn.example.invalid/file?session=fixture";
        JSONObject share = NativeEngine.args("platform", "quark", "share_id", "Share_123-Example",
                "file_id", "fixture-file", "pass_code_token", "fixture-passcode");
        id = create(signed, share);
        try {
            Intent intent = TaskSourceBrowser.intentForTask(id);
            check("https://pan.quark.cn/s/Share_123-Example".equals(intent.getDataString())
                            && intent.getExtras() == null,
                    "夸克任务应打开官方分享地址，不传递 CDN 签名或提取码");
        } finally {
            remove(id);
        }

        id = create(signed, share.put("share_id", "../unexpected"));
        try {
            try {
                TaskSourceBrowser.intentForTask(id);
                throw new AssertionError("无效的夸克分享 ID 不应打开其他地址");
            } catch (Exception expected) {
                check(expected.getMessage().contains("无法识别夸克分享链接"), "应告知用户重新复制夸克分享地址");
            }
        } finally {
            remove(id);
        }
    }

    static void verifyDispatch(Instrumentation test, Bundle result) throws Exception {
        Context context = test.getTargetContext();
        boolean autoUpdates = AppUpdater.updatePrefsGet(context).optBoolean("auto_check_update", true);
        try {
            AppUpdater.updatePrefsSet(context, NativeEngine.args("auto_check_update", false));
            verifyBrowserIntent(test, context);
            result.putString("result", "Stored task URL dispatched to Android ACTION_VIEW without network access");
        } finally {
            AppUpdater.updatePrefsSet(context, NativeEngine.args("auto_check_update", autoUpdates));
        }
    }

    private static void verifyBrowserIntent(Instrumentation test, Context context) throws Exception {
        Intent launch = new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        MainActivity activity = (MainActivity) test.startActivitySync(launch);
        try {
            TransferRuntime.init(activity);
            String id = create("https://source.example.invalid/open?edition=2", null);
            IntentFilter target = new IntentFilter(Intent.ACTION_VIEW);
            target.addCategory(Intent.CATEGORY_BROWSABLE);
            target.addDataScheme("https");
            target.addDataAuthority("source.example.invalid", null);
            Instrumentation.ActivityMonitor monitor = test.addMonitor(target,
                    new Instrumentation.ActivityResult(Activity.RESULT_CANCELED, null), true);
            try {
                TaskSourceBrowser.open(activity, -1, id);
                test.waitForIdleSync();
                check(monitor.getHits() == 1, "打开原链接应向系统发起一次浏览器操作");
            } finally {
                test.removeMonitor(monitor);
                remove(id);
            }
        } finally {
            test.runOnMainSync(activity::finish);
        }
    }

    private static String create(String url, JSONObject cloudRefresh) throws Exception {
        JSONObject task = (JSONObject) EngineSmokeRunner.call("task_add", "url", url, "filename", "source-fixture.bin",
                "headers", NativeEngine.args("Authorization", "Bearer test-fixture"), "start_paused", true,
                "cloud_refresh", cloudRefresh == null ? JSONObject.NULL : cloudRefresh);
        return task.getString("id");
    }

    private static void remove(String id) throws Exception {
        EngineSmokeRunner.call("task_remove", "id", id, "deleteFiles", false);
    }
}
