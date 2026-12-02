package app.maobu.fetch;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.MediaStore;
import java.io.File;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

import static app.maobu.fetch.EngineSmokeRunner.check;

/** Exercises real completed output and Android storage without consuming the runtime's native events. */
final class AutoExportOutcomeChecks {
    private static final String INVALID_TREE = "content://maobu-fixture-missing.invalid/tree/private-test-folder";
    private static final byte[] PAYLOAD = "Maobu automatic export recovery\n".getBytes(StandardCharsets.UTF_8);
    private static final int WRITE = Intent.FLAG_GRANT_WRITE_URI_PERMISSION;

    private AutoExportOutcomeChecks() {}

    static void run(Instrumentation test, LoopbackMedia http, Bundle result) throws Exception {
        Context context = test.getTargetContext();
        MainActivity activity = (MainActivity) test.startActivitySync(new Intent(context, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        String id = null;
        try {
            check(activity.primaryWebView() != null, "自动导出测试要求设备可用的 WebView");
            TransferRuntime.init(activity);
            String name = "maobu-auto-export-" + UUID.randomUUID() + ".bin";
            http.serve("/" + name, PAYLOAD);
            JSONObject created = (JSONObject) EngineSmokeRunner.call("task_add", "url", http.url("/" + name),
                    "filename", name, "start_paused", true);
            id = created.getString("id");
            DownloadDirectories.rememberTaskOptions(context, id, INVALID_TREE, "本机测试目录", "export");
            EngineSmokeRunner.call("task_action", "id", id, "action", "resume");

            JSONObject failed = awaitOutcome(id, "destination_unavailable");
            check(!failed.has("saved_location") && !failed.toString().contains(INVALID_TREE),
                    "导出失败不应回报保存位置或暴露内部目录 URI");
            JSONObject restored = NativeEngine.args("id", id, "status", "completed",
                    "completed_at", failed.getLong("completed_at"));
            DownloadDirectories.enrichTask(context, restored);
            check("destination_unavailable".equals(restored.optString("auto_export_error")),
                    "重新读取任务时应保留已知的导出失败状态");
            File source = new File((String) EngineSmokeRunner.call("task_file_path", "id", id)).getCanonicalFile();
            verifyOriginal(source);
            activity.deliver(NativeEngine.args("taskId", id));
            awaitDetail(test, activity, true);

            if (Build.VERSION.SDK_INT >= 29) {
                exportManually(test, activity, id, name);
                awaitOutcome(id, "");
                awaitDetail(test, activity, false);
                verifyOriginal(source);
                verifyLateFailureDoesNotReturn(context, failed);
                result.putBoolean("manualExportRecovered", true);
            }
            result.putString("result", "Completed HTTP source retained and sanitized automatic export failure delivered to task detail");
        } finally {
            try {
                if (id != null) {
                    try { EngineSmokeRunner.call("task_remove", "id", id, "deleteFiles", true); }
                    finally { DownloadDirectories.forgetTask(context, id); }
                }
            } finally { test.runOnMainSync(activity::finish); }
        }
    }

    private static JSONObject awaitOutcome(String id, String error) {
        long until = SystemClock.elapsedRealtime() + 14_000;
        do {
            JSONObject task = TransferRuntime.task(id);
            if (task != null) {
                check(!"failed".equals(task.optString("status")), "测试样本下载失败");
                if ("completed".equals(task.optString("status")) && error.equals(task.optString("auto_export_error"))) return task;
            }
            SystemClock.sleep(100);
        } while (SystemClock.elapsedRealtime() < until);
        throw new AssertionError("任务未报告预期的导出状态：" + error);
    }

    private static void verifyOriginal(File source) throws Exception {
        check(Arrays.equals(PAYLOAD, Files.readAllBytes(source.toPath())), "导出操作应保留原下载的完整字节");
    }

    private static void exportManually(Instrumentation test, MainActivity activity, String id, String name) throws Exception {
        ContentResolver resolver = activity.getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        values.put(MediaStore.MediaColumns.MIME_TYPE, "application/octet-stream");
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, "Download/MaobuFetchFixture");
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri destination = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (destination == null) throw new AssertionError("无法创建仅供测试的导出文档");
        Instrumentation.ActivityMonitor pickerMonitor = null;
        try {
            activity.grantUriPermission(activity.getPackageName(), destination, WRITE);
            IntentFilter picker = new IntentFilter(Intent.ACTION_CREATE_DOCUMENT);
            picker.addCategory(Intent.CATEGORY_OPENABLE);
            picker.addDataType("application/octet-stream");
            Intent choice = new Intent().setData(destination).addFlags(WRITE);
            pickerMonitor = test.addMonitor(picker, new Instrumentation.ActivityResult(Activity.RESULT_OK, choice), true);
            check("true".equals(evaluate(test, activity,
                    "(function(){ var save = Array.from(document.querySelectorAll('.sheet button')).find(function(button){"
                            + "return button.textContent.trim() === '另存到手机'; });"
                            + "if (!save || save.disabled) return false; save.click(); return true; })()")),
                    "导出失败后应可使用任务详情的另存到手机操作");
            awaitOutcome(id, "");
            check(pickerMonitor.getHits() == 1, "手动另存应只打开一次文件保存器");
            try (InputStream input = resolver.openInputStream(destination)) {
                check(input != null, "无法读取实际另存的文档");
                byte[] bytes = new byte[PAYLOAD.length];
                int offset = 0;
                while (offset < bytes.length) {
                    int count = input.read(bytes, offset, bytes.length - offset);
                    if (count <= 0) break;
                    offset += count;
                }
                check(offset == bytes.length && input.read() == -1 && Arrays.equals(PAYLOAD, bytes),
                        "手动另存应写入完整字节后才清除失败状态");
            }
        } finally {
            if (pickerMonitor != null) test.removeMonitor(pickerMonitor);
            activity.revokeUriPermission(destination, WRITE);
            resolver.delete(destination, null, null);
        }
    }

    private static void verifyLateFailureDoesNotReturn(Context context, JSONObject completed) throws Exception {
        String markerId = "auto-export-marker-" + UUID.randomUUID();
        CountDownLatch workerDrained = new CountDownLatch(1);
        try {
            DownloadDirectories.onTaskCompleted(context, completed, "export", null);
            // The single auto-save worker reports this separate marker after the preceding retry has exited.
            JSONObject marker = NativeEngine.args("id", markerId, "status", "completed");
            DownloadDirectories.onTaskCompleted(context, marker, "export", workerDrained::countDown);
            check(workerDrained.await(5, TimeUnit.SECONDS), "等待自动导出队列排空超时");
            JSONObject restored = new JSONObject(completed.toString());
            DownloadDirectories.enrichTask(context, restored);
            check(!restored.has("auto_export_error"), "晚到的自动导出失败不能覆盖已验证的手动另存");

            JSONObject nextCompletion = new JSONObject(completed.toString())
                    .put("completed_at", completed.optLong("completed_at", 0L) + 1L);
            CountDownLatch newOutcome = new CountDownLatch(1);
            DownloadDirectories.onTaskCompleted(context, nextCompletion, "export", newOutcome::countDown);
            check(newOutcome.await(5, TimeUnit.SECONDS), "此前的手动另存不能隐藏重新下载后的导出失败");
            DownloadDirectories.enrichTask(context, nextCompletion);
            check("destination_unavailable".equals(nextCompletion.optString("auto_export_error")),
                    "新一轮下载应有独立的导出结果");
        } finally {
            DownloadDirectories.forgetTask(context, markerId);
        }
    }

    private static void awaitDetail(Instrumentation test, MainActivity activity, boolean failed) throws Exception {
        long until = SystemClock.elapsedRealtime() + 8000;
        String checkScript = "!!document.querySelector('.sheet') && (document.body.innerText.includes('自动导出失败') === "
                + failed + ")";
        do {
            if ("true".equals(evaluate(test, activity, checkScript))) return;
            SystemClock.sleep(80);
        } while (SystemClock.elapsedRealtime() < until);
        throw new AssertionError("任务详情未同步导出状态");
    }

    private static String evaluate(Instrumentation test, MainActivity activity, String script) throws InterruptedException {
        ArrayBlockingQueue<String> answer = new ArrayBlockingQueue<>(1);
        test.runOnMainSync(() -> activity.primaryWebView().evaluateJavascript(script, answer::offer));
        return answer.poll(1, TimeUnit.SECONDS);
    }
}
