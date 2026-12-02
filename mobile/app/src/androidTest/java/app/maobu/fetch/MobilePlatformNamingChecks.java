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
        } finally {
            EngineSmokeRunner.call("platform_naming_delete", "id", templateId);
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
