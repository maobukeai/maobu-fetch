package app.maobu.fetch;

import android.os.Bundle;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

/** Uses real public PDF bytes to exercise the selected-file copy without a Telegram account. */
final class TelegramImportChecks {
    private static final String PDF = "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf";
    private static final String SHA256 = "3df79d34abbca99308e79cb94461c1893582604d68329a41fd4bec1885e6adb4";
    private static final String EXAMPLE = "https://t.me/xianni2/550";
    private static final String IMPORT_SOURCE = "https://t.me/c/123456/9";
    private static final long BYTES = 13264L;

    static void verify(File data, Bundle options, Bundle out) throws Exception {
        File inbox = new File(data, TelegramAttachmentImports.DIRECTORY);
        Files.createDirectories(inbox.toPath());
        verifyInvalidContent(inbox);
        if (!"yes".equals(options.getString("online"))) {
            out.putString("result", "Source length and space failures rejected");
            return;
        }
        verifyHandoff();
        File stage = new File(inbox, UUID.randomUUID() + ".part");
        try {
            fetchTestPdf(stage);
            EngineSmokeRunner.check(SHA256.equals(PublicPostChecks.digest(stage)), "实测 PDF 与公开源字节不一致");
            JSONObject result = (JSONObject)EngineSmokeRunner.call("telegram_import_file", "staged_name", stage.getName(),
                    "filename", "官方交接附件.pdf", "message_url", IMPORT_SOURCE, "size", BYTES);
            String task = result.getString("id");
            try {
                File completed = EngineSmokeRunner.awaitFile(task);
                EngineSmokeRunner.check(completed.length() == BYTES && SHA256.equals(PublicPostChecks.digest(completed)),
                        "导入附件与选中文件字节不一致");
                EngineSmokeRunner.check("telegram-authorized".equals(result.getString("source")), "附件来源状态无效");
                boolean prevented = false;
                try { EngineSmokeRunner.call("task_action", "id", task, "action", "redownload"); }
                catch (Exception expected) { prevented = true; }
                EngineSmokeRunner.check(prevented && SHA256.equals(PublicPostChecks.digest(completed)),
                        "已导入附件不应把原消息当作直链重新下载");
                out.putLong("bytes", completed.length());
                out.putString("sha256", SHA256);
                out.putBoolean("no_public_attachment", true);
                out.putBoolean("official_message_preserved", true);
                out.putBoolean("redownload_prevented", true);
            } finally { EngineSmokeRunner.call("task_remove", "id", task, "deleteFiles", true); }
        } finally { Files.deleteIfExists(stage.toPath()); }
    }

    private static void verifyInvalidContent(File inbox) throws IOException {
        byte[] fixture = "stream-size-check".getBytes(StandardCharsets.US_ASCII);
        File stage = new File(inbox, UUID.randomUUID() + ".part");
        try {
            mustFail(fixture, stage, fixture.length + 1L, 128L);
            mustFail(fixture, stage, fixture.length - 1L, 128L);
            mustFail(fixture, stage, -1L, fixture.length - 1L);
            mustFail(new byte[0], stage, 0L, 128L);
            EngineSmokeRunner.check(TelegramAttachmentImports.copyVerified(new ByteArrayInputStream(fixture), stage,
                    fixture.length, 128L) == fixture.length, "未复制完整的附件");
        } finally { Files.deleteIfExists(stage.toPath()); }
    }

    private static void mustFail(byte[] bytes, File stage, long reported, long capacity) {
        try { TelegramAttachmentImports.copyVerified(new ByteArrayInputStream(bytes), stage, reported, capacity); }
        catch (IOException rejected) { return; }
        throw new AssertionError("不完整的选择被接受为 Telegram 附件");
    }

    private static void verifyHandoff() throws Exception {
        JSONObject review = (JSONObject)EngineSmokeRunner.call("telegram_scan", "urls", new JSONArray().put(EXAMPLE));
        JSONObject post = review.getJSONArray("posts").getJSONObject(0);
        EngineSmokeRunner.check(post.getJSONArray("attachments").length() == 0
                && EXAMPLE.equals(post.getString("official_url"))
                && EXAMPLE.equals(TelegramPosts.originalMessageIntent(EXAMPLE).getDataString()),
                "用户样本没有保持 Telegram 原消息交接");
    }

    static void fetchTestPdf(File stage) throws Exception {
        HttpURLConnection connection = (HttpURLConnection)new URL(PDF).openConnection();
        connection.setConnectTimeout(12000);
        connection.setReadTimeout(20000);
        connection.setInstanceFollowRedirects(false);
        try {
            EngineSmokeRunner.check(connection.getResponseCode() == 200, "公开实测 PDF 无法访问");
            try (InputStream input = connection.getInputStream()) {
                EngineSmokeRunner.check(TelegramAttachmentImports.copyVerified(input, stage, BYTES, BYTES) == BYTES,
                        "未复制完整的实测 PDF");
            }
        } finally { connection.disconnect(); }
    }
}
