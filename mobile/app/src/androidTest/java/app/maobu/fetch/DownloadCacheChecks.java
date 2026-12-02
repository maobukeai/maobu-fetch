package app.maobu.fetch;

import android.os.Bundle;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;
import org.json.JSONObject;

import static app.maobu.fetch.EngineSmokeRunner.call;
import static app.maobu.fetch.EngineSmokeRunner.check;

final class DownloadCacheChecks {
    private static final String SHARD = "fixture.bin.lumaget.part0.w0";

    private DownloadCacheChecks() {}

    static void run(Path downloads, LoopbackMedia http, Bundle result) throws Exception {
        JSONObject kept = (JSONObject) call("task_add", "url", http.url("/cache-active"), "filename", "fixture.bin",
                "start_paused", true);
        Path paused = workspace(downloads, kept.getString("id"));
        Path orphan = workspace(downloads, UUID.randomUUID().toString());
        Path unverified = workspace(downloads, UUID.randomUUID().toString());
        Files.write(unverified.resolve(".publication-owner"), new byte[]{17});
        Path unrelated = downloads.resolve("other-app.part");
        Files.write(unrelated, new byte[]{19});

        JSONObject review = (JSONObject) call("download_residue_inspect");
        check(review.getInt("file_count") == 1 && review.getLong("total_bytes") == 3,
                "检查应只识别身份明确且无关联任务的临时分片");
        String key = review.getString("review");
        check(Files.isRegularFile(orphan.resolve(SHARD)), "检查缓存不得删除分片");
        JSONObject clear = (JSONObject) call("download_residue_clear", "review", key);
        check(clear.getInt("deleted_files_count") == 1 && clear.getLong("freed_bytes") == 3 && !Files.exists(orphan),
                "确认后应精准清理预览里的分片");
        check(Files.isRegularFile(paused.resolve(SHARD)) && Files.isRegularFile(unverified.resolve(SHARD))
                && Files.isRegularFile(unrelated), "现有任务、不完整的所有权和无关文件必须保留");
        try {
            call("download_residue_clear", "review", key);
            throw new AssertionError("旧清单不得重复执行");
        } catch (Exception failure) {
            check(failure.getMessage().contains("重新检查"), "过期清单应提示重新检查");
        }
        JSONObject after = (JSONObject) call("download_residue_inspect");
        check(after.getInt("file_count") == 0 && !after.has("review"), "上次清理后不应继续报告已清理数据");
        result.putString("result", "Cache review preserved live and unowned data and deleted exactly three bytes on confirmation");
    }

    private static Path workspace(Path downloads, String id) throws Exception {
        Path directory = Files.createDirectories(downloads.resolve("_maobu_tmp").resolve(id));
        JSONObject layout = NativeEngine.args("version", 1, "task_id", id, "source_name", "fixture.bin", "legacy_root", false);
        Files.write(directory.resolve("temp-layout.json"), layout.toString().getBytes(StandardCharsets.UTF_8));
        Files.write(directory.resolve(SHARD), new byte[]{1, 2, 3});
        return directory;
    }
}
