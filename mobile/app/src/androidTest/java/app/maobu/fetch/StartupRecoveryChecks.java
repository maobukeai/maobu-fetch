package app.maobu.fetch;

import android.content.ContentValues;
import android.content.SharedPreferences;
import android.database.sqlite.SQLiteDatabase;
import android.os.Bundle;
import android.os.SystemClock;
import java.io.File;
import java.nio.file.Files;
import java.util.Arrays;
import org.json.JSONArray;
import org.json.JSONObject;

import static app.maobu.fetch.EngineSmokeRunner.call;
import static app.maobu.fetch.EngineSmokeRunner.check;

/** Persists real HTTP bytes, then reproduces the persisted status of a process killed mid-download. */
final class StartupRecoveryChecks {
    private StartupRecoveryChecks() {}

    static void seed(File root, SharedPreferences state, LoopbackMedia http, Bundle result) throws Exception {
        check(!(call("startup_recovery") instanceof JSONObject), "新建测试库不应显示恢复提示");
        JSONObject task = (JSONObject) call("task_add", "url", http.url("/ranges.bin"), "filename", "启动恢复样本.bin",
                "connection_count", 1, "per_task_speed_limit", 32 * 1024);
        String id = task.getString("id");
        long deadline = SystemClock.elapsedRealtime() + 12_000;
        while (task(id).optLong("downloaded_bytes") == 0 && SystemClock.elapsedRealtime() < deadline) {
            call("events", "timeoutMs", 250);
        }
        call("task_action", "id", id, "action", "pause");
        long bytes = task(id).getLong("downloaded_bytes");
        check(bytes > 0 && bytes < LoopbackMedia.RANGE_FILE.length, "测试需要已写入的部分下载数据");
        check(state.edit().putString("recoveryRun", root.getName()).putString("recoveryId", id)
                .putInt("recoveryPort", http.port()).putLong("recoveryBytes", bytes).commit(), "无法保存跨进程测试标记");
        result.putString("result", "Isolated startup recovery fixture persisted");
    }

    static void markInterrupted(File data, SharedPreferences state) {
        // Reproduce the killed-process status before the Rust engine opens this isolated database.
        ContentValues values = new ContentValues(1);
        values.put("status", "downloading");
        try (SQLiteDatabase db = EngineSmokeRunner.openDatabaseBeforeEngine(data)) {
            check(db.update("tasks", values, "id = ? AND status = ?",
                    new String[]{state.getString("recoveryId", ""), "paused"}) == 1, "未找到已暂停的恢复测试任务");
        }
    }

    static void reopen(SharedPreferences state, Bundle result) throws Exception {
        String id = state.getString("recoveryId", "");
        JSONObject task = task(id);
        check("interrupted".equals(task.getString("status"))
                && task.getLong("downloaded_bytes") >= state.getLong("recoveryBytes", 0), "重启检查应保留已有分片与可恢复状态");
        call("events", "timeoutMs", 100);
        JSONObject report = (JSONObject) call("startup_recovery");
        JSONArray identifiers = report.getJSONArray("recovered_tasks");
        check(report.length() == 3 && report.getInt("interrupted_count") == 1 && report.getInt("dropped_shards") == 0
                && identifiers.length() == 1 && id.equals(identifiers.getString(0)), "启动摘要只包含实际恢复的任务编号与计数");
        check(call("startup_recovery") instanceof JSONObject, "启动摘要须等待用户处理");
        call("startup_recovery_dismiss");
        check(!(call("startup_recovery") instanceof JSONObject), "关闭后不应重复显示启动摘要");
        call("task_set_limit", "id", id, "bytesPerSecond", 0);
        call("task_action", "id", id, "action", "resume");
        File recovered = EngineSmokeRunner.awaitFile(id);
        check(Arrays.equals(Files.readAllBytes(recovered.toPath()), LoopbackMedia.RANGE_FILE), "重启后续传文件字节不一致");
        call("task_remove", "id", id, "deleteFiles", true);
        result.putString("result", "Cold start recovered the real interrupted task, delivered one dismissible summary and resumed exact bytes");
    }

    private static JSONObject task(String id) throws Exception {
        JSONArray tasks = (JSONArray) call("tasks_list");
        for (int i = 0; i < tasks.length(); i++) {
            JSONObject task = tasks.getJSONObject(i);
            if (id.equals(task.optString("id"))) return task;
        }
        throw new AssertionError("未找到跨进程恢复的测试任务");
    }
}
