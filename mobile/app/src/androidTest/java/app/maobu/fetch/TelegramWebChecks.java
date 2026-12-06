package app.maobu.fetch;

import android.content.Context;
import android.os.Bundle;
import android.util.Base64;
import java.io.File;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.json.JSONObject;

/** Verifies Android's isolated Telegram Web K origin lock and chunked streaming sink. */
final class TelegramWebChecks {
    private static final String SAMPLE_MESSAGE = "https://t.me/TelegramTips/298";
    private static final String PRIVATE_MESSAGE = "https://t.me/c/123456789/42?thread=7";

    private TelegramWebChecks() {}

    static void verify(Context context, File data, Bundle result) throws Exception {
        verifyLinksAndOrigins();
        verifyChunkedStreamingImport(context, data, result);
        verifyCancelAndTokenRejection(context, data);
        verifyMtprotoKeystoreLifecycle(data, result);
        result.putBoolean("telegram_web_verified", true);
    }

    private static void verifyMtprotoKeystoreLifecycle(File data, Bundle result) throws Exception {
        JSONObject initial = (JSONObject) EngineSmokeRunner.call("tg_mtproto_status");
        EngineSmokeRunner.check(!initial.optBoolean("configured") && !initial.optBoolean("authorized"),
                "初始 MTProto 状态应为未配置未登录");
        String fakeHash = "0123456789abcdef0123456789abcdef";
        JSONObject configured = (JSONObject) EngineSmokeRunner.call(
                "tg_mtproto_configure", "api_id", 123456, "api_hash", fakeHash);
        EngineSmokeRunner.check(configured.optBoolean("configured") && !configured.optBoolean("authorized"),
                "MTProto API 配置保存后状态异常");
        File configFile = new File(new File(data, "tg-mtproto"), "config.enc");
        EngineSmokeRunner.check(configFile.isFile() && configFile.length() > 0, "未落盘加密配置文件");
        String rawOnDisk = new String(Files.readAllBytes(configFile.toPath()), java.nio.charset.StandardCharsets.UTF_8);
        EngineSmokeRunner.check(!rawOnDisk.contains(fakeHash), "Android Keystore 加密失败：磁盘包含明文 api_hash");
        EngineSmokeRunner.call("tg_mtproto_logout", "clear_config", true);
        EngineSmokeRunner.check(!configFile.exists(), "清除配置后仍残留 config.enc");
        JSONObject afterWipe = (JSONObject) EngineSmokeRunner.call("tg_mtproto_status");
        EngineSmokeRunner.check(!afterWipe.optBoolean("configured"), "清除后 MTProto 仍显示已配置");
        result.putBoolean("mtproto_keystore_verified", true);
    }

    private static void verifyLinksAndOrigins() {
        String pub = TelegramWebBridge.webLink(SAMPLE_MESSAGE);
        EngineSmokeRunner.check(pub != null && pub.startsWith("https://web.telegram.org/k/#?tgaddr=https%3A%2F%2Ft.me%2FTelegramTips%2F298"),
                "公开消息 webLink 构造错误：" + pub);
        String stripped = TelegramWebBridge.webLink("https://t.me/s/TelegramTips/298");
        EngineSmokeRunner.check(pub.equals(stripped), "/s/ 公开消息未规范化到标准链接");
        String priv = TelegramWebBridge.webLink(PRIVATE_MESSAGE);
        EngineSmokeRunner.check(priv != null && priv.contains("t.me%2Fc%2F123456789%2F42"),
                "私有频道 webLink 构造错误：" + priv);
        EngineSmokeRunner.check(TelegramWebBridge.webLink("https://example.org/file") == null,
                "非 Telegram 链接被生成了 webLink");

        for (String ok : new String[]{
                "about:blank",
                "https://web.telegram.org/",
                "https://web.telegram.org/k/",
                "https://web.telegram.org/a/",
                "https://web.telegram.org/k/d/12345",
                "https://web.telegram.org/k/stream/abc"
        }) {
            EngineSmokeRunner.check(TelegramWebBridge.isAllowedNavigation(ok), "合法导航被拒：" + ok);
        }
        for (String bad : new String[]{
                "http://web.telegram.org/k/",
                "https://web.telegram.org:8443/k/",
                "https://fake@web.telegram.org/k/",
                "https://web.telegram.org.evil.invalid/k/",
                "https://web.telegram.org/evil",
                "javascript:alert(1)"
        }) {
            EngineSmokeRunner.check(!TelegramWebBridge.isAllowedNavigation(bad), "非法导航未被拦截：" + bad);
        }
        for (String okDl : new String[]{
                "blob:https://web.telegram.org/00000000-0000-0000-0000-000000000000",
                "https://web.telegram.org/k/d/-987654321",
                "https://web.telegram.org/k/stream/file123",
                "https://web.telegram.org/a/progressive/doc456"
        }) {
            EngineSmokeRunner.check(TelegramWebBridge.isAllowedDownloadUrl(okDl), "合法下载源被拒：" + okDl);
        }
        for (String badDl : new String[]{
                "blob:https://t.me/00000000-0000-0000-0000-000000000000",
                "blob:https://web.telegram.org/not-a-uuid",
                "https://cdn4.telesco.pe/file/clip.mp4",
                "file:///data/local/tmp/x"
        }) {
            EngineSmokeRunner.check(!TelegramWebBridge.isAllowedDownloadUrl(badDl), "非法下载源未被拦截：" + badDl);
        }
    }

    private static void verifyChunkedStreamingImport(Context context, File data, Bundle result) throws Exception {
        byte[] payload = new byte[512 * 1024];
        for (int i = 0; i < payload.length; i++) payload[i] = (byte) ((i * 31 + 17) & 0xff);
        String expectedSha = sha256(payload);

        File inbox = new File(data, TelegramAttachmentImports.DIRECTORY);
        Files.createDirectories(inbox.toPath());
        String token = "test-session-token";
        AtomicInteger saved = new AtomicInteger();
        AtomicReference<String> errorRef = new AtomicReference<>();
        TelegramWebBridge.TransferSink sink = new TelegramWebBridge.TransferSink(
                context, inbox, false, token, PRIVATE_MESSAGE, new TelegramWebBridge.Listener() {
                    @Override public void onProgress(String filename, long written, long expected) {}
                    @Override public void onSaved(String filename, long size) { saved.incrementAndGet(); }
                    @Override public void onError(String message) { errorRef.set(message); }
                });
        try {
            EngineSmokeRunner.check(sink.begin(token, "tx-1", "../unsafe/视频样本.mp4", payload.length),
                    "Telegram Web 流式接收启动失败");
            int slice = 128 * 1024;
            for (int off = 0; off < payload.length; off += slice) {
                int len = Math.min(slice, payload.length - off);
                String b64 = Base64.encodeToString(payload, off, len, Base64.NO_WRAP);
                EngineSmokeRunner.check(sink.chunk(token, "tx-1", b64), "分片写入失败");
            }
            sink.finish(token, "tx-1");
            sink.awaitIdleForTest();
            EngineSmokeRunner.check(errorRef.get() == null, "流式导入报错：" + errorRef.get());
            EngineSmokeRunner.check(saved.get() == 1, "未触发导入完成回调");

            JSONArray tasks = (JSONArray) EngineSmokeRunner.call("tasks_list");
            String foundId = null;
            for (int i = 0; i < tasks.length(); i++) {
                JSONObject task = tasks.getJSONObject(i);
                if ("telegram-authorized".equals(task.optString("source"))
                        && task.optLong("total_bytes") == payload.length) {
                    foundId = task.getString("id");
                    break;
                }
            }
            EngineSmokeRunner.check(foundId != null, "任务列表未找到流式导入的 Telegram 授权任务");
            try {
                File out = EngineSmokeRunner.awaitFile(foundId);
                EngineSmokeRunner.check(out.length() == payload.length, "导入文件大小不符");
                EngineSmokeRunner.check(expectedSha.equals(sha256(Files.readAllBytes(out.toPath()))),
                        "导入文件 SHA-256 校验失败");
                result.putLong("streamed_bytes", out.length());
                result.putString("streamed_sha256", expectedSha);
            } finally {
                EngineSmokeRunner.call("task_remove", "id", foundId, "deleteFiles", true);
            }
        } finally {
            sink.close();
        }
        String[] leftover = inbox.list();
        EngineSmokeRunner.check(leftover == null || leftover.length == 0, "暂存目录残留临时分片");
    }

    private static void verifyCancelAndTokenRejection(Context context, File data) throws Exception {
        File inbox = new File(data, TelegramAttachmentImports.DIRECTORY);
        Files.createDirectories(inbox.toPath());
        String token = "secret-token";
        TelegramWebBridge.TransferSink sink = new TelegramWebBridge.TransferSink(
                context, inbox, false, token, SAMPLE_MESSAGE, null);
        try {
            EngineSmokeRunner.check(!sink.begin("wrong-token", "tx-bad", "a.bin", 16), "错误 token 被接受");
            EngineSmokeRunner.check(sink.begin(token, "tx-cancel", "cancel.bin", -1), "未知长度流式接收启动失败");
            EngineSmokeRunner.check(sink.chunk(token, "tx-cancel", Base64.encodeToString("hello".getBytes(), Base64.NO_WRAP)),
                    "取消测试分片写入失败");
            sink.cancelActive();
            sink.awaitIdleForTest();
        } finally {
            sink.close();
        }
        String[] leftover = inbox.list();
        EngineSmokeRunner.check(leftover == null || leftover.length == 0, "取消流式接收后残留临时文件");
    }

    private static String sha256(byte[] data) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(data);
        StringBuilder out = new StringBuilder(64);
        for (byte b : digest) out.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        return out.toString();
    }
}
