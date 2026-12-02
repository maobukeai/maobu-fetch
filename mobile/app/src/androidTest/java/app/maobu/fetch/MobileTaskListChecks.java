package app.maobu.fetch;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import org.json.JSONArray;
import org.json.JSONObject;

final class MobileTaskListChecks {
    private static final String HOST = "assets.example.org";
    private static final String URL = "https://" + HOST + "/documents/parity.bin";
    private static final String NAME = "task-list-parity.bin";
    private static final String SHA1 = "sha1:0123456789abcdef0123456789abcdef01234567";

    private MobileTaskListChecks() {}

    static void run(File storage) throws Exception {
        JSONObject shareable = add(URL, NAME, new JSONObject());
        JSONObject signed = add(URL + "?access_token=fixture-signature", "task-list-signed.bin", new JSONObject());
        JSONObject authenticated = add(URL + "-protected", "task-list-credentials.bin",
                NativeEngine.args("Authorization", "Bearer fixture-secret"));
        JSONObject separate = add(URL + "-other", "unselected.bin", new JSONObject());
        String text;
        try {
            JSONArray ids = new JSONArray().put(id(shareable)).put(id(signed)).put(id(authenticated));
            JSONObject result = call("task_list_export", "task_ids", ids);
            text = result.getString("json");
            JSONObject document = new JSONObject(text);
            EngineSmokeRunner.check(result.getInt("task_count") == 1 && result.getInt("skipped_tasks") == 2
                    && !document.has("settings") && !document.has("tags") && !text.contains("fixture-")
                    && !text.contains("unselected.bin"), "所选任务 JSON 不包含签名、请求头、应用配置或未选任务");
            EngineSmokeRunner.check(call("task_list_import_preview", "json", text).getInt("task_count") == 0,
                    "同一链接已在任务库时，预览应标为跳过");
        } finally {
            for (JSONObject task : new JSONObject[]{shareable, signed, authenticated, separate}) remove(task);
        }

        verifyWindowsFileAndRestore(text, storage);
        verifyMagnetRoundTrip();
    }

    private static void verifyMagnetRoundTrip() throws Exception {
        String magnet = "magnet:?xt=urn:btih:1a5e8f93293135ec4ff1845e599537bc9d11bd62";
        JSONObject task = call("bt_task_add", "source", magnet, "start_paused", true);
        String text;
        try {
            JSONObject exported = call("task_list_export", "task_ids", new JSONArray().put(id(task)));
            EngineSmokeRunner.check(exported.getInt("magnet_task_count") == 1, "任务列表应导出可复用磁力链接");
            text = exported.getString("json");
        } finally { remove(task); }
        try {
            JSONObject preview = call("task_list_import_preview", "json", text);
            EngineSmokeRunner.check(preview.getInt("task_count") == 1 && preview.getInt("magnet_task_count") == 1,
                    "磁力任务应在预览中单独计数");
            EngineSmokeRunner.check(call("task_list_import", "json", text).getInt("tasks_imported") == 1,
                    "应创建所选磁力任务");
            JSONObject restored = find(magnet);
            EngineSmokeRunner.check(restored != null && "paused".equals(restored.getString("status")),
                    "磁力导入保持暂停状态");
        } finally {
            JSONObject restored = find(magnet);
            if (restored != null) remove(restored);
        }
    }

    private static void verifyWindowsFileAndRestore(String exported, File storage) throws Exception {
        JSONArray rows = new JSONObject(exported).getJSONArray("tasks");
        JSONObject row = rows.getJSONObject(0);
        row.remove("kind");
        long scheduled = System.currentTimeMillis() + 3600_000;
        row.put("priority", 3).put("expected_checksum", SHA1).put("scheduled_at", scheduled)
                .put("collision_policy", "overwrite").put("completion_action", "run-file").put("per_task_speed_limit", 0);
        rows.put(new JSONObject(row.toString()));
        rows.put(NativeEngine.args("url", URL + "?key=fixture", "file_name", "nonportable.bin"));
        String document = NativeEngine.args("schema_version", 1, "exported_at", System.currentTimeMillis(), "tasks", rows).toString();
        JSONObject before = call("task_list_import_preview", "json", document);
        EngineSmokeRunner.check(before.getInt("task_count") == 1 && before.getInt("skipped_tasks") == 2 && find(URL) == null,
                "Windows v1 预览应去重和略过带凭据链接，且不能创建记录");
        JSONObject domain = call("domain_template_save", "name", "Task list fixture", "domain_pattern", HOST,
                "speed_limit", 32L * 1024, "headers", NativeEngine.args("Referer", "https://example.org/local-template"));
        File existing = new File(storage, NAME);
        byte[] sentinel = "Original isolated file".getBytes(StandardCharsets.UTF_8);
        Files.write(existing.toPath(), sentinel);
        try {
            JSONObject result = call("task_list_import", "json", document);
            JSONObject restored = find(URL);
            EngineSmokeRunner.check(result.getInt("tasks_imported") == 1 && result.getInt("tasks_skipped") == 2
                    && result.getInt("tasks_failed") == 0 && restored != null, "导入统计应反映实际创建结果");
            EngineSmokeRunner.check("paused".equals(restored.getString("status")) && restored.getLong("scheduled_at") == scheduled
                    && SHA1.equals(restored.getString("expected_checksum")) && restored.getInt("priority") == 3
                    && restored.getLong("per_task_speed_limit") == 0 && "rename".equals(restored.getString("collision_policy"))
                    && !NAME.equals(restored.getString("file_name")), "导入应保持暂停及可携带参数，冲突使用重命名");
            EngineSmokeRunner.check(java.util.Arrays.equals(sentinel, Files.readAllBytes(existing.toPath())), "本机现有文件必须保留");
            JSONObject exportedAgain = call("task_list_export", "task_ids", new JSONArray().put(id(restored)));
            EngineSmokeRunner.check(exportedAgain.getInt("task_count") == 1, "导入任务不应继承本机域名模板请求头");
            EngineSmokeRunner.check(call("task_list_import", "json", document).getInt("tasks_imported") == 0,
                    "重复确认应跳过已有记录");
            String backup = NativeEngine.args("schema_version", 1, "exported_at", System.currentTimeMillis(),
                    "settings", new JSONObject(), "tasks", rows).toString();
            try {
                call("task_list_import_preview", "json", backup);
                throw new AssertionError("任务列表入口必须拒绝配置备份");
            } catch (Exception expected) {
                EngineSmokeRunner.check(expected.getMessage().contains("配置备份"), "应提示使用已有配置恢复入口");
            }
        } finally {
            JSONObject restore = find(URL);
            if (restore != null) remove(restore);
            EngineSmokeRunner.call("domain_template_delete", "id", id(domain));
            Files.deleteIfExists(existing.toPath());
        }
    }

    private static JSONObject add(String url, String name, JSONObject headers) throws Exception {
        return call("task_add", "url", url, "filename", name, "start_paused", true, "headers", headers);
    }

    private static JSONObject find(String url) throws Exception {
        JSONArray tasks = (JSONArray) EngineSmokeRunner.call("tasks_list");
        for (int index = 0; index < tasks.length(); index++) {
            JSONObject task = tasks.getJSONObject(index);
            if (url.equals(task.optString("url"))) return task;
        }
        return null;
    }

    private static String id(JSONObject task) throws Exception { return task.getString("id"); }

    private static void remove(JSONObject task) throws Exception {
        EngineSmokeRunner.call("task_remove", "id", id(task), "deleteFiles", false);
    }

    private static JSONObject call(String command, Object... args) throws Exception {
        return (JSONObject) EngineSmokeRunner.call(command, args);
    }
}
