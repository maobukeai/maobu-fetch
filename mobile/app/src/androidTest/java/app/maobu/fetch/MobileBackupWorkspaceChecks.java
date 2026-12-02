package app.maobu.fetch;

import org.json.JSONArray;
import org.json.JSONObject;

final class MobileBackupWorkspaceChecks {
    private static final String PASSWORD = "workspace-test-密码";
    private static final String PORTABLE_URL = "https://file.invalid/portable-history";
    private static final String LOCAL_URL = "http://127.0.0.1/local-history";
    private static final String PRIVATE_PATH = "content://fixture/local-only";

    private MobileBackupWorkspaceChecks() {}

    static void run() throws Exception {
        JSONObject category = object("category_rule_save", "name", "Portable archives", "rule_type", "ext",
                "pattern", "zip,7z", "target_directory", "Portable");
        JSONObject cleanup = object("cleanup_rule_save", "id", "custom-portable-cleanup", "name", "Portable cleanup",
                "pattern", "^Portable-");
        JSONObject template = object("domain_template_save", "name", "Portable domain", "domain_pattern", "file.invalid",
                "connections", 4, "headers", NativeEngine.args("Referer", "https://file.invalid/?token=fixture"));
        JSONObject view = object("saved_view_save", "name", "Portable view", "filter",
                NativeEngine.args("sort", "文件名", "domain", "file.invalid", "date", "custom",
                        "dateStart", "2026-11-01", "dateEnd", "2026-11-16", "unknown_path", PRIVATE_PATH));
        String categoryId = category.getString("id");
        String cleanupId = cleanup.getString("id");
        String templateId = template.getString("id");
        String viewId = view.getString("id");
        NativeEngine.run("composer_history_remember", NativeEngine.args("url", PORTABLE_URL));
        NativeEngine.run("composer_history_remember", NativeEngine.args("url", LOCAL_URL));

        String document = exportAndPreview();
        NativeEngine.run("category_rule_delete", NativeEngine.args("id", categoryId));
        NativeEngine.run("cleanup_rule_delete", NativeEngine.args("id", cleanupId));
        NativeEngine.run("domain_template_delete", NativeEngine.args("id", templateId));
        NativeEngine.run("saved_view_delete", NativeEngine.args("id", viewId));
        NativeEngine.run("composer_history_clear", new JSONObject());
        verifyDefaultOff(document, templateId);

        JSONObject selected = restore(document, true);
        EngineSmokeRunner.check(selected.getInt("workspace_imported") == 4 && selected.getInt("recent_urls_imported") == 1,
                "选中后恢复四项规则或视图，以及唯一可携带的历史链接");
        EngineSmokeRunner.check("ext".equals(find(rows("category_rules_list"), categoryId).getString("rule_type")),
                "扩展名规则类型和 ID 应原样恢复");
        JSONObject restoredCleanup = find(rows("cleanup_rules_list"), cleanupId);
        EngineSmokeRunner.check("^Portable-".equals(restoredCleanup.getString("pattern")),
                "文件名清理规则应恢复可用表达式");
        JSONObject restoredTemplate = find(rows("domain_templates_list"), templateId);
        EngineSmokeRunner.check(restoredTemplate.getInt("connections") == 4 && restoredTemplate.isNull("headers")
                && restoredTemplate.isNull("destination"), "恢复域名模板时剔除请求头与目录");
        JSONObject restoredView = find(rows("saved_views_list"), viewId).getJSONObject("filter");
        EngineSmokeRunner.check("file.invalid".equals(restoredView.getString("domain")) && !restoredView.has("unknown_path")
                && "custom".equals(restoredView.getString("date"))
                && "2026-11-01".equals(restoredView.getString("dateStart")) && "2026-11-16".equals(restoredView.getString("dateEnd")),
                "恢复筛选视图仅允许已知的可迁移字段");
        JSONArray history = rows("composer_history_list");
        EngineSmokeRunner.check(history.length() == 1 && PORTABLE_URL.equals(history.getJSONObject(0).getString("url")),
                "本机地址不得写入恢复的历史");
        verifyClientState(selected.getJSONObject("client_workspace"));

        restoredTemplate.put("name", "Retain local template");
        NativeEngine.run("domain_template_save", restoredTemplate);
        restoredCleanup.put("enabled", false);
        NativeEngine.run("cleanup_rule_save", restoredCleanup);
        JSONObject repeated = restore(document, true);
        EngineSmokeRunner.check(repeated.getInt("workspace_imported") == 0 && repeated.getInt("recent_urls_imported") == 0
                && !find(rows("cleanup_rules_list"), cleanupId).getBoolean("enabled")
                && "Retain local template".equals(find(rows("domain_templates_list"), templateId).getString("name")),
                "重复恢复应保留本机修改并跳过现有规则及链接");
    }

    private static String exportAndPreview() throws Exception {
        JSONObject client = NativeEngine.args("mobile_prefs", NativeEngine.args("theme_mode", "dark", "media_quality_max", 720,
                "clipboard_enabled", false, "default_completion_action", "open", "forbidden", PRIVATE_PATH),
                "speed_presets_kbps", new JSONArray().put(317).put(317),
                "manual_templates", new JSONArray().put(NativeEngine.args("id", "manual-fixture", "name", "Manual portable",
                        "connections", 8, "scheduled_at", "23:59", "save_dir_uri", PRIVATE_PATH,
                        "headers", NativeEngine.args("Cookie", "fixture-only"))));
        JSONObject legacy = object("settings_export", "include_recent_urls", true, "client_workspace", client);
        JSONObject legacyBody = new JSONObject(legacy.getString("json"));
        EngineSmokeRunner.check(!legacyBody.has("workspace") && !legacyBody.has("recent_urls"),
                "脱敏旧格式不应接收扩展字段");
        JSONObject result = object("settings_export", "password", PASSWORD, "include_recent_urls", true, "client_workspace", client);
        String document = result.getString("json");
        EngineSmokeRunner.check(result.getBoolean("encrypted") && !document.contains(PRIVATE_PATH) && !document.contains(PORTABLE_URL),
                "设备备份文档仅暴露密文和加密参数");
        JSONObject preview = object("settings_import_preview", "json", document, "password", PASSWORD);
        EngineSmokeRunner.check(preview.getInt("workspace_count") >= 6 && preview.getInt("recent_url_count") == 1
                && preview.getBoolean("has_mobile_prefs"), "解锁只预览可迁移内容数量");
        return document;
    }

    private static void verifyDefaultOff(String document, String templateId) throws Exception {
        JSONObject result = restore(document, false);
        JSONObject client = result.getJSONObject("client_workspace");
        EngineSmokeRunner.check(result.getInt("workspace_imported") == 0 && result.getInt("recent_urls_imported") == 0
                && client.isNull("mobile_prefs") && client.getJSONArray("manual_templates").length() == 0
                && find(rows("domain_templates_list"), templateId) == null && rows("composer_history_list").length() == 0,
                "扩展恢复需要单独确认，默认不应用到本机");
    }

    private static void verifyClientState(JSONObject state) throws Exception {
        JSONObject prefs = state.getJSONObject("mobile_prefs");
        JSONObject template = state.getJSONArray("manual_templates").getJSONObject(0);
        JSONArray speeds = state.getJSONArray("speed_presets_kbps");
        EngineSmokeRunner.check("dark".equals(prefs.getString("theme_mode")) && prefs.getInt("media_quality_max") == 720
                && !prefs.getBoolean("clipboard_enabled") && "open".equals(prefs.getString("default_completion_action"))
                && !prefs.has("forbidden"), "手机偏好只返回已批准的字段");
        EngineSmokeRunner.check("manual-fixture".equals(template.getString("id")) && template.getInt("connections") == 8
                && "23:59".equals(template.getString("scheduled_at"))
                && !template.has("save_dir_uri") && !template.has("headers") && speeds.length() == 1 && speeds.getInt(0) == 317,
                "模板保留计划时间、排除本机目录和凭据，限速预设去重");
    }

    private static JSONObject restore(String document, boolean extras) throws Exception {
        JSONObject args = NativeEngine.args("json", document, "password", PASSWORD,
                "include_tasks", false, "include_tags", false, "include_settings", false);
        if (extras) {
            args.put("include_workspace", true);
            args.put("include_mobile_prefs", true);
            args.put("include_recent_urls", true);
        }
        return (JSONObject) NativeEngine.run("settings_import", args);
    }

    private static JSONObject find(JSONArray records, String id) throws Exception {
        for (int i = 0; i < records.length(); i++) {
            JSONObject row = records.getJSONObject(i);
            if (id.equals(row.getString("id"))) return row;
        }
        return null;
    }

    private static JSONArray rows(String command) throws Exception {
        return (JSONArray) NativeEngine.run(command, new JSONObject());
    }

    private static JSONObject object(String command, Object... args) throws Exception {
        return (JSONObject) NativeEngine.run(command, NativeEngine.args(args));
    }
}
