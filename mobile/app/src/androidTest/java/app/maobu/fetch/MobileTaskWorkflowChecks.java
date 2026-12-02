package app.maobu.fetch;

import android.content.Context;
import android.os.SystemClock;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

final class MobileTaskWorkflowChecks {
    private MobileTaskWorkflowChecks() {}

    static void run(Context context, LoopbackMedia http) throws Exception {
        verifyTaskDerivedTemplate();
        verifyScheduleTemplate(context);
        TaskSourceChecks.verify();
        verifyLocalDuplicateCheck();
        verifyBulkQueuePriority();
        verifyCompletedMd5(http);
        verifyHistoryRedownload(http);
        verifyScopedCompletedClear(http);
    }

    private static void verifyLocalDuplicateCheck() throws Exception {
        String base = "https://duplicate-check.example.org/archive.bin?edition=";
        JSONObject task = (JSONObject) EngineSmokeRunner.call("task_add", "url", base + "1&utm_source=first",
                "filename", "local-duplicate.bin", "start_paused", true);
        String id = task.getString("id");
        try {
            EngineSmokeRunner.check(!task.optBoolean("has_temporary_headers"), "普通任务不能被标记为使用临时请求信息");
            int before = ((JSONArray) EngineSmokeRunner.call("tasks_list")).length();
            JSONArray duplicate = (JSONArray) EngineSmokeRunner.call("composer_duplicate_check", "url", base + "1&utm_source=second");
            JSONArray different = (JSONArray) EngineSmokeRunner.call("composer_duplicate_check", "url", base + "2");
            JSONObject match = duplicate.optJSONObject(0);
            EngineSmokeRunner.check(duplicate.length() == 1 && match != null && id.equals(match.optString("existing_task_id"))
                    && "duplicate-url".equals(match.optString("conflict_type")) && "local-duplicate.bin".equals(match.optString("existing_task_label")),
                    "本机检查应忽略跟踪参数并返回实际重复任务");
            EngineSmokeRunner.check(different.length() == 0 && ((JSONArray) EngineSmokeRunner.call("tasks_list")).length() == before,
                    "本机检查应保留业务参数且不创建任务");
        } finally { EngineSmokeRunner.call("task_remove", "id", id, "deleteFiles", false); }
    }

    private static void verifyBulkQueuePriority() throws Exception {
        JSONArray ids = new JSONArray();
        try {
            for (int priority : new int[]{-5, 9, 1000}) {
                JSONObject task = (JSONObject) EngineSmokeRunner.call("task_add",
                        "url", "https://queue-fixture.example.org/sample-" + priority + ".bin",
                        "filename", "queue-fixture-" + priority + ".bin", "priority", priority, "start_paused", true);
                ids.put(task.getString("id"));
            }
            String first = ids.getString(0), second = ids.getString(1), outside = ids.getString(2);
            JSONArray selected = new JSONArray().put(second).put(first).put("missing-task");
            JSONObject raised = (JSONObject) EngineSmokeRunner.call("queue_priority_batch", "ids", selected, "action", "raise");
            JSONArray rows = (JSONArray) EngineSmokeRunner.call("tasks_list");
            EngineSmokeRunner.check(raised.getInt("affected") == 2 && raised.getInt("skipped") == 1
                    && find(rows, first).getInt("priority") == -15 && find(rows, second).getInt("priority") == -1,
                    "批量提高优先级应基于每个任务的当前值，并跳过已经移除的任务");

            EngineSmokeRunner.call("queue_priority_batch", "ids", selected, "action", "tail");
            rows = (JSONArray) EngineSmokeRunner.call("tasks_list");
            JSONObject before = find(rows, outside), a = find(rows, first), b = find(rows, second);
            EngineSmokeRunner.check(a.getInt("priority") == 1000 && b.getInt("priority") == 1000
                    && before.getLong("queue_position") < a.getLong("queue_position")
                    && a.getLong("queue_position") < b.getLong("queue_position")
                    && "paused".equals(a.getString("status")) && "paused".equals(b.getString("status")),
                    "移到队尾应保留被选任务的相对顺序和暂停状态");
        } finally {
            for (int index = 0; index < ids.length(); index++) {
                EngineSmokeRunner.call("task_remove", "id", ids.getString(index), "deleteFiles", false);
            }
        }
    }

    private static void verifyScheduleTemplate(Context context) throws Exception {
        JSONObject options = NativeEngine.args("name", "Scheduled template fixture", "connections", 4,
                "scheduled_at", "23:59");
        String id = DownloadDirectories.templateSave(context, options).getString("id");
        try {
            JSONObject saved = find(DownloadDirectories.templatesList(context), id);
            EngineSmokeRunner.check("23:59".equals(saved.getString("scheduled_at")), "应持久化任务模板的计划时刻");
            options.put("id", id).put("scheduled_at", "24:00");
            try {
                DownloadDirectories.templateSave(context, options);
                throw new AssertionError("任务模板必须拒绝无效的计划时刻");
            } catch (java.io.IOException expected) {
                EngineSmokeRunner.check(expected.getMessage().contains("24 小时制"), "应给出明确的时间格式提示");
            }
            EngineSmokeRunner.check("23:59".equals(find(DownloadDirectories.templatesList(context), id).getString("scheduled_at")),
                    "无效的计划时刻不能覆盖已有模板");
            DownloadDirectories.templateSave(context, options.put("scheduled_at", ""));
            EngineSmokeRunner.check(!find(DownloadDirectories.templatesList(context), id).has("scheduled_at"),
                    "用户可以清除已有的计划时刻");
        } finally { DownloadDirectories.templateDelete(context, id); }
    }

    private static void verifyTaskDerivedTemplate() throws Exception {
        String host = "task-template.invalid";
        String original = "https://" + host + ":8443/archive.bin?token=fixture-signature";
        JSONObject task = (JSONObject) EngineSmokeRunner.call("task_add",
                "url", original,
                "filename", "task-template-source.bin", "start_paused", true,
                "connections", 4, "per_task_speed_limit", 321L * 1024,
                "headers", NativeEngine.args("Cookie", "sid=fixture-cookie", "Authorization", "Bearer fixture-auth"));
        String taskId = task.getString("id");
        try {
            EngineSmokeRunner.check("paused".equals(task.getString("status")), "合成 HTTPS 任务必须保持暂停");
            verifyTaskLinkProjection(task, original);
            JSONObject saved = (JSONObject) EngineSmokeRunner.call("domain_template_from_task", "id", taskId,
                    "name", "Task-derived fixture");
            String templateId = saved.getString("id");
            try {
                JSONArray templates = (JSONArray) EngineSmokeRunner.call("domain_templates_list");
                JSONObject persisted = find(templates, templateId);
                EngineSmokeRunner.check(host.equals(persisted.getString("domain_pattern"))
                                && persisted.getInt("connections") == 4 && persisted.getLong("speed_limit") == 321L * 1024,
                        "持久化模板应继承精确主机名、连接数和每秒字节限速");
                String payload = persisted.toString();
                EngineSmokeRunner.check(persisted.isNull("headers") && persisted.isNull("destination")
                                && persisted.isNull("completion_action") && !payload.contains("fixture-signature")
                                && !payload.contains("fixture-cookie") && !payload.contains("fixture-auth"),
                        "模板不能包含认证头、签名、目录或完成动作");
                JSONObject sameHost = (JSONObject) EngineSmokeRunner.call("domain_template_test", "url", "https://" + host + "/other.bin");
                JSONObject subdomain = (JSONObject) EngineSmokeRunner.call("domain_template_test", "url", "https://cdn." + host + "/other.bin");
                EngineSmokeRunner.check(templateId.equals(sameHost.optString("matched_template_id"))
                                && !subdomain.getBoolean("matched"), "来源模板仅自动匹配同一主机名");
            } finally {
                EngineSmokeRunner.call("domain_template_delete", "id", templateId);
            }
        } finally {
            EngineSmokeRunner.call("task_remove", "id", taskId, "deleteFiles", false);
        }
    }

    private static void verifyTaskLinkProjection(JSONObject task, String original) throws Exception {
        String id = task.getString("id");
        JSONObject visible = find((JSONArray) EngineSmokeRunner.call("tasks_list"), id);
        for (JSONObject data : new JSONObject[]{task, visible}) {
            String encoded = data.toString();
            EngineSmokeRunner.check(data.optBoolean("has_temporary_headers") && !data.has("headers")
                            && !encoded.contains("fixture-cookie") && !encoded.contains("fixture-auth")
                            && !encoded.contains("fixture-signature"),
                    "任务数据只能包含临时请求标记，不能包含认证信息或链接签名");
        }
        JSONObject selected = (JSONObject) EngineSmokeRunner.call("tasks_export_links", "ids", new JSONArray().put(id));
        EngineSmokeRunner.check(selected.getInt("count") == 1 && original.equals(selected.getString("text")),
                "显式复制指定任务时应保留下载链接所需的原始查询参数");
    }

    private static void verifyCompletedMd5(LoopbackMedia http) throws Exception {
        String path = "/task-workflow-md5.bin";
        byte[] original = "Maobu Fetch local MD5 verification fixture\n".getBytes(StandardCharsets.UTF_8);
        StringBuilder hex = new StringBuilder();
        for (byte value : MessageDigest.getInstance("MD5").digest(original)) {
            hex.append(String.format(Locale.ROOT, "%02x", value));
        }
        String expected = hex.toString();
        http.serve(path, original);
        JSONObject task = (JSONObject) EngineSmokeRunner.call("task_add", "url", http.url(path),
                "filename", path.substring(1), "expected_checksum", "md5:" + expected);
        String id = task.getString("id");
        try {
            awaitInitialVerification(id, expected);
            File saved = EngineSmokeRunner.awaitFile(id);
            EngineSmokeRunner.check(Arrays.equals(Files.readAllBytes(saved.toPath()), original), "已完成下载应与本地样本逐字节一致");
            expectVerifiedMd5(id, expected);

            byte[] changed = original.clone();
            changed[0] ^= 1;
            Files.write(saved.toPath(), changed);
            try {
                EngineSmokeRunner.call("task_verify", "id", id);
                throw new AssertionError("复校应读取当前文件并拒绝 MD5 不一致");
            } catch (Exception mismatch) {
                EngineSmokeRunner.check(mismatch.getMessage() != null && mismatch.getMessage().contains("MD5 校验不一致"),
                        "复校应报告实际 MD5 不一致");
            } finally {
                Files.write(saved.toPath(), original);
            }
            expectVerifiedMd5(id, expected);
        } finally {
            EngineSmokeRunner.call("task_remove", "id", id, "deleteFiles", true);
        }
    }

    private static void awaitInitialVerification(String id, String expected) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + 15_000;
        while (SystemClock.elapsedRealtime() < deadline) {
            JSONObject task = find((JSONArray) EngineSmokeRunner.call("tasks_list"), id);
            String status = task.getString("status");
            if ("completed".equals(status) && expected.equals(task.optString("checksum_sha256"))) return;
            if ("failed".equals(status)) throw new AssertionError("本地下载首次校验失败");
            EngineSmokeRunner.call("events", "timeoutMs", 250);
        }
        throw new AssertionError("等待本地下载首次 MD5 校验超时");
    }

    private static void verifyHistoryRedownload(LoopbackMedia http) throws Exception {
        String name = "history-redownload.bin";
        byte[] first = "first completed output".getBytes(StandardCharsets.UTF_8);
        byte[] second = "second completed output".getBytes(StandardCharsets.UTF_8);
        http.serve("/" + name, first);
        JSONObject task = (JSONObject) EngineSmokeRunner.call("task_add", "url", http.url("/" + name),
                "filename", name, "collision_policy", "rename");
        String id = task.getString("id");
        File original = EngineSmokeRunner.awaitFile(id);
        try {
            EngineSmokeRunner.call("task_archive", "id", id);
            EngineSmokeRunner.check("cancelled".equals(find((JSONArray) EngineSmokeRunner.call("tasks_list"), id).getString("status")),
                    "已完成任务应先归档到历史");
            http.serve("/" + name, second);
            EngineSmokeRunner.call("task_action", "id", id, "action", "redownload");
            File replacement = EngineSmokeRunner.awaitFile(id);
            EngineSmokeRunner.check(!replacement.equals(original)
                            && Arrays.equals(first, Files.readAllBytes(original.toPath()))
                            && Arrays.equals(second, Files.readAllBytes(replacement.toPath())),
                    "历史任务重新下载应按自动重命名策略保留已有成品，并写入新的完整文件");
        } finally {
            EngineSmokeRunner.call("task_remove", "id", id, "deleteFiles", true);
            Files.deleteIfExists(original.toPath());
        }
    }

    private static void verifyScopedCompletedClear(LoopbackMedia http) throws Exception {
        byte[] bytes = "Maobu Fetch completed record clear fixture\n".getBytes(StandardCharsets.UTF_8);
        String visible = addClearFixture(http, "clear-confirmed.bin", bytes, false);
        String historical = addClearFixture(http, "clear-not-confirmed.bin", bytes, false);
        String paused = addClearFixture(http, "clear-paused.bin", bytes, true);
        File visibleOutput = EngineSmokeRunner.awaitFile(visible);
        File historicalOutput = EngineSmokeRunner.awaitFile(historical);
        try {
            JSONArray before = (JSONArray) EngineSmokeRunner.call("tasks_list");
            long visibleCompleted = find(before, visible).getLong("completed_at");
            long historicalCompleted = find(before, historical).getLong("completed_at");
            JSONArray confirmed = new JSONArray().put(NativeEngine.args("id", visible, "completed_at", visibleCompleted));
            expectClearRejected("action", "clear_completed", "delete_files", false);
            expectClearRejected("action", "clear_completed_records");
            expectClearRejected("action", "clear_completed_records", "records", confirmed, "delete_files", true);
            JSONArray proper = (JSONArray) EngineSmokeRunner.call("tasks_list");
            EngineSmokeRunner.check(proper.length() == before.length(), "旧版或带文件删除请求的清理必须零修改");

            JSONArray stale = new JSONArray()
                    .put(NativeEngine.args("id", historical, "completed_at", historicalCompleted + 1))
                    .put(new JSONObject().put("id", paused).put("completed_at", JSONObject.NULL));
            JSONObject skipped = (JSONObject) EngineSmokeRunner.call("batch_action", "action", "clear_completed_records", "records", stale);
            EngineSmokeRunner.check(skipped.getInt("affected") == 0 && skipped.getInt("skipped") == 2,
                    "完成时间变化或任务仍未完成时应跳过");

            JSONObject report = (JSONObject) EngineSmokeRunner.call("batch_action", "action", "clear_completed_records", "records", confirmed);
            JSONArray after = (JSONArray) EngineSmokeRunner.call("tasks_list");
            EngineSmokeRunner.check(report.getInt("affected") == 1 && report.getInt("skipped") == 0 && report.getInt("failed") == 0
                    && after.length() == before.length() - 1, "只移除确认的已完成记录");
            EngineSmokeRunner.check("completed".equals(find(after, historical).getString("status"))
                    && "paused".equals(find(after, paused).getString("status")), "未确认或未完成的记录必须保留");
            EngineSmokeRunner.check(Arrays.equals(bytes, Files.readAllBytes(visibleOutput.toPath()))
                    && Arrays.equals(bytes, Files.readAllBytes(historicalOutput.toPath())), "清理记录必须保留文件原始内容");
        } finally {
            EngineSmokeRunner.call("task_remove", "id", visible, "deleteFiles", false);
            EngineSmokeRunner.call("task_remove", "id", historical, "deleteFiles", true);
            EngineSmokeRunner.call("task_remove", "id", paused, "deleteFiles", true);
            Files.deleteIfExists(visibleOutput.toPath());
        }
    }

    private static String addClearFixture(LoopbackMedia http, String filename, byte[] bytes, boolean paused) throws Exception {
        String path = "/" + filename;
        http.serve(path, bytes);
        JSONObject task = (JSONObject) EngineSmokeRunner.call("task_add", "url", http.url(path),
                "filename", filename, "start_paused", paused);
        return task.getString("id");
    }

    private static void expectClearRejected(Object... params) throws Exception {
        try {
            EngineSmokeRunner.call("batch_action", params);
            throw new AssertionError("应拒绝不安全的清理请求");
        } catch (Exception expected) {
            EngineSmokeRunner.check(expected.getMessage() != null && expected.getMessage().contains("清理已完成记录"),
                    "拒绝应说明清理记录的范围或文件保护");
        }
    }

    private static void expectVerifiedMd5(String id, String expected) throws Exception {
        JSONObject result = (JSONObject) EngineSmokeRunner.call("task_verify", "id", id);
        EngineSmokeRunner.check("completed".equals(result.getString("status"))
                        && expected.equals(result.getString("checksum_sha256")),
                "对已完成文件复校应返回正确的 MD5 摘要");
    }

    private static JSONObject find(JSONArray rows, String id) throws Exception {
        for (int index = 0; index < rows.length(); index++) {
            JSONObject row = rows.getJSONObject(index);
            if (id.equals(row.optString("id"))) return row;
        }
        throw new AssertionError("缺少预期的测试记录");
    }
}
