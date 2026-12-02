package app.maobu.fetch;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import org.json.JSONObject;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/** Exports a bounded snapshot to the document explicitly selected by the user. */
final class DiagnosticDocuments {
    private static final int REPORT_LIMIT = 64 * 1024;

    private DiagnosticDocuments() {}

    static void start(MainActivity activity, int id) {
        try {
            JSONObject report = (JSONObject) NativeEngine.run("diagnostics_export_recent", new JSONObject());
            if (report.optInt("entry_count") <= 0) {
                activity.fail(id, "最近 24 小时没有诊断记录，请在问题再次出现后导出");
                return;
            }
            byte[] bytes = report.getString("text").getBytes(StandardCharsets.UTF_8);
            checkSize(bytes);
            activity.runOnUiThread(() -> {
                if (!activity.isFinishing() && !activity.isDestroyed()) activity.documents.exportDiagnostics(id, bytes);
            });
        } catch (Exception e) {
            activity.fail(id, "生成诊断日志失败，请检查手机存储并重新打开应用");
        }
    }

    static Intent saveIntent() {
        String time = new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.ROOT).format(new Date());
        return new Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType("text/plain")
                .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
                .putExtra(Intent.EXTRA_LOCAL_ONLY, true)
                .putExtra(Intent.EXTRA_TITLE, "maobu-log-" + time + ".txt");
    }

    static String write(Context context, Uri uri, byte[] bytes) throws IOException {
        checkSize(bytes);
        if (!"content".equals(uri.getScheme()) || (context.getPackageName() + ".files").equals(uri.getAuthority())) {
            throw new IOException("请选择系统文件选择器中的保存位置");
        }
        ContentResolver resolver = context.getContentResolver();
        try (OutputStream output = resolver.openOutputStream(uri, "wt")) {
            if (output == null) throw new IOException("无法写入目标文件");
            output.write(bytes);
        }
        return DocumentActions.displayName(resolver, uri, "maobu-log.txt");
    }

    private static void checkSize(byte[] bytes) throws IOException {
        if (bytes == null || bytes.length == 0 || bytes.length > REPORT_LIMIT) {
            throw new IOException("诊断日志已失效，请重新导出");
        }
    }
}
