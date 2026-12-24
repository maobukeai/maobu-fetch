package app.maobu.fetch;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;
import android.webkit.CookieManager;
import app.maobu.fetch.media.MediaResolver;
import app.maobu.fetch.media.MediaChoice;
import app.maobu.fetch.media.EnhancedResolver;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;

final class MobileCommands {
    static final String PREFS = "maobu_mobile_prefs";
    static final String KEY_MEDIA_QUALITY = "media_quality_max";
    static final String KEY_THEME_MODE = "theme_mode";
    private final MainActivity activity;
    private final CloudShares shares;
    private final PlatformDownloads media;
    private final TelegramDownloads telegram;

    MobileCommands(MainActivity activity) {
        this.activity = activity;
        this.shares = new CloudShares(activity);
        media = new PlatformDownloads(activity);
        telegram = new TelegramDownloads(activity);
    }

    static String normalizeTheme(String raw) {
        return "light".equals(raw) || "dark".equals(raw) ? raw : "system";
    }

    void submit(int id, String name, JSONObject args) {
        if (activity.nativePlayer != null && activity.nativePlayer.handleCommand(id, name, args)) return;
        switch (name) {
            case "dir_pick": activity.runOnUiThread(() -> activity.directories.pickGlobal(id)); return;
            case "dir_pick_for_task": activity.runOnUiThread(() -> activity.directories.pickForTask(id)); return;
            case "media_inspect": activity.runOnUiThread(() -> media.inspect(id, args)); return;
            case "media_authorize": activity.runOnUiThread(() -> media.authorize(id, args.optString("key"))); return;
            case "media_cancel": activity.runOnUiThread(() -> { media.cancel(args.optString("request")); activity.done(id, true); }); return;
            case "media_add": activity.io.execute(() -> media.add(id, args)); return;
            case "telegram_scan": activity.io.execute(() -> telegram.scan(id, args)); return;
            case "telegram_add": TransferRuntime.commands.execute(() -> telegram.add(id, args)); return;
            case "telegram_open": activity.runOnUiThread(() -> telegram.open(id, args)); return;
            case "telegram_web_open": activity.runOnUiThread(() -> telegram.openWeb(id, args)); return;
            case "telegram_pick_saved": activity.runOnUiThread(() -> activity.telegramImports.pick(id, args.optString("message"))); return;
            case "telegram_cancel_import": activity.runOnUiThread(() -> activity.telegramImports.cancel(id, args.optString("message"))); return;
            case "tg_mtproto_status": case "tg_mtproto_configure":
            case "tg_mtproto_qr_start": case "tg_mtproto_qr_poll":
            case "tg_mtproto_send_code": case "tg_mtproto_sign_in":
            case "tg_mtproto_password": case "tg_mtproto_logout":
            case "tg_mtproto_inspect": case "tg_mtproto_dialogs": case "tg_mtproto_scan_chat":
                activity.io.execute(() -> execute(id, name, args)); return;
            case "tg_mtproto_download":
                activity.runOnUiThread(activity::startTransfer);
                activity.io.execute(() -> execute(id, name, args)); return;
            case "lan_drop_scan_qr": activity.runOnUiThread(() -> activity.startLanDropQrScan(id)); return;
            case "clipboard_enabled": activity.runOnUiThread(() -> {
                if (args.has("value")) activity.clipLinks.setEnabled(args.optBoolean("value"));
                activity.done(id, activity.clipLinks.enabled());
            }); return;
            case "copy_text": activity.runOnUiThread(() -> {
                activity.copyText(args.optString("label", "猫步下载器"), args.optString("text", ""));
                activity.done(id, true);
            }); return;
            case "screen_orientation": activity.runOnUiThread(() -> {
                String mode = args.optString("mode", "unspecified");
                boolean fullscreen = args.has("fullscreen") ? args.optBoolean("fullscreen", false)
                        : args.has("immersive") ? args.optBoolean("immersive", false)
                        : "landscape".equals(mode);
                activity.applyOrientation(mode, fullscreen);
                activity.done(id, true);
            }); return;
            case "mobile_prefs_get": activity.runOnUiThread(() -> {
                try {
                    SharedPreferences prefs = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
                    activity.done(id, NativeEngine.args(KEY_MEDIA_QUALITY, prefs.getInt(KEY_MEDIA_QUALITY, 0),
                            KEY_THEME_MODE, normalizeTheme(prefs.getString(KEY_THEME_MODE, "system")),
                            MobileCompletionPreference.KEY, MobileCompletionPreference.read(prefs)));
                } catch (Exception e) { activity.fail(id, "读取手机偏好设置失败"); }
            }); return;
            case "mobile_prefs_set": activity.runOnUiThread(() -> {
                try {
                    SharedPreferences prefs = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
                    int quality = args.has(KEY_MEDIA_QUALITY) ? Math.max(0, Math.min(4320, args.optInt(KEY_MEDIA_QUALITY, 0))) : prefs.getInt(KEY_MEDIA_QUALITY, 0);
                    String theme = args.has(KEY_THEME_MODE) ? normalizeTheme(args.optString(KEY_THEME_MODE, "system")) : normalizeTheme(prefs.getString(KEY_THEME_MODE, "system"));
                    SharedPreferences.Editor editor = prefs.edit().putInt(KEY_MEDIA_QUALITY, quality).putString(KEY_THEME_MODE, theme);
                    MobileCompletionPreference.patch(editor, args);
                    editor.apply();
                    if (args.has(KEY_THEME_MODE)) activity.applyThemeMode(theme);
                    activity.done(id, NativeEngine.args(KEY_MEDIA_QUALITY, quality, KEY_THEME_MODE, theme,
                            MobileCompletionPreference.KEY, MobileCompletionPreference.read(prefs)));
                } catch (Exception e) { activity.fail(id, "保存手机偏好设置失败"); }
            }); return;
            case "preview_release": LocalPage.releasePreview(args.optString("token")); activity.done(id, true); return;
            case "bootstrap": activity.bootstrap(id); return;
            case "clipboard": activity.runOnUiThread(() -> activity.done(id, activity.clipboardText())); return;
            case "notification_access": activity.runOnUiThread(() -> {
                try { activity.done(id, NotificationAccess.status(activity)); }
                catch (Exception e) { activity.fail(id, "无法读取 Android 通知状态"); }
            }); return;
            case "notification_settings_open": activity.runOnUiThread(() ->
                    NotificationAccess.openSettings(activity, id, args.optString("channel", ""))); return;
            case "pick_torrent": activity.runOnUiThread(() -> activity.documents.pick(id)); return;
            case "pick_local_videos": activity.runOnUiThread(() -> activity.documents.pickVideos(id)); return;
            case "release_local_videos": activity.documents.localVideos.release(args.optJSONArray("tokens")); activity.done(id, true); return;
            case "pick_local_images": activity.runOnUiThread(() -> activity.documents.pickImages(id)); return;
            case "release_local_images": activity.documents.localImages.release(args.optJSONArray("tokens")); activity.done(id, true); return;
            case "pick_local_subtitle": activity.runOnUiThread(() -> activity.documents.pickSubtitle(id)); return;
            case "pick_json_file": activity.runOnUiThread(() -> activity.documents.pickJson(id)); return;
            case "export_json_file": activity.runOnUiThread(() ->
                    activity.documents.exportJson(id, args.optString("filename"), args.optString("content"))); return;
            case "diagnostics_export_recent": activity.io.execute(() -> DiagnosticDocuments.start(activity, id)); return;
            case "export_player_frame": activity.io.execute(() -> {
                try { activity.documents.exportFrame(id, VideoFrame.decode(args.optString("png"))); }
                catch (java.io.IOException e) { activity.fail(id, e.getMessage()); }
            }); return;
            case "copy_player_frame": activity.io.execute(() -> {
                try { PlayerFrameClipboard.copy(activity, id, VideoFrame.decode(args.optString("png"))); }
                catch (java.io.IOException e) { activity.fail(id, e.getMessage()); }
            }); return;
            case "site_session_open": activity.runOnUiThread(() -> AppUpdater.siteSessionOpen(activity, args, id)); return;
            case "resolve_page": activity.runOnUiThread(() -> page(id, args)); return;
            case "page_extract_links": activity.runOnUiThread(() -> extractPageLinks(id, args)); return;
            case "drive_inspect": case "drive_add": case "remote_torrent":
            case "extractor_status": case "extractor_clear": case "storage_info": case "cache_clear":
            case "download_residue_inspect": case "download_residue_clear":
            case "precheck_url": case "page_filter_links": case "composer_duplicate_check": case "composer_history_list": case "proxy_test": case "bt_update_trackers":
            case "media_thumb": case "media_subtitles": case "subtitle_read":
            case "image_file_info": case "image_copy":
            case "platform_compatibility_list": case "platform_compatibility_verify": case "tags_list": case "task_tags_map":
            case "diagnose_task": case "settings_export": case "task_list_export": case "task_list_import_preview":
            case "task_wait_reason": case "task_history_output_available":
            case "task_open_source":
            case "lan_drop_parse_uri": case "lan_drop_pull": case "lan_drop_push":
            case "app_info": case "app_check_update": case "app_update_download": case "app_install_apk":
            case "open_external_url": case "update_prefs_get": case "update_prefs_set":
            case "site_sessions_list": case "site_session_clear":
            case "cleanup_rules_list": case "saved_views_list":
            case "share_file":
            case "dir_get": case "dir_reset": case "dir_open": case "dir_set_auto_save":
            case "category_rules_list": case "task_templates_list": case "tasks_export_links": case "domain_template_defaults":
                activity.io.execute(() -> execute(id, name, args)); return;
            default: TransferRuntime.commands.execute(() -> execute(id, name, args));
        }
    }

    private void execute(int id, String name, JSONObject args) {
        try {
            Object result;
            switch (name) {
                case "open": case "export": activity.documents.fileAction(id, name, args); return;
                case "share_file": activity.documents.fileAction(id, "share", args); return;
                case "dir_get": result = DownloadDirectories.getConfig(activity); break;
                case "dir_reset": result = DownloadDirectories.reset(activity); break;
                case "dir_open": result = DownloadDirectories.openCurrent(activity); break;
                case "dir_set_auto_save": result = DownloadDirectories.setAutoSave(activity, args); break;
                case "task_templates_list": result = DownloadDirectories.templatesList(activity); break;
                case "task_template_save": result = DownloadDirectories.templateSave(activity, args); break;
                case "task_template_delete": DownloadDirectories.templateDelete(activity, args.optString("id")); result = null; break;
                case "preview_prepare": result = LocalPage.registerPreview(activity, resolvedTaskFile(args)); break;
                case "image_file_info": result = ImageFileActions.info(activity, resolvedTaskFile(args)); break;
                case "image_copy": ImageFileActions.copy(activity, id, resolvedTaskFile(args)); return;
                case "media_thumb": result = LocalPage.registerThumbnail(activity, resolvedTaskFile(args), args.optInt("maxSize", 360)); break;
                case "media_subtitles": result = LocalMediaIndex.taskSubtitles(activity, args); break;
                case "subtitle_read": result = LocalPage.readSubtitle(args.optString("token")); break;
                case "cache_clear": result = NativeEngine.args("cleared_bytes", LocalPage.clearThumbnailCache(activity)); break;
                case "download_residue_inspect": case "download_residue_clear":
                    result = NativeEngine.run(name, args); break;
                case "extractor_status": result = extractorStatus(); break;
                case "extractor_clear": result = extractorClear(); break;
                case "storage_info": result = storageInfo(); break;
                case "app_info": result = AppUpdater.appInfo(activity, storageInfo()); break;
                case "app_check_update": result = AppUpdater.checkUpdate(activity, args); break;
                case "app_update_download":
                    result = NativeEngine.run(name, args);
                    if (result instanceof JSONObject) {
                        AppUpdater.rememberVerifiedApk(((JSONObject) result).optString("path", ""));
                    }
                    break;
                case "app_install_apk": result = AppUpdater.installApk(activity, args.optString("path")); break;
                case "open_external_url": result = AppUpdater.openExternalUrl(activity, args.optString("url")); break;
                case "task_open_source": TaskSourceBrowser.open(activity, id, args.getString("id")); return;
                case "update_prefs_get": result = AppUpdater.updatePrefsGet(activity); break;
                case "update_prefs_set": result = AppUpdater.updatePrefsSet(activity, args); break;
                case "site_sessions_list": result = AppUpdater.siteSessionsList(); break;
                case "site_session_clear": result = AppUpdater.siteSessionClear(args); break;
                case "remote_torrent": result = activity.documents.stage(remoteTorrent(args.getString("url"))); break;
                case "drive_inspect": result = shares.inspect(args); break;
                case "drive_add":
                    JSONObject options = args.optJSONObject("options");
                    if (options == null || options.optLong("scheduled_at") <= System.currentTimeMillis())
                        activity.runOnUiThread(activity::startTransfer);
                    result = shares.add(args); break;
                case "bt_inspect_torrent": result = NativeEngine.run(name, activity.documents.withTorrent(args)); break;
                case "bt_task_add":
                    if (!args.optBoolean("start_paused")) activity.runOnUiThread(activity::startTransfer);
                    JSONObject btTask = (JSONObject) NativeEngine.run(name, activity.documents.withTorrent(args));
                    DownloadDirectories.rememberTaskOptions(activity, btTask.optString("id"), args.optString("save_dir_uri", ""), args.optString("save_dir_label", ""), "");
                    DownloadDirectories.enrichTask(activity, btTask);
                    activity.documents.clearTorrent(args.optString("token")); result = btTask; break;
                case "task_add": case "task_create":
                    if (args.optLong("scheduled_at") <= System.currentTimeMillis()) activity.runOnUiThread(activity::startTransfer);
                    args.remove("media_naming");
                    result = add(activity, args); break;
                case "batch_action":
                    if ("resume_all".equals(args.optString("action"))) activity.runOnUiThread(activity::startTransfer);
                    result = batchAction(activity, args); break;
                case "task_start_scheduled_now":
                    startScheduledNow(activity, args.getString("id"));
                    activity.runOnUiThread(activity::startTransfer);
                    result = null; break;
                case "task_action": case "bt_request_seeding":
                    String action = args.optString("action");
                    boolean resumeTransfer = "resume".equals(action) || "retry".equals(action);
                    if ("redownload".equals(action)) {
                        DownloadDirectories.clearExportState(activity, args.optString("id"));
                    }
                    if (resumeTransfer || "redownload".equals(action) || args.optBoolean("requested")) activity.runOnUiThread(activity::startTransfer);
                    result = NativeEngine.run(name, args);
                    if ("pause".equals(action) || "cancel".equals(action) || "redownload".equals(action)) PlannedDownload.forget(activity, args.optString("id"));
                    if (resumeTransfer) {
                        JSONObject prior = TransferRuntime.task(args.getString("id"));
                        if (prior != null && prior.optLong("scheduled_at") > System.currentTimeMillis()) PlannedDownload.book(activity, new JSONObject(prior.toString()).put("status", "scheduled"));
                    }
                    break;
                case "task_remove": case "task_archive":
                    result = NativeEngine.run(name, args);
                    PlannedDownload.forget(activity, args.getString("id"));
                    break;
                case "settings_get": result = DocumentActions.mergeMobileSettings(activity, (JSONObject) NativeEngine.run(name, args)); break;
                case "startup_recovery_dismiss": result = NativeEngine.run(name, args); break;
                case "settings_save":
                    result = NativeEngine.run(name, DocumentActions.extractMobileSettings(activity, args));
                    if (args.has("metered_auto_pause")) {
                        TransferRuntime.setMeteredAutoPause(args.optBoolean("metered_auto_pause"));
                    }
                    break;
                case "settings_import":
                    result = NativeEngine.run(name, args);
                    if (result instanceof JSONObject && ((JSONObject) result).optBoolean("settings_applied")) {
                        JSONObject current = (JSONObject) NativeEngine.run("settings_get", new JSONObject());
                        TransferRuntime.setMeteredAutoPause(current.optBoolean("metered_auto_pause"));
                    }
                    break;
                case "task_completion_action_get":
                    result = DownloadDirectories.completionAction(activity, args.getString("id")); break;
                case "task_completion_action_set":
                    result = DownloadDirectories.updateCompletionAction(activity, args.getString("id"), args.getString("action")); break;
                case "task_set_limit": case "task_set_connections": case "task_refresh_url": case "task_wait_reason":
                case "task_rename": case "task_verify": case "task_history_output_available": case "bt_update_trackers":
                case "queue_reorder": case "queue_priority_batch":
                case "composer_duplicate_check": case "composer_history_list": case "composer_history_remember": case "composer_history_clear":
                case "tags_list": case "tag_create": case "tag_update": case "tag_delete": case "task_set_tags": case "task_tags_map":
                case "platform_compatibility_list": case "platform_compatibility_verify": case "proxy_test":
                case "settings_export": case "settings_import_preview": case "diagnose_task":
                case "task_list_export": case "task_list_import_preview": case "task_list_import":
                case "lan_drop_parse_uri":
                case "task_update_advanced": case "task_proxy_test": case "cleanup_rules_list": case "cleanup_rule_save":
                case "cleanup_rule_delete": case "saved_views_list": case "saved_view_save": case "saved_view_delete":
                case "category_rules_list": case "category_rule_save": case "category_rule_delete":
                    result = NativeEngine.run(name, args); break;
                case "lan_drop_pull": case "lan_drop_push": {
                    Object raw = NativeEngine.run(name, args);
                    if (raw instanceof JSONObject) {
                        JSONObject obj = (JSONObject) raw;
                        JSONArray rawCreds = obj.optJSONArray("_internal_site_credentials");
                        obj.remove("_internal_site_credentials");
                        if (rawCreds != null && rawCreds.length() > 0) {
                            try {
                                JSONObject summary = AppUpdater.importSyncedSiteCredentials(rawCreds);
                                obj.put("synced_sessions", summary);
                            } catch (Exception e) {
                                Log.w("MaobuLanDrop", "Site credential import skipped: " + e.getClass().getSimpleName());
                            }
                        }
                    }
                    result = raw;
                    break;
                }
                case "domain_templates_list": case "domain_template_save": case "domain_template_delete": case "domain_template_defaults":
                    result = DomainTemplateOptions.command(activity, name, args); break;
                case "domain_template_test":
                case "domain_template_from_task":
                case "platform_naming_list": case "platform_naming_preview": case "platform_naming_save": case "platform_naming_delete":
                case "tasks_export_links": case "bt_task_files": case "bt_select_files":
                    result = NativeEngine.run(name, args); break;
                case "precheck_url": result = NativeEngine.run(name, DocumentActions.sanitizeTaskRequest(args)); break;
                case "page_filter_links": result = NativeEngine.run(name, args); break;
                case "tg_mtproto_status": case "tg_mtproto_configure":
                case "tg_mtproto_qr_start": case "tg_mtproto_qr_poll":
                case "tg_mtproto_send_code": case "tg_mtproto_sign_in":
                case "tg_mtproto_password": case "tg_mtproto_logout":
                case "tg_mtproto_inspect": case "tg_mtproto_dialogs": case "tg_mtproto_scan_chat": case "tg_mtproto_download":
                    result = NativeEngine.run(name, args); break;
                default: throw new Exception("无法识别此操作");
            }
            activity.done(id, result);
        } catch (Exception error) {
            activity.fail(id, error.getMessage() == null ? "操作失败，请重试" : error.getMessage());
        }
    }

    private File resolvedTaskFile(JSONObject args) throws Exception {
        return new File((String) NativeEngine.run("task_file_path", args)).getCanonicalFile();
    }

    private JSONObject extractorStatus() throws Exception {
        File dir = new File(activity.getFilesDir(), "media-tools");
        boolean installed = false;
        String version = "";
        long wheelBytes = 0, totalBytes = 0;
        if (dir.isDirectory()) {
            File[] children = dir.listFiles();
            if (children != null) {
                for (File child : children) {
                    if (!Files.isRegularFile(child.toPath(), LinkOption.NOFOLLOW_LINKS)) continue;
                    long len = child.length();
                    totalBytes += len;
                    String childName = child.getName();
                    if (childName.startsWith("yt_dlp-") && childName.endsWith(".whl") && len > 0) {
                        installed = true;
                        wheelBytes = len;
                        version = childName.substring("yt_dlp-".length(), childName.length() - ".whl".length());
                    }
                }
            }
        }
        return NativeEngine.args("installed", installed, "version", version,
                "size_bytes", wheelBytes, "total_bytes", totalBytes);
    }

    private JSONObject extractorClear() throws Exception {
        File root = new File(activity.getFilesDir(), "media-tools").getCanonicalFile();
        String prefix = root.getPath() + File.separator;
        long cleared = 0;
        if (root.isDirectory()) {
            File[] children = root.listFiles();
            if (children != null) {
                for (File child : children) {
                    Path path = child.toPath();
                    if (!Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS)) continue;
                    File canonical = child.getCanonicalFile();
                    if (!canonical.getPath().startsWith(prefix)) continue;
                    long len = canonical.length();
                    if (Files.deleteIfExists(path)) cleared += len;
                }
            }
        }
        return NativeEngine.args("cleared_bytes", cleared, "installed", false);
    }

    private JSONObject storageInfo() throws Exception {
        File dir = DownloadProvider.directory(activity);
        long[] stats = new long[2];
        measureDirectory(dir, dir.getPath() + File.separator, 0, stats);
        return NativeEngine.args("used_bytes", stats[0], "file_count", stats[1],
                "available_bytes", Math.max(0L, dir.getUsableSpace()));
    }

    private static void measureDirectory(File dir, String rootPrefix, int depth, long[] stats) {
        if (depth > 3 || !dir.isDirectory()) return;
        File[] children = dir.listFiles();
        if (children == null) return;
        for (File child : children) {
            Path path = child.toPath();
            if (Files.isSymbolicLink(path)) continue;
            try {
                File canonical = child.getCanonicalFile();
                if (!canonical.getPath().startsWith(rootPrefix)) continue;
                if (canonical.isDirectory()) measureDirectory(canonical, rootPrefix, depth + 1, stats);
                else if (canonical.isFile()) { stats[0] += canonical.length(); stats[1]++; }
            } catch (IOException ignored) { /* Skip unreadable entries. */ }
        }
    }

    static JSONObject batchAction(android.content.Context context, JSONObject request) throws Exception {
        JSONObject result = (JSONObject) NativeEngine.run("batch_action", request);
        PlannedDownload.applyBatchResult(context, request.optString("action"), result);
        return result;
    }

    static void startScheduledNow(android.content.Context context, String id) throws Exception {
        NativeEngine.run("task_start_scheduled_now", NativeEngine.args("id", id));
        PlannedDownload.forget(context, id);
    }

    static JSONObject add(android.content.Context context, JSONObject request) throws Exception {
        DomainTemplateOptions.applyToTask(context, request);
        String dirUri = request.optString("save_dir_uri", "");
        String dirLabel = request.optString("save_dir_label", "");
        String action = request.optString("completion_action", "");
        JSONObject nativeRequest = DocumentActions.sanitizeTaskRequest(request);
        for (String key : new String[]{"use_domain_defaults", "domain_completion_shown", "completion_action_explicit", "use_global_directory"})
            nativeRequest.remove(key);
        JSONObject task = (JSONObject) NativeEngine.run("task_add", nativeRequest);
        DownloadDirectories.rememberTaskOptions(context, task.optString("id"), dirUri, dirLabel, action);
        DownloadDirectories.enrichTask(context, task);
        try { PlannedDownload.book(context, task); }
        catch (Exception e) {
            NativeEngine.run("task_remove", NativeEngine.args("id", task.getString("id"), "deleteFiles", false));
            throw new java.io.IOException("系统无法登记计划下载，请稍后重试");
        }
        return task;
    }

    private void queuePageTask(int id, JSONObject task) {
        if (task.optLong("scheduled_at") <= System.currentTimeMillis()) activity.runOnUiThread(activity::startTransfer);
        TransferRuntime.commands.execute(() -> {
            try { activity.done(id, add(activity, task)); }
            catch (Exception e) { activity.fail(id, e.getMessage() == null ? "创建媒体下载失败，请重试" : e.getMessage()); }
        });
    }

    private void extractPageLinks(int id, JSONObject args) {
        try {
            app.maobu.fetch.media.WebpageLinkPicker.open(activity, args.optString("url"),
                    selection -> activity.done(id, selection));
        } catch (IOException error) {
            activity.fail(id, error.getMessage());
        } catch (Exception unavailable) {
            activity.fail(id, "无法打开网页，请重试");
        }
    }

    private void page(int id, JSONObject args) {
        String page = args.optString("url");
        if (TelegramPosts.isSite(page)) {
            if (TelegramPosts.open(activity, page)) activity.done(id, null);
            else activity.fail(id, "无法打开 Telegram 原消息，请复制具体消息的 HTTPS 链接");
            return;
        }
        if (!android.webkit.URLUtil.isHttpUrl(page) && !android.webkit.URLUtil.isHttpsUrl(page)) {
            activity.fail(id, "请输入有效的网页链接"); return;
        }
        MediaResolver.Listener listener = new MediaResolver.Listener() {
            @Override public void onEnhanced(String url) { enhanced(id, url, this); }
            @Override public void onTracks(String video, String audio, String name, String sourcePage, String ua) {
                onTracks(video, audio, name, sourcePage, ua, true);
            }
            @Override public void onTracks(String video, String audio, String name, String sourcePage, String ua, boolean useAccount) {
                try {
                    JSONObject task = new JSONObject(args.toString()).put("kind", "tracks").put("url", page);
                    JSONObject pair = new JSONObject();
                    pair.put("video", NativeEngine.args("url", video, "headers", mediaHeaders(video, MediaResolver.refererFor(sourcePage, video), ua, useAccount)));
                    pair.put("audio", NativeEngine.args("url", audio, "headers", mediaHeaders(audio, MediaResolver.refererFor(sourcePage, audio), ua, useAccount)));
                    task.put("tracks", pair);
                    if (task.optString("filename").isEmpty()) task.put("filename", name);
                    queuePageTask(id, MediaNaming.attach(task, args, page, MediaNaming.stem(name), null));
                } catch (Exception e) { activity.fail(id, "无法创建音视频合并任务，请重新选取格式"); }
            }
            @Override public void onCancel() { activity.done(id, null); }
            @Override public void onMedia(String url, String filename, String referer, String userAgent, String kind) {
                onMedia(url, filename, referer, userAgent, kind, true);
            }
            @Override public void onMedia(String url, String filename, String referer, String userAgent, String kind, boolean useAccount) {
                try {
                    JSONObject task = mediaTask(args, url, filename, kind, mediaHeaders(url, referer, userAgent, useAccount));
                    if ("http".equals(kind) && DriveCookies.isLanzouShare(page)) task.put("source", "lanzou");
                    queuePageTask(id, MediaNaming.attach(task, args, page, MediaNaming.stem(filename), null));
                } catch (Exception e) { activity.fail(id, "创建媒体下载失败，请重试"); }
            }
            @Override public void onImages(java.util.List<MediaChoice> images, String sourcePage, String userAgent) {
                java.util.List<JSONObject> batch = new java.util.ArrayList<>();
                try {
                    for (MediaChoice image : images) {
                        JSONObject task = mediaTask(args, image.url, image.name, image.referer(sourcePage), userAgent, image.kind);
                        if (images.size() > 1) task.put("filename", image.name);
                        batch.add(MediaNaming.attach(task, images.size() > 1 ? null : args, page, MediaNaming.stem(image.name), null));
                    }
                } catch (Exception e) { activity.fail(id, "读取图集失败，请重新选择图片"); return; }
                activity.startTransfer();
                TransferRuntime.commands.execute(() -> {
                    int added = 0;
                    try {
                        for (JSONObject task : batch) { add(activity, task); added++; }
                        activity.done(id, NativeEngine.args("count", added));
                    } catch (Exception error) {
                        activity.fail(id, "已添加 " + added + " / " + batch.size() + " 张。请重新选择剩余图片重试。");
                    }
                });
            }
        };
        if (args.optBoolean("enhanced")) enhanced(id, page, listener);
        else activity.io.execute(() -> {
            java.net.Proxy proxy = null;
            try {
                JSONObject settings = (JSONObject) NativeEngine.run("settings_get", new JSONObject());
                proxy = PlatformDownloads.configuredJavaProxy(settings.optString("proxy_mode", "system"), settings.optString("proxy_url", ""));
            } catch (Exception ignored) { /* 回退系统默认路由 */ }
            final java.net.Proxy resolvedProxy = proxy;
            activity.runOnUiThread(() -> {
                if (!activity.isDestroyed() && !activity.isFinishing()) MediaResolver.open(activity, page, resolvedProxy, listener);
            });
        });
    }

    private void enhanced(int id, String page, MediaResolver.Listener listener) {
        activity.io.execute(() -> {
            try {
                JSONObject settings = (JSONObject) NativeEngine.run("settings_get", new JSONObject());
                activity.runOnUiThread(() -> {
                    if (!activity.isDestroyed() && !activity.isFinishing()) EnhancedResolver.open(activity, page,
                            settings.optString("proxy_mode", "system"), settings.optString("proxy_url", ""), listener);
                });
            } catch (Exception e) { activity.fail(id, "读取网络设置失败，请重试"); }
        });
    }

    void close() { media.close(); }

    static JSONObject mediaTask(JSONObject args, String url, String name, String referer, String ua, String kind) throws Exception {
        return mediaTask(args, url, name, kind, mediaHeaders(url, referer, ua));
    }

    static JSONObject mediaTask(JSONObject args, String url, String name, String kind, JSONObject headers) throws Exception {
        JSONObject task = new JSONObject(args.toString()).put("url", url).put("headers", headers).put("kind", kind);
        if (task.optString("filename").isEmpty()) task.put("filename", name);
        return task;
    }

    static JSONObject mediaHeaders(String url, String referer, String ua) throws Exception {
        return mediaHeaders(url, referer, ua, true);
    }

    static JSONObject mediaHeaders(String url, String referer, String ua, boolean includeAccount) throws Exception {
        JSONObject headers = NativeEngine.args("User-Agent", ua, "Referer", referer);
        if (includeAccount) {
            String cookie = CookieManager.getInstance().getCookie(url);
            if (cookie != null && !cookie.isEmpty()) headers.put("Cookie", cookie);
        }
        return headers;
    }

    private static JSONObject remoteTorrent(String address) throws Exception {
        URL url = new URL(address);
        if (!url.getProtocol().equals("https") && !url.getProtocol().equals("http")) throw new Exception("种子链接无效");
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setConnectTimeout(15000);
        conn.setReadTimeout(20000);
        try {
            int status = conn.getResponseCode();
            if (status != 200) throw new Exception("种子服务器返回 HTTP " + status);
            try (InputStream in = conn.getInputStream()) { return DocumentActions.readTorrent(in, "网络种子.torrent"); }
        } finally { conn.disconnect(); }
    }
}
