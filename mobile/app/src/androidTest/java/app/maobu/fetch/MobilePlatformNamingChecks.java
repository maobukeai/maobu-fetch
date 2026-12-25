package app.maobu.fetch;

import app.maobu.fetch.media.PlatformMedia;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.Collections;
import org.json.JSONObject;

final class MobilePlatformNamingChecks {
    private MobilePlatformNamingChecks() {}

    static void run(LoopbackMedia http) throws Exception {
        String pattern = "{author}/{platform}_{id}_{title}";
        JSONObject saved = (JSONObject) EngineSmokeRunner.call("platform_naming_save", "platform", "twitter", "template", pattern);
        String templateId = saved.getString("id");
        try {
            String preview = (String) EngineSmokeRunner.call("platform_naming_preview", "platform", "twitter", "template", pattern);
            EngineSmokeRunner.check("示例作者 twitter 1234567890 作品标题.mp4".equals(preview),
                    "预览应去除路径分隔符，并应用内置空格清理规则");
            checkDownload(http, "/auto-platform-name.mp4", new JSONObject(), "解析器 作者 twitter 123456 测试 作品.mp4");
            checkDownload(http, "/manual-platform-name.mp4", NativeEngine.args("filename", "手填文件名.mp4"), "手填文件名.mp4");
            checkLongCjkTitleDownload(http);
        } finally {
            EngineSmokeRunner.call("platform_naming_delete", "id", templateId);
        }
    }

    private static void checkLongCjkTitleDownload(LoopbackMedia http) throws Exception {
        StringBuilder longTitle = new StringBuilder();
        for (int i = 0; i < 16; i++) longTitle.append("超长中文推特视频标题防截断验证");
        String sanitizedExport = DownloadDirectories.sanitizeName(longTitle + " 2136285884093976578.mp4");
        EngineSmokeRunner.check(
                sanitizedExport.endsWith(".mp4")
                        && sanitizedExport.getBytes(StandardCharsets.UTF_8).length <= 180,
                "导出文件名未按 UTF-8 字节截断并保留后缀: " + sanitizedExport);

        byte[] payload = new byte[1536 * 1024];
        for (int i = 0; i < payload.length; i++) payload[i] = (byte) (i * 31);
        http.serve("/long-cjk-x.mp4", payload);
        PlatformMedia.Format format = new PlatformMedia.Format("原始媒体", "默认.mp4", http.url("/long-cjk-x.mp4"), "", "http", 720, 0);
        PlatformMedia.Result parsed = new PlatformMedia.Result(
                "https://x.com/AshleyThoma4/status/2136285884093976578",
                longTitle.toString(),
                Collections.singletonList(format),
                Collections.emptyList());
        parsed.omitAccountHeaders = true;
        JSONObject request = PlatformDownloads.buildTask(parsed, format, NativeEngine.args("connections", 4), "Fixture/1");
        JSONObject task = (JSONObject) NativeEngine.run("task_add", DocumentActions.sanitizeTaskRequest(request));
        String id = task.getString("id");
        try {
            String fileName = task.getString("file_name");
            EngineSmokeRunner.check(
                    fileName.endsWith(".mp4") && fileName.getBytes(StandardCharsets.UTF_8).length <= 180,
                    "超长中文媒体名超过 Android 安全字节上限: " + fileName.getBytes(StandardCharsets.UTF_8).length);
            File file = EngineSmokeRunner.awaitFile(id, 30_000);
            EngineSmokeRunner.check(file.getName().equals(fileName) && file.length() == payload.length,
                    "超长中文标题多分片任务未能完整落盘");
        } finally {
            EngineSmokeRunner.call("task_remove", "id", id, "deleteFiles", true);
        }
    }

    private static void checkDownload(LoopbackMedia http, String path, JSONObject options, String expected) throws Exception {
        byte[] bytes = ("Local naming fixture " + path).getBytes(StandardCharsets.UTF_8);
        http.serve(path, bytes);
        PlatformMedia.Format format = new PlatformMedia.Format("原始媒体", "原始默认名.mp4", http.url(path), "", "http", 0, 0);
        PlatformMedia.Result parsed = new PlatformMedia.Result("https://x.com/fixture/status/123456", "测试/作品",
                Collections.singletonList(format), Collections.emptyList());
        parsed.omitAccountHeaders = true;
        parsed.withNamingMetadata(NativeEngine.args("author", "解析器/作者", "Cookie", "fixture-cookie"));
        JSONObject request = PlatformDownloads.buildTask(parsed, format, options, "Fixture/1");
        JSONObject metadata = request.optJSONObject("media_naming");
        EngineSmokeRunner.check(options.has("filename") ? metadata == null
                        : metadata != null && !metadata.toString().contains("fixture-cookie"),
                "仅自动文件名可以使用经过筛选的短命元信息");
        JSONObject task = (JSONObject) NativeEngine.run("task_add", DocumentActions.sanitizeTaskRequest(request));
        String id = task.getString("id");
        try {
            File file = EngineSmokeRunner.awaitFile(id);
            EngineSmokeRunner.check(expected.equals(task.getString("file_name")) && expected.equals(file.getName()),
                    "JNI 创建和落盘的名称均须遵循模板与手填优先规则");
            EngineSmokeRunner.check(Arrays.equals(Files.readAllBytes(file.toPath()), bytes), "命名不得改动下载内容");
        } finally {
            EngineSmokeRunner.call("task_remove", "id", id, "deleteFiles", true);
        }
    }
}
