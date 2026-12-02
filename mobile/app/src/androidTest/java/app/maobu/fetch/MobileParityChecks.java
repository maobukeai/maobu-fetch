package app.maobu.fetch;

import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.graphics.Bitmap;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Base64;
import java.io.File;
import java.io.IOException;
import java.util.Arrays;
import java.util.Calendar;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

final class MobileParityChecks {
    private MobileParityChecks() {}

    static void run(Context context, LoopbackMedia http, Bundle report) throws Exception {
        verifyFrame();
        verifyRequestOptions();
        verifyCompletionPreference(context);
        verifyDefaultCompletionPreference(context);
        File root = new File(context.getCacheDir(), "mobile-parity-" + UUID.randomUUID());
        NativeEngine.initTrust(context);
        NativeEngine.run("init", NativeEngine.args("dataDir", root.getPath(),
                "downloadDir", new File(root, "downloads").getPath()));
        try {
            verifyOpenFilePreference(root);
            verifyLanguagePreference(root);
            verifyHistory();
            verifyArchive();
            verifyRetainedArchiveOutput(http);
            verifyProtectedBackup();
            MobileBackupWorkspaceChecks.run();
            MobileTransferNoticeChecks.run(context, http);
            MobileQueueActionChecks.run(context, http);
            MobileTaskWorkflowChecks.run(context, http);
            MobilePlatformNamingChecks.run(http);
            MobileTaskListChecks.run(new File(root, "downloads"));
            verifyLocalSchedule(http);
        } finally { NativeEngine.run("shutdown", new JSONObject()); }
        report.putString("result", "PNG, request headers, default file opening, app language persistence, link history, archive, protected backup, notifications, task and media naming templates, task list JSON, MD5 reverify and local bandwidth schedule verified");
    }

    private static void verifyFrame() throws Exception {
        Bitmap bitmap = Bitmap.createBitmap(16, 9, Bitmap.Config.ARGB_8888);
        bitmap.eraseColor(0xff0854c1);
        byte[] png = VideoFrame.encode(bitmap);
        byte[] decoded = VideoFrame.decode(Base64.encodeToString(png, Base64.NO_WRAP));
        EngineSmokeRunner.check(Arrays.equals(png, decoded), "PNG 通过两种播放器入口后应逐字节一致");
        try {
            VideoFrame.decode("bm90IGEgUE5H");
            throw new AssertionError("拒绝 PNG 以外的数据");
        } catch (IOException expected) { /* Invalid bytes were rejected before opening a picker. */ }
    }

    private static void verifyRequestOptions() throws Exception {
        JSONObject input = NativeEngine.args("url", "https://file.invalid/archive.bin", "priority", -1,
                "completion_action", "export", "headers", NativeEngine.args("Authorization", "Bearer synthetic"));
        JSONObject sanitized = DocumentActions.sanitizeTaskRequest(input);
        EngineSmokeRunner.check(sanitized.getInt("priority") == -1, "下载优先级到达 Rust 请求");
        EngineSmokeRunner.check(!sanitized.has("completion_action"), "Android 完成动作由文件导出层接管");
        EngineSmokeRunner.check("Bearer synthetic".equals(sanitized.getJSONObject("headers").getString("Authorization")),
                "HTTPS 应允许经用户确认的 Authorization");
        input.put("url", "http://file.invalid/archive.bin");
        try {
            DocumentActions.sanitizeTaskRequest(input);
        } catch (Exception expected) { return; }
        throw new AssertionError("HTTP 不能发送 Authorization");
    }

    private static void verifyHistory() throws Exception {
        NativeEngine.run("composer_history_remember", NativeEngine.args("url", "https://file.invalid/public.bin"));
        NativeEngine.run("composer_history_remember", NativeEngine.args("url", "https://file.invalid/signed.bin?token=fixture"));
        JSONArray rows = (JSONArray) NativeEngine.run("composer_history_list", new JSONObject());
        EngineSmokeRunner.check(rows.length() == 1 && "https://file.invalid/public.bin".equals(rows.getJSONObject(0).getString("url")),
                "签名链接不应出现在最近链接");
        NativeEngine.run("composer_history_clear", new JSONObject());
        EngineSmokeRunner.check(((JSONArray) NativeEngine.run("composer_history_list", new JSONObject())).length() == 0,
                "最近链接能够明确清空");
    }

    private static void verifyCompletionPreference(Context context) {
        String id = UUID.randomUUID().toString();
        try {
            EngineSmokeRunner.check("none".equals(DownloadDirectories.completionAction(context, id)),
                    "默认完成动作不会自动预览");
            DownloadDirectories.rememberTaskOptions(context, id, "", "", "open");
            EngineSmokeRunner.check("open".equals(DownloadDirectories.completionAction(context, id)),
                    "显式选择的前台预览应保存在本机");
            DownloadDirectories.rememberTaskOptions(context, id, "", "", "export");
            EngineSmokeRunner.check("export".equals(DownloadDirectories.completionAction(context, id)),
                    "导出动作不会自动打开播放器");
        } finally { DownloadDirectories.forgetTask(context, id); }
    }

    private static void verifyDefaultCompletionPreference(Context context) throws Exception {
        String name = "completion-default-fixture-" + UUID.randomUUID();
        SharedPreferences preferences = context.getSharedPreferences(name, Context.MODE_PRIVATE);
        try {
            EngineSmokeRunner.check("none".equals(MobileCompletionPreference.read(preferences)),
                    "没有新字段的旧偏好须继续保持无操作");
            SharedPreferences.Editor editor = preferences.edit();
            MobileCompletionPreference.patch(editor, NativeEngine.args(MobileCompletionPreference.KEY, "export"));
            EngineSmokeRunner.check(editor.commit(), "无法保存默认完成动作测试数据");
            EngineSmokeRunner.check("export".equals(MobileCompletionPreference.read(preferences)), "完成动作默认值保存失败");
            editor = preferences.edit();
            MobileCompletionPreference.patch(editor, NativeEngine.args("theme_mode", "system"));
            EngineSmokeRunner.check(editor.commit() && "export".equals(MobileCompletionPreference.read(preferences)),
                    "更改其他偏好不能重置默认完成动作");
            try {
                MobileCompletionPreference.patch(preferences.edit(), NativeEngine.args(MobileCompletionPreference.KEY, "shutdown"));
                throw new AssertionError("不得保存桌面端关机完成动作");
            } catch (IOException expected) {
                EngineSmokeRunner.check("export".equals(MobileCompletionPreference.read(preferences)),
                        "拒绝桌面动作后应保留当前默认值");
            }
        } finally { context.deleteSharedPreferences(name); }
    }

    private static void verifyOpenFilePreference(File root) throws Exception {
        String field = "open_file_action";
        JSONObject initial = (JSONObject) NativeEngine.run("settings_get", new JSONObject());
        EngineSmokeRunner.check("builtin".equals(initial.getString(field)), "已完成媒体默认使用内置播放器与看图器");
        NativeEngine.run("settings_save", NativeEngine.args(field, "system"));
        JSONArray events = (JSONArray) NativeEngine.run("events", NativeEngine.args("timeoutMs", 0));
        boolean updated = false;
        for (int i = 0; i < events.length(); i++) {
            JSONObject event = events.getJSONObject(i);
            if ("settings-updated".equals(event.optString("name"))) {
                updated |= "system".equals(event.getJSONObject("payload").optString(field));
            }
        }
        EngineSmokeRunner.check(updated, "打开方式保存后应发布设置更新事件");
        NativeEngine.run("settings_save", NativeEngine.args("verify_after_download", false));
        try {
            NativeEngine.run("settings_save", NativeEngine.args(field, "unsupported"));
            throw new AssertionError("应拒绝未知的媒体打开方式");
        } catch (Exception expected) {
            EngineSmokeRunner.check(expected.getMessage().contains("打开方式请选择"), "应说明支持的打开方式");
        }
        JSONObject current = (JSONObject) NativeEngine.run("settings_get", new JSONObject());
        EngineSmokeRunner.check("system".equals(current.getString(field)), "省略字段或拒绝无效值后应保留系统打开方式");
        try (SQLiteDatabase db = SQLiteDatabase.openDatabase(new File(root, "lumaget.db").getPath(),
                null, SQLiteDatabase.OPEN_READONLY);
                Cursor stored = db.rawQuery("SELECT value FROM app_state WHERE key = ?", new String[] {"settings"})) {
            EngineSmokeRunner.check(stored.moveToFirst() && "system".equals(new JSONObject(stored.getString(0)).getString(field)),
                    "重启前应将系统打开方式持久化到下载引擎数据库");
        }
        verifyOpenFilePreferenceBackup(field);
    }

    private static void verifyOpenFilePreferenceBackup(String field) throws Exception {
        JSONObject exported = (JSONObject) NativeEngine.run("settings_export", new JSONObject());
        String backup = exported.getString("json");
        EngineSmokeRunner.check("system".equals(new JSONObject(backup).getJSONObject("settings").getString(field)),
                "设置备份应记录已完成媒体的打开方式");
        NativeEngine.run("settings_save", NativeEngine.args(field, "builtin"));
        JSONObject result = (JSONObject) NativeEngine.run("settings_import", NativeEngine.args("json", backup));
        JSONObject restored = (JSONObject) NativeEngine.run("settings_get", new JSONObject());
        EngineSmokeRunner.check(result.getBoolean("settings_applied") && "system".equals(restored.getString(field)),
                "还原设置备份应恢复已保存的媒体打开方式");
    }

    private static void verifyLanguagePreference(File root) throws Exception {
        JSONObject settings = (JSONObject) NativeEngine.run("settings_get", new JSONObject());
        EngineSmokeRunner.check("zh-CN".equals(settings.getString("language")), "默认界面语言应为简体中文");
        NativeEngine.run("settings_save", NativeEngine.args("language", "en"));
        JSONArray events = (JSONArray) NativeEngine.run("events", NativeEngine.args("timeoutMs", 0));
        boolean changed = false;
        for (int i = 0; i < events.length(); i++) {
            JSONObject event = events.getJSONObject(i);
            if ("settings-updated".equals(event.optString("name"))) {
                changed |= "en".equals(event.getJSONObject("payload").optString("language"));
            }
        }
        EngineSmokeRunner.check(changed, "界面语言保存后应发布设置更新事件");
        try {
            NativeEngine.run("settings_save", NativeEngine.args("language", "unknown"));
            throw new AssertionError("应拒绝不支持的界面语言");
        } catch (Exception expected) {
            EngineSmokeRunner.check(expected.getMessage().contains("界面语言"), "应返回可操作的语言设置提示");
        }
        try (SQLiteDatabase db = SQLiteDatabase.openDatabase(new File(root, "lumaget.db").getPath(),
                null, SQLiteDatabase.OPEN_READONLY);
                Cursor stored = db.rawQuery("SELECT value FROM app_state WHERE key = ?", new String[] {"settings"})) {
            EngineSmokeRunner.check(stored.moveToFirst() && "en".equals(new JSONObject(stored.getString(0)).getString("language")),
                    "应持久化有效语言并保留最后保存的选择");
        }
        String backup = ((JSONObject) NativeEngine.run("settings_export", new JSONObject())).getString("json");
        EngineSmokeRunner.check("en".equals(new JSONObject(backup).getJSONObject("settings").getString("language")),
                "配置备份应包含界面语言");
        NativeEngine.run("settings_save", NativeEngine.args("language", "zh-CN"));
        JSONObject imported = (JSONObject) NativeEngine.run("settings_import", NativeEngine.args("json", backup));
        settings = (JSONObject) NativeEngine.run("settings_get", new JSONObject());
        EngineSmokeRunner.check(imported.getBoolean("settings_applied") && "en".equals(settings.getString("language")),
                "恢复配置应恢复界面语言");
        NativeEngine.run("settings_save", NativeEngine.args("language", "zh-CN"));
    }

    private static void verifyArchive() throws Exception {
        JSONObject created = (JSONObject) NativeEngine.run("task_add", NativeEngine.args(
                "url", "https://file.invalid/archived.bin", "filename", "archived.bin", "start_paused", true));
        String id = created.getString("id");
        EngineSmokeRunner.call("task_action", "id", id, "action", "cancel");
        EngineSmokeRunner.check(!hasHistoryOutput(id), "普通取消没有归档文件归属");
        NativeEngine.run("task_archive", NativeEngine.args("id", id, "deleteFiles", false));
        JSONArray tasks = (JSONArray) NativeEngine.run("tasks_list", new JSONObject());
        EngineSmokeRunner.check(tasks.length() == 1 && id.equals(tasks.getJSONObject(0).getString("id"))
                && "cancelled".equals(tasks.getJSONObject(0).getString("status")), "归档保留历史记录和稳定任务 ID");
        EngineSmokeRunner.check(!hasHistoryOutput(id), "未完成任务归档后不应显示文件动作");
        NativeEngine.run("task_remove", NativeEngine.args("id", id, "deleteFiles", false));
        EngineSmokeRunner.check(((JSONArray) NativeEngine.run("tasks_list", new JSONObject())).length() == 0,
                "永久移除历史记录使用独立动作");
    }

    private static boolean hasHistoryOutput(String id) throws Exception {
        return Boolean.TRUE.equals(EngineSmokeRunner.call("task_history_output_available", "id", id));
    }

    private static void verifyRetainedArchiveOutput(LoopbackMedia http) throws Exception {
        byte[] contents = new byte[] {2, 7, 1, 8};
        http.serve("/retained-history.bin", contents);
        JSONObject row = (JSONObject) EngineSmokeRunner.call("task_add", "url", http.url("/retained-history.bin"),
                "filename", "retained-history.bin");
        String id = row.getString("id");
        try {
            File original = EngineSmokeRunner.awaitFile(id).getCanonicalFile();
            EngineSmokeRunner.check(!hasHistoryOutput(id), "活动完成列表继续使用普通文件入口");
            EngineSmokeRunner.call("task_archive", "id", id, "deleteFiles", false);
            EngineSmokeRunner.check(hasHistoryOutput(id), "已确认归属并实际存在的 HTTP 归档文件可打开");
            File retained = new File((String) EngineSmokeRunner.call("task_file_path", "id", id)).getCanonicalFile();
            EngineSmokeRunner.check(retained.equals(original) && Arrays.equals(java.nio.file.Files.readAllBytes(retained.toPath()), contents),
                    "历史中打开的文件与原下载完全相同");
            java.nio.file.Files.delete(retained.toPath());
            EngineSmokeRunner.check(!hasHistoryOutput(id), "已归档的成品若被移除立即失去文件动作");
        } finally {
            EngineSmokeRunner.call("task_remove", "id", id, "deleteFiles", true);
        }
        EngineSmokeRunner.check(!hasHistoryOutput(id), "已移除的记录不提供历史文件入口");
    }

    private static void verifyProtectedBackup() throws Exception {
        String url = "https://file.invalid/portable.bin";
        String password = "isolated-设备备份";
        JSONObject created = (JSONObject) NativeEngine.run("task_add", NativeEngine.args(
                "url", url, "filename", "portable.bin", "priority", -1, "start_paused", true));
        JSONObject backup = (JSONObject) NativeEngine.run("settings_export", NativeEngine.args("password", password));
        String document = backup.getString("json");
        EngineSmokeRunner.check(backup.getBoolean("encrypted") && !document.contains(url) && !document.contains(password),
                "加密备份只返回密文和加密参数");
        JSONObject locked = (JSONObject) NativeEngine.run("settings_import_preview", NativeEngine.args("json", document));
        EngineSmokeRunner.check(locked.getBoolean("requires_password"), "预览加密备份先要求密码");
        try {
            NativeEngine.run("settings_import_preview", NativeEngine.args("json", document, "password", "wrong-password"));
            throw new AssertionError("错误密码拒绝预览");
        } catch (Exception expected) {
            EngineSmokeRunner.check(expected.getMessage() != null && expected.getMessage().contains("密码错误"),
                    "拒绝原因应标明密码错误或备份损坏");
        }
        JSONObject preview = (JSONObject) NativeEngine.run("settings_import_preview",
                NativeEngine.args("json", document, "password", password));
        EngineSmokeRunner.check(preview.getInt("task_count") == 0 && preview.getInt("skipped_tasks") == 1,
                "预览应将本机已有任务计为跳过");
        String legacy = new JSONObject().put("tasks", new JSONArray()
                .put(NativeEngine.args("url", url))
                .put(NativeEngine.args("url", "https://file.invalid/new.mp4", "kind", "media-file"))
                .put(NativeEngine.args("url", "https://file.invalid/new.mp4", "kind", "media-file")))
                .toString();
        JSONObject legacyPreview = (JSONObject) NativeEngine.run("settings_import_preview", NativeEngine.args("json", legacy));
        EngineSmokeRunner.check(legacyPreview.getInt("task_count") == 1 && legacyPreview.getInt("skipped_tasks") == 2
                && legacyPreview.getInt("media_task_count") == 1, "旧备份应跳过本机已有与文件内重复，分类只计算可恢复任务");
        JSONArray existing = (JSONArray) NativeEngine.run("tasks_list", new JSONObject());
        EngineSmokeRunner.check(existing.length() == 1 && created.getString("id").equals(existing.getJSONObject(0).getString("id"))
                && "paused".equals(existing.getJSONObject(0).getString("status")), "预览不得改动已有任务");
        NativeEngine.run("task_remove", NativeEngine.args("id", created.getString("id"), "deleteFiles", false));
        JSONObject missing = (JSONObject) NativeEngine.run("settings_import_preview",
                NativeEngine.args("json", document, "password", password));
        EngineSmokeRunner.check(missing.getInt("task_count") == 1 && missing.getInt("skipped_tasks") == 0,
                "本机删除旧记录后，预览应允许恢复任务");
        JSONObject imported = (JSONObject) NativeEngine.run("settings_import", NativeEngine.args("json", document,
                "password", password, "include_settings", false, "include_tags", false, "include_tasks", true));
        JSONArray tasks = (JSONArray) NativeEngine.run("tasks_list", new JSONObject());
        EngineSmokeRunner.check(imported.getInt("tasks_imported") == 1 && tasks.length() == 1
                && "paused".equals(tasks.getJSONObject(0).getString("status"))
                && tasks.getJSONObject(0).getInt("priority") == -1, "恢复任务保持暂停、保留优先级");
    }

    private static void verifyLocalSchedule(LoopbackMedia http) throws Exception {
        Calendar local = Calendar.getInstance();
        int minute = local.get(Calendar.HOUR_OF_DAY) * 60 + local.get(Calendar.MINUTE);
        byte[] fixture = new byte[1024 * 1024];
        http.serve("/local-schedule.bin", fixture);
        NativeEngine.run("settings_save", NativeEngine.args("speed_limit_kbps", 1, "scheduled_limit",
                NativeEngine.args("enabled", true, "start_minutes", (minute + 1438) % 1440,
                        "end_minutes", (minute + 3) % 1440, "limit_kbps", 0)));
        long started = SystemClock.elapsedRealtime();
        JSONObject task = (JSONObject) NativeEngine.run("task_add", NativeEngine.args(
                "url", http.url("/local-schedule.bin"), "filename", "local-schedule.bin"));
        String id = task.getString("id");
        try {
            File downloaded = EngineSmokeRunner.awaitFile(id);
            EngineSmokeRunner.check(downloaded.length() == fixture.length && SystemClock.elapsedRealtime() - started < 10_000,
                    "设备本地时间命中不限速窗口时，1 KiB/s 的基础额度应立即失效");
        } finally {
            NativeEngine.run("task_remove", NativeEngine.args("id", id, "deleteFiles", true));
        }
    }
}
