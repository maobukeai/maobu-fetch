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
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;
import static app.maobu.fetch.EngineSmokeRunner.check;

final class LocalSubtitleChecks {
    private static final String CONTENT = "1\n00:00:00,000 --> 00:00:02,000\n中文测试字幕\n";

    private LocalSubtitleChecks() {}

    static void run(Instrumentation test, Bundle result) throws Exception {
        Intent picker = LocalSubtitleDocuments.picker();
        check(Intent.ACTION_OPEN_DOCUMENT.equals(picker.getAction())
                        && picker.hasCategory(Intent.CATEGORY_OPENABLE)
                        && picker.getBooleanExtra(Intent.EXTRA_LOCAL_ONLY, false)
                        && !picker.getBooleanExtra(Intent.EXTRA_ALLOW_MULTIPLE, false)
                        && picker.getFlags() == Intent.FLAG_GRANT_READ_URI_PERMISSION,
                "字幕通过系统文件选择器单选并只读打开");
        verifyDecoding();
        MainActivity activity = (MainActivity) test.startActivitySync(new Intent(test.getTargetContext(), MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        try {
            check(activity.primaryWebView() != null, "系统 WebView 无法初始化");
            await(test, activity, "typeof window.maobuReply==='function' && !!window.Maobu");
            JSONObject cancelled = select(test, activity, 976201,
                    new Instrumentation.ActivityResult(Activity.RESULT_CANCELED, null));
            check(cancelled.getBoolean("ok") && cancelled.isNull("value"), "取消字幕导入应返回空结果");
            if (Build.VERSION.SDK_INT >= 29) verifySelectedDocument(test, activity);
            result.putString("result", Build.VERSION.SDK_INT >= 29
                    ? "SAF subtitle selection and cancellation, real content document, BOM and bounded read verified"
                    : "SAF subtitle cancellation, BOM and bounded read verified on Android 8 compatible APIs");
        } finally {
            test.runOnMainSync(activity::finish);
        }
    }

    private static void verifyDecoding() throws IOException {
        check(CONTENT.equals(decode(new byte[0], CONTENT.getBytes(StandardCharsets.UTF_8))), "UTF-8 字幕应正确解码");
        check(CONTENT.equals(decode(new byte[]{(byte) 0xef, (byte) 0xbb, (byte) 0xbf},
                CONTENT.getBytes(StandardCharsets.UTF_8))), "应移除 UTF-8 BOM");
        check(CONTENT.equals(decode(new byte[]{(byte) 0xff, (byte) 0xfe},
                CONTENT.getBytes(StandardCharsets.UTF_16LE))), "应支持带 BOM 的 UTF-16LE");
        check(CONTENT.equals(decode(new byte[]{(byte) 0xfe, (byte) 0xff},
                CONTENT.getBytes(StandardCharsets.UTF_16BE))), "应支持带 BOM 的 UTF-16BE");
        reject(new byte[]{(byte) 0xc0}, "编码无效");
        reject(new byte[0], "字幕文件为空");
        reject(new byte[(int) LocalMediaIndex.MAX_SUBTITLE_BYTES + 1], "不能超过 4 MB");
    }

    private static String decode(byte[] prefix, byte[] content) throws IOException {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        buffer.write(prefix);
        buffer.write(content);
        return LocalSubtitleDocuments.readText(new ByteArrayInputStream(buffer.toByteArray()));
    }

    private static void reject(byte[] input, String reason) throws IOException {
        try {
            LocalSubtitleDocuments.readText(new ByteArrayInputStream(input));
            throw new AssertionError("无效字幕被接受：" + reason);
        } catch (IOException error) {
            check(error.getMessage().contains(reason), "字幕失败应说明可操作原因");
        }
    }

    private static void verifySelectedDocument(Instrumentation test, MainActivity activity) throws Exception {
        ContentResolver resolver = activity.getContentResolver();
        String name = "maobu-subtitle-" + UUID.randomUUID() + "-中文.txt";
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        values.put(MediaStore.MediaColumns.MIME_TYPE, "text/plain");
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, "Download/MaobuFetchFixture");
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri file = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (file == null) throw new IOException("无法创建字幕样本");
        try {
            try (OutputStream stream = resolver.openOutputStream(file, "w")) {
                if (stream == null) throw new IOException("无法写入字幕样本");
                stream.write(0xff);
                stream.write(0xfe);
                stream.write(CONTENT.getBytes(StandardCharsets.UTF_16LE));
            }
            JSONObject selected = select(test, activity, 976202,
                    new Instrumentation.ActivityResult(Activity.RESULT_OK, new Intent().setData(file)));
            check(selected.getBoolean("ok"), "系统选中的字幕应当成功导入");
            JSONObject subtitle = selected.getJSONObject("value");
            check(subtitle.length() == 3 && name.equals(subtitle.getString("name"))
                            && "txt".equals(subtitle.getString("ext")) && CONTENT.equals(subtitle.getString("content")),
                    "桥接应只返回名称、扩展名及解码后的文本，不返回系统文档 URI");
        } finally {
            resolver.delete(file, null, null);
        }
    }

    private static JSONObject select(Instrumentation test, MainActivity activity, int id,
                                     Instrumentation.ActivityResult selection) throws Exception {
        IntentFilter picker = new IntentFilter(Intent.ACTION_OPEN_DOCUMENT);
        picker.addCategory(Intent.CATEGORY_OPENABLE);
        picker.addDataType("*/*");
        Instrumentation.ActivityMonitor monitor = test.addMonitor(picker, selection, true);
        try {
            evaluate(test, activity, "(function(){var old=window.maobuReply;window.maobuReply=function(i,r){"
                    + "if(i===" + id + "){window.subtitleWitness=r;window.maobuReply=old;}else old(i,r);};"
                    + "window.subtitleWitness=null;window.Maobu.request(" + id + ",'pick_local_subtitle','{}');})()");
            await(test, activity, "!!window.subtitleWitness");
            check(monitor.getHits() == 1, "字幕导入应打开一次系统文件选择器");
            return new JSONObject(evaluate(test, activity, "window.subtitleWitness"));
        } finally {
            test.removeMonitor(monitor);
        }
    }

    private static void await(Instrumentation test, MainActivity activity, String expression) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + 10_000;
        while (SystemClock.elapsedRealtime() < deadline) {
            if ("true".equals(evaluate(test, activity, expression))) return;
            SystemClock.sleep(100);
        }
        throw new AssertionError("未收到字幕导入的 WebView 响应");
    }

    private static String evaluate(Instrumentation test, MainActivity activity, String javascript) throws Exception {
        ArrayBlockingQueue<String> response = new ArrayBlockingQueue<>(1);
        test.runOnMainSync(() -> activity.primaryWebView().evaluateJavascript(javascript, response::offer));
        String value = response.poll(3, TimeUnit.SECONDS);
        if (value == null) throw new IOException("WebView 没有返回脚本结果");
        return value;
    }
}
