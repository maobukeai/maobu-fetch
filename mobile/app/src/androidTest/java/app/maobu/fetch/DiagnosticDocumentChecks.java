package app.maobu.fetch;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.IntentFilter;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.MediaStore;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import static app.maobu.fetch.EngineSmokeRunner.check;

/** Exercises the actual WebView command with controlled Android picker results. */
final class DiagnosticDocumentChecks {
    private DiagnosticDocumentChecks() {}

    static void run(Instrumentation test, Bundle result) throws Exception {
        Intent picker = DiagnosticDocuments.saveIntent();
        check(Intent.ACTION_CREATE_DOCUMENT.equals(picker.getAction())
                        && picker.hasCategory(Intent.CATEGORY_OPENABLE)
                        && picker.getBooleanExtra(Intent.EXTRA_LOCAL_ONLY, false)
                        && "text/plain".equals(picker.getType())
                        && picker.getFlags() == Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
                "诊断导出应使用本地文件保存器及仅写授权");

        Intent launch = new Intent(test.getTargetContext(), MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        MainActivity activity = (MainActivity) test.startActivitySync(launch);
        try {
            check(activity.primaryWebView() != null, "系统 WebView 无法初始化，不能执行诊断导出界面测试");
            TransferRuntime.init(activity);
            await(test, activity, "typeof window.maobuReply==='function' && !!window.Maobu");
            JSONObject cancelled = export(test, activity, 976101,
                    new Instrumentation.ActivityResult(Activity.RESULT_CANCELED, null));
            check(cancelled.getBoolean("ok") && !cancelled.getJSONObject("value").getBoolean("saved"),
                    "取消时不能回报成功保存");
            if (Build.VERSION.SDK_INT >= 29) verifySavedFile(test, activity);
            result.putString("result", Build.VERSION.SDK_INT >= 29
                    ? "Diagnostics WebView command, local picker cancellation and UTF-8 document verified"
                    : "Diagnostics WebView command and local picker cancellation verified");
        } finally {
            test.runOnMainSync(activity::finish);
        }
    }

    private static void verifySavedFile(Instrumentation test, MainActivity activity) throws Exception {
        ContentResolver resolver = activity.getContentResolver();
        String name = "maobu-log-fixture-" + UUID.randomUUID() + ".txt";
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        values.put(MediaStore.MediaColumns.MIME_TYPE, "text/plain");
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, "Download/MaobuFetchFixture");
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri file = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (file == null) throw new IOException("无法创建测试文档");
        try {
            JSONObject saved = export(test, activity, 976102,
                    new Instrumentation.ActivityResult(Activity.RESULT_OK, new Intent().setData(file)));
            check(saved.getBoolean("ok") && saved.getJSONObject("value").getBoolean("saved")
                            && name.equals(saved.getJSONObject("value").getString("name")),
                    "保存后应返回实际文档名称");
            String report = readReport(resolver, file);
            check(!report.trim().isEmpty() && report.indexOf('\uFFFD') < 0
                            && !report.contains("https://") && !report.contains("content://"),
                    "保存内容必须是有记录、不含 URL 的 UTF-8 文档");
        } finally {
            resolver.delete(file, null, null);
        }
    }

    private static String readReport(ContentResolver resolver, Uri file) throws IOException {
        try (InputStream input = resolver.openInputStream(file)) {
            if (input == null) throw new IOException("无法读取测试文档");
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            byte[] buffer = new byte[2048];
            int read;
            while ((read = input.read(buffer)) != -1) {
                bytes.write(buffer, 0, read);
                if (bytes.size() > 64 * 1024) throw new IOException("诊断报告超过长度上限");
            }
            return new String(bytes.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static JSONObject export(Instrumentation test, MainActivity activity, int id,
                                     Instrumentation.ActivityResult selection) throws Exception {
        IntentFilter picker = new IntentFilter(Intent.ACTION_CREATE_DOCUMENT);
        picker.addCategory(Intent.CATEGORY_OPENABLE);
        picker.addDataType("text/plain");
        Instrumentation.ActivityMonitor monitor = test.addMonitor(picker, selection, true);
        try {
            evaluate(test, activity, "(function(){var old=window.maobuReply;window.maobuReply=function(i,r){"
                    + "if(i===" + id + "){window.diagnosticWitness=r;window.maobuReply=old;}else old(i,r);};"
                    + "window.diagnosticWitness=null;window.Maobu.request(" + id + ",'diagnostics_export_recent','{}');})()");
            await(test, activity, "!!window.diagnosticWitness");
            check(monitor.getHits() == 1, "诊断命令应只打开一次系统文件保存器");
            return new JSONObject(evaluate(test, activity, "window.diagnosticWitness"));
        } finally {
            test.removeMonitor(monitor);
        }
    }

    private static void await(Instrumentation test, MainActivity activity, String checkScript) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + 10_000;
        while (SystemClock.elapsedRealtime() < deadline) {
            if ("true".equals(evaluate(test, activity, checkScript))) return;
            SystemClock.sleep(100);
        }
        throw new AssertionError("未收到诊断导出的 WebView 响应");
    }

    private static String evaluate(Instrumentation test, MainActivity activity, String javascript) throws Exception {
        ArrayBlockingQueue<String> response = new ArrayBlockingQueue<>(1);
        test.runOnMainSync(() -> activity.primaryWebView().evaluateJavascript(javascript, response::offer));
        String value = response.poll(3, TimeUnit.SECONDS);
        if (value == null) throw new IOException("WebView 没有返回脚本结果");
        return value;
    }
}
