package app.maobu.fetch;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Manages SAF persistent download directory, MediaStore auto-save, saved locations, and task templates. */
final class DownloadDirectories {
    static final int PICK_GLOBAL = 26, PICK_TASK = 27;
    private static final String PREFS = "maobu_download_dirs";
    private static final String TASK_PREFS = "maobu_task_dirs";
    private static final String DEFAULT_FOLDER = "MaobuFetch";
    private static final String DEFAULT_LABEL = "Download/" + DEFAULT_FOLDER;
    private static final ExecutorService AUTO_SAVE_POOL = Executors.newSingleThreadExecutor();
    private static final String MANUAL_SAVE_SUCCEEDED = "manual_saved";
    private static final Map<String, Object> IN_FLIGHT = new HashMap<>();
    private final MainActivity activity;
    private int pendingRequest;
    private int pendingReply = -1;

    DownloadDirectories(MainActivity activity) { this.activity = activity; }

    static JSONObject getConfig(Context context) throws Exception {
        return readConfig(context, true);
    }

    private static JSONObject readConfig(Context context, boolean fallbackForUnavailableTree) throws Exception {
        SharedPreferences p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String defaultMode = Build.VERSION.SDK_INT >= 29 ? "default_downloads" : "app_internal";
        String mode = p.getString("mode", defaultMode);
        String treeUri = p.getString("tree_uri", "");
        String label = p.getString("label", Build.VERSION.SDK_INT >= 29 ? DEFAULT_LABEL : "应用下载目录");
        if (fallbackForUnavailableTree && "saf_tree".equals(mode) && (treeUri.isEmpty() || !hasPersistedGrant(context, treeUri))) {
            mode = defaultMode;
            treeUri = "";
            label = Build.VERSION.SDK_INT >= 29 ? DEFAULT_LABEL : "应用下载目录";
        }
        boolean autoSave = p.getBoolean("auto_save", Build.VERSION.SDK_INT >= 29);
        boolean autoSub = p.getBoolean("auto_category_subfolder", false);
        return NativeEngine.args("mode", mode, "label", label, "treeUri", treeUri,
                "autoSaveOnComplete", autoSave, "autoCategorySubfolder", autoSub);
    }

    static JSONObject setAutoSave(Context context, JSONObject args) throws Exception {
        SharedPreferences p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        SharedPreferences.Editor ed = p.edit();
        if (args.has("autoSaveOnComplete")) ed.putBoolean("auto_save", args.optBoolean("autoSaveOnComplete", true));
        if (args.has("autoCategorySubfolder")) ed.putBoolean("auto_category_subfolder", args.optBoolean("autoCategorySubfolder", false));
        ed.apply();
        return getConfig(context);
    }

    static JSONObject reset(Context context) throws Exception {
        SharedPreferences p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String prev = p.getString("tree_uri", "");
        if (!prev.isEmpty()) releaseGrantQuietly(context, Uri.parse(prev));
        String mode = Build.VERSION.SDK_INT >= 29 ? "default_downloads" : "app_internal";
        String label = Build.VERSION.SDK_INT >= 29 ? DEFAULT_LABEL : "应用下载目录";
        p.edit().putString("mode", mode).putString("tree_uri", "").putString("label", label).apply();
        return getConfig(context);
    }

    void pickGlobal(int replyId) { startTreePicker(replyId, PICK_GLOBAL); }
    void pickForTask(int replyId) { startTreePicker(replyId, PICK_TASK); }

    private void startTreePicker(int replyId, int req) {
        if (pendingRequest != 0) { activity.fail(replyId, "请先完成当前目录选择"); return; }
        pendingRequest = req;
        pendingReply = replyId;
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                        | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
        try { activity.startActivityForResult(intent, req); }
        catch (RuntimeException e) {
            pendingRequest = 0; pendingReply = -1;
            activity.fail(replyId, "此设备未安装系统目录选择器");
        }
    }

    void onResult(int request, int result, Intent data) {
        if (request != pendingRequest || pendingRequest == 0) return;
        int replyId = pendingReply;
        pendingRequest = 0;
        pendingReply = -1;
        if (result != Activity.RESULT_OK || data == null || data.getData() == null) {
            try {
                if (request == PICK_GLOBAL) {
                    JSONObject cfg = getConfig(activity);
                    cfg.put("cancelled", true);
                    activity.done(replyId, cfg);
                } else {
                    activity.done(replyId, null);
                }
            } catch (Exception e) { activity.done(replyId, null); }
            return;
        }
        Uri treeUri = data.getData();
        if (!"content".equals(treeUri.getScheme()) || (activity.getPackageName() + ".files").equals(treeUri.getAuthority())) {
            activity.fail(replyId, "请选择系统存储中的可写文件夹");
            return;
        }
        int flags = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
        try { activity.getContentResolver().takePersistableUriPermission(treeUri, flags); }
        catch (SecurityException e) { activity.fail(replyId, "无法获取该目录的持久写入权限，请重新选择"); return; }
        String label = formatTreeLabel(treeUri);
        try {
            if (request == PICK_GLOBAL) {
                SharedPreferences p = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
                String prev = p.getString("tree_uri", "");
                if (!prev.isEmpty() && !prev.equals(treeUri.toString())) releaseGrantQuietly(activity, Uri.parse(prev));
                p.edit().putString("mode", "saf_tree").putString("tree_uri", treeUri.toString())
                        .putString("label", label).putBoolean("auto_save", true).apply();
                activity.done(replyId, getConfig(activity));
            } else {
                activity.done(replyId, NativeEngine.args("treeUri", treeUri.toString(), "label", label));
            }
        } catch (Exception e) { activity.fail(replyId, "保存目录设置失败"); }
    }

    static boolean openCurrent(MainActivity activity) throws Exception {
        JSONObject cfg = getConfig(activity);
        String tree = cfg.optString("treeUri");
        Intent intent;
        if ("saf_tree".equals(cfg.optString("mode")) && !tree.isEmpty()) {
            Uri treeUri = Uri.parse(tree);
            Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, DocumentsContract.getTreeDocumentId(treeUri));
            intent = new Intent(Intent.ACTION_VIEW).setDataAndType(docUri, DocumentsContract.Document.MIME_TYPE_DIR)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        } else {
            intent = new Intent(android.app.DownloadManager.ACTION_VIEW_DOWNLOADS)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        }
        try {
            activity.runOnUiThread(() -> {
                try { activity.startActivity(intent); }
                catch (RuntimeException fallback) {
                    try { activity.startActivity(new Intent(android.app.DownloadManager.ACTION_VIEW_DOWNLOADS)); }
                    catch (RuntimeException ignored) {}
                }
            });
            return true;
        } catch (RuntimeException e) {
            throw new IOException("无法打开系统文件管理器");
        }
    }

    static void rememberTaskOptions(Context context, String taskId, String dirUri, String dirLabel, String completionAction) {
        if (taskId == null || taskId.isEmpty()) return;
        SharedPreferences.Editor ed = context.getSharedPreferences(TASK_PREFS, Context.MODE_PRIVATE).edit();
        if (dirUri != null && !dirUri.trim().isEmpty()) ed.putString("dir_uri:" + taskId, dirUri.trim());
        if (dirLabel != null && !dirLabel.trim().isEmpty()) ed.putString("dir_label:" + taskId, dirLabel.trim());
        if (completionAction != null && !completionAction.trim().isEmpty()) ed.putString("action:" + taskId, completionAction.trim());
        ed.apply();
    }

    static void clearExportState(Context context, String taskId) {
        if (taskId == null || taskId.isEmpty()) return;
        synchronized (IN_FLIGHT) {
            IN_FLIGHT.remove(taskId);
            context.getSharedPreferences(TASK_PREFS, Context.MODE_PRIVATE).edit()
                    .remove("saved_loc:" + taskId)
                    .remove("export_outcome:" + taskId)
                    .apply();
        }
    }

    static void forgetTask(Context context, String taskId) {
        if (taskId == null || taskId.isEmpty()) return;
        String releasedUri = null;
        synchronized (IN_FLIGHT) {
            IN_FLIGHT.remove(taskId);
            SharedPreferences tp = context.getSharedPreferences(TASK_PREFS, Context.MODE_PRIVATE);
            String removedUri = tp.getString("dir_uri:" + taskId, "");
            tp.edit()
                    .remove("dir_uri:" + taskId).remove("dir_label:" + taskId)
                    .remove("saved_loc:" + taskId).remove("action:" + taskId)
                    .remove("export_outcome:" + taskId).apply();
            if (!removedUri.isEmpty() && !isUriStillReferenced(context, tp, removedUri, taskId)) {
                releasedUri = removedUri;
            }
        }
        if (releasedUri != null) {
            try { releaseGrantQuietly(context, Uri.parse(releasedUri)); } catch (Exception ignored) {}
        }
    }

    private static boolean isUriStillReferenced(Context context, SharedPreferences tp, String uri, String ignoredTaskId) {
        String globalUri = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("tree_uri", "");
        if (uri.equals(globalUri)) return true;
        String ignoredKey = "dir_uri:" + ignoredTaskId;
        for (java.util.Map.Entry<String, ?> entry : tp.getAll().entrySet()) {
            String k = entry.getKey();
            if (k != null && k.startsWith("dir_uri:") && !k.equals(ignoredKey) && uri.equals(entry.getValue())) {
                return true;
            }
        }
        try {
            org.json.JSONArray templates = templatesList(context);
            for (int i = 0; i < templates.length(); i++) {
                org.json.JSONObject tpl = templates.optJSONObject(i);
                if (tpl != null && uri.equals(tpl.optString("save_dir_uri", ""))) return true;
            }
        } catch (Exception ignored) {}
        return false;
    }

    static void enrichTask(Context context, JSONObject task) {
        if (task == null) return;
        String id = task.optString("id");
        if (id.isEmpty()) return;
        SharedPreferences tp = context.getSharedPreferences(TASK_PREFS, Context.MODE_PRIVATE);
        String saved = tp.getString("saved_loc:" + id, "");
        String dirLabel = tp.getString("dir_label:" + id, "");
        String exportError = outcomeForCompletion(tp, id, task.optLong("completed_at", 0L));
        try {
            if (!saved.isEmpty()) task.put("saved_location", saved);
            if (!dirLabel.isEmpty()) task.put("save_dir_label", dirLabel);
            if (!exportError.isEmpty() && AutoExportError.isKnown(exportError)) task.put("auto_export_error", exportError);
            else task.remove("auto_export_error");
        } catch (Exception ignored) {}
    }

    static String completionAction(Context context, String taskId) {
        String action = context.getSharedPreferences(TASK_PREFS, Context.MODE_PRIVATE)
                .getString("action:" + taskId, "none");
        return MobileCompletionPreference.normalize(action);
    }

    static String updateCompletionAction(Context context, String taskId, String action) throws Exception {
        if (!MobileCompletionPreference.supported(action)) throw new IOException("不支持此完成动作");
        // The native read orders an accepted edit before completion on the shared commands executor.
        NativeEngine.run("task_completion_action_check", NativeEngine.args("id", taskId));
        if (!context.getSharedPreferences(TASK_PREFS, Context.MODE_PRIVATE).edit()
                .putString("action:" + taskId, action).commit()) throw new IOException("无法保存完成动作，请重试");
        return action;
    }

    static void onTaskCompleted(Context context, JSONObject task, String completionAction, Runnable onUpdated) {
        if (task == null || !"completed".equals(task.optString("status"))) return;
        String taskId = task.optString("id");
        if (taskId.isEmpty()) return;
        SharedPreferences tp = context.getSharedPreferences(TASK_PREFS, Context.MODE_PRIVATE);
        Object attempt = new Object();
        synchronized (IN_FLIGHT) {
            if (!tp.getString("saved_loc:" + taskId, "").isEmpty() || IN_FLIGHT.containsKey(taskId)) return;
            IN_FLIGHT.put(taskId, attempt);
        }
        AUTO_SAVE_POOL.execute(() -> finishAutoExport(context.getApplicationContext(), task, completionAction, taskId, attempt, onUpdated));
    }

    static boolean manualExportSucceeded(Context context, String taskId, long completedAt) {
        synchronized (IN_FLIGHT) {
            SharedPreferences tp = context.getSharedPreferences(TASK_PREFS, Context.MODE_PRIVATE);
            String previous = outcomeForCompletion(tp, taskId, completedAt);
            tp.edit().putString("export_outcome:" + taskId, completedAt + ":" + MANUAL_SAVE_SUCCEEDED).apply();
            return AutoExportError.isKnown(previous);
        }
    }

    private static String outcomeForCompletion(SharedPreferences prefs, String id, long completedAt) {
        String prefix = completedAt + ":";
        String saved = prefs.getString("export_outcome:" + id, "");
        return saved.startsWith(prefix) ? saved.substring(prefix.length()) : "";
    }

    private static void finishAutoExport(Context context, JSONObject task, String action, String id,
                                         Object attempt, Runnable onUpdated) {
        String savedLocation = null;
        AutoExportError failure = null;
        try { savedLocation = performAutoSave(context, id, task, action); }
        catch (AutoExportException e) { failure = e.failure; }
        catch (SecurityException e) { failure = AutoExportError.DESTINATION_UNAVAILABLE; }
        catch (Exception e) { failure = AutoExportError.WRITE_FAILED; }

        boolean updated = false;
        synchronized (IN_FLIGHT) {
            if (!IN_FLIGHT.remove(id, attempt)) return;
            SharedPreferences tp = context.getSharedPreferences(TASK_PREFS, Context.MODE_PRIVATE);
            String key = "export_outcome:" + id;
            if (savedLocation != null && !savedLocation.isEmpty()) {
                tp.edit().putString("saved_loc:" + id, savedLocation).remove(key).apply();
                updated = true;
            } else if (failure != null) {
                long completedAt = task.optLong("completed_at", 0L);
                if (!MANUAL_SAVE_SUCCEEDED.equals(outcomeForCompletion(tp, id, completedAt))) {
                    tp.edit().putString(key, completedAt + ":" + failure.code).apply();
                    updated = true;
                }
            }
        }
        if (updated && onUpdated != null) onUpdated.run();
    }

    private static String performAutoSave(Context context, String taskId, JSONObject task, String action) throws Exception {
        SharedPreferences tp = context.getSharedPreferences(TASK_PREFS, Context.MODE_PRIVATE);
        String taskTreeUri = tp.getString("dir_uri:" + taskId, "");
        String taskTreeLabel = tp.getString("dir_label:" + taskId, "");
        JSONObject cfg = readConfig(context, false);
        boolean autoSave = cfg.optBoolean("autoSaveOnComplete", false) || "export".equals(action);
        if (taskTreeUri.isEmpty() && !autoSave) return null;

        File source = completedSource(context, taskId);
        String fileName = sanitizeName(source.getName());
        String collision = task.optString("collision_policy", "rename");
        String subfolder = cfg.optBoolean("autoCategorySubfolder", false) ? resolveSubfolder(taskId, fileName) : "";
        if (!taskTreeUri.isEmpty()) {
            return exportToTree(context, taskTreeUri, taskTreeLabel, subfolder, source, fileName, collision);
        }
        if ("saf_tree".equals(cfg.optString("mode"))) {
            return exportToTree(context, cfg.optString("treeUri"), cfg.optString("label"), subfolder, source, fileName, collision);
        }
        if ("default_downloads".equals(cfg.optString("mode")) && Build.VERSION.SDK_INT >= 29) {
            return DocumentExports.copyToMediaStoreDownloads(context, DEFAULT_FOLDER, subfolder, source, fileName, collision);
        }
        if ("export".equals(action)) throw new AutoExportException(AutoExportError.DESTINATION_UNAVAILABLE);
        return "应用下载目录/" + fileName;
    }

    private static File completedSource(Context context, String taskId) throws AutoExportException {
        try {
            File source = new File((String) NativeEngine.run("task_file_path", NativeEngine.args("id", taskId))).getCanonicalFile();
            if (source.isFile()) {
                DownloadProvider.uriFor(context, source);
                return source;
            }
        } catch (Exception e) { /* Format source failures without exposing paths. */ }
        throw new AutoExportException(AutoExportError.SOURCE_UNAVAILABLE);
    }

    private static String exportToTree(Context context, String rawUri, String label, String subfolder,
                                       File source, String fileName, String collision) throws Exception {
        Uri tree = Uri.parse(rawUri);
        if (!"content".equals(tree.getScheme()) || !DocumentsContract.isTreeUri(tree) || !hasPersistedGrant(context, rawUri)) {
            throw new AutoExportException(AutoExportError.DESTINATION_UNAVAILABLE);
        }
        return DocumentExports.copyToSafTree(context, tree, label, subfolder, source, fileName, collision);
    }

    private enum AutoExportError {
        DESTINATION_UNAVAILABLE("destination_unavailable"), WRITE_FAILED("write_failed"), SOURCE_UNAVAILABLE("source_unavailable");
        final String code;
        AutoExportError(String code) { this.code = code; }
        static boolean isKnown(String code) {
            for (AutoExportError failure : values()) if (failure.code.equals(code)) return true;
            return false;
        }
    }

    private static final class AutoExportException extends IOException {
        final AutoExportError failure;
        AutoExportException(AutoExportError failure) { this.failure = failure; }
    }


    private static String resolveSubfolder(String taskId, String fileName) {
        String ext = LocalPage.extOf(fileName);
        try {
            Object match = NativeEngine.run("category_rule_match", NativeEngine.args("task_id", taskId, "file_name", fileName));
            if (match instanceof String) {
                String directory = sanitizeSubdir((String) match);
                if (!directory.isEmpty()) return directory;
            }
        } catch (Exception ignored) {}
        switch (ext) {
            case "mp4": case "mkv": case "webm": case "mov": case "flv": case "ts": case "m4v": return "视频";
            case "jpg": case "jpeg": case "png": case "webp": case "gif": case "bmp": case "avif": return "图片";
            case "mp3": case "m4a": case "flac": case "wav": case "aac": case "ogg": case "opus": return "音频";
            case "zip": case "rar": case "7z": case "tar": case "gz": return "压缩包";
            case "pdf": case "doc": case "docx": case "xls": case "xlsx": case "ppt": case "pptx": case "txt": return "文档";
            default: return "";
        }
    }

    static boolean hasPersistedGrant(Context context, String uriStr) {
        for (android.content.UriPermission perm : context.getContentResolver().getPersistedUriPermissions()) {
            if (perm.getUri().toString().equals(uriStr) && perm.isWritePermission()) return true;
        }
        return false;
    }

    private static void releaseGrantQuietly(Context context, Uri uri) {
        String raw = uri.toString();
        if (DomainTemplateOptions.usesDirectory(context, raw)
                || context.getSharedPreferences(TASK_PREFS, Context.MODE_PRIVATE).getAll().entrySet().stream()
                        .anyMatch(entry -> entry.getKey().startsWith("dir_uri:") && raw.equals(entry.getValue()))) return;
        try {
            context.getContentResolver().releasePersistableUriPermission(uri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        } catch (SecurityException ignored) {}
    }

    static String formatTreeLabel(Uri treeUri) {
        try {
            String docId = DocumentsContract.getTreeDocumentId(treeUri);
            if (docId != null && !docId.isEmpty()) {
                int colon = docId.indexOf(':');
                String rel = colon >= 0 ? docId.substring(colon + 1) : docId;
                return rel.isEmpty() ? "内部存储根目录" : rel;
            }
        } catch (RuntimeException ignored) {}
        return "已选文件夹";
    }

    private static String formatLocation(String label, String sub, String name) {
        String base = (label == null || label.isEmpty()) ? DEFAULT_LABEL : label.replaceAll("/+$", "");
        return sub.isEmpty() ? (base + "/" + name) : (base + "/" + sub + "/" + name);
    }

    static String sanitizeName(String name) {
        String clean = name == null ? "download.bin" : name.replaceAll("[/\\\\:*?\"<>|\\p{Cntrl}]", "_").trim();
        if (clean.isEmpty() || ".".equals(clean) || "..".equals(clean)) return "download.bin";
        return truncateUtf8FileName(clean, 180);
    }

    private static String truncateUtf8FileName(String name, int maxBytes) {
        if (name.getBytes(java.nio.charset.StandardCharsets.UTF_8).length <= maxBytes) return name;
        int dot = name.lastIndexOf('.');
        String stem = name, ext = "";
        if (dot > 0 && dot + 1 < name.length() && name.length() - dot - 1 <= 10) {
            String candidateExt = name.substring(dot + 1);
            if (candidateExt.matches("[A-Za-z0-9]+")) {
                stem = name.substring(0, dot);
                ext = "." + candidateExt;
            }
        }
        int budget = Math.max(16, maxBytes - ext.getBytes(java.nio.charset.StandardCharsets.UTF_8).length);
        StringBuilder out = new StringBuilder();
        int used = 0;
        for (int i = 0; i < stem.length(); ) {
            int cp = stem.codePointAt(i);
            int charCount = Character.charCount(cp);
            int bytes = new String(Character.toChars(cp)).getBytes(java.nio.charset.StandardCharsets.UTF_8).length;
            if (used + bytes > budget) break;
            out.appendCodePoint(cp);
            used += bytes;
            i += charCount;
        }
        String trimmed = out.toString().replaceAll("[ .]+$", "");
        return (trimmed.isEmpty() ? "download" : trimmed) + ext;
    }

    private static String sanitizeSubdir(String raw) {
        String clean = raw == null ? "" : raw.replaceAll("[/\\\\:*?\"<>|\\p{Cntrl}]", "").trim();
        return (".".equals(clean) || "..".equals(clean)) ? "" : clean;
    }

    static JSONArray templatesList(Context context) throws Exception {
        SharedPreferences p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String raw = p.getString("task_templates_json", null);
        if (raw != null && !raw.isEmpty()) return new JSONArray(raw);
        JSONArray defaults = new JSONArray()
                .put(NativeEngine.args("id", "builtin-fast-16", "name", "高速 16 路", "connections", 16,
                        "speed_limit_kbps", 0, "collision_policy", "rename", "is_builtin", true))
                .put(NativeEngine.args("id", "builtin-saver-2", "name", "省流 2 路", "connections", 2,
                        "speed_limit_kbps", 1024, "collision_policy", "rename", "is_builtin", true))
                .put(NativeEngine.args("id", "builtin-default", "name", "默认下载", "connections", 4,
                        "speed_limit_kbps", 0, "collision_policy", "rename", "is_builtin", true));
        p.edit().putString("task_templates_json", defaults.toString()).apply();
        return defaults;
    }

    static JSONObject templateSave(Context context, JSONObject args) throws Exception {
        String name = args.optString("name", "").trim();
        if (name.isEmpty() || name.length() > 48) throw new IOException("模板名称不能为空且不超过 48 字");
        int conn = args.optInt("connections", 4);
        if (conn != 1 && conn != 2 && conn != 4 && conn != 8 && conn != 16 && conn != 32) {
            throw new IOException("连接数仅支持 1/2/4/8/16/32");
        }
        String collision = args.optString("collision_policy", "rename");
        if (!"rename".equals(collision) && !"overwrite".equals(collision) && !"skip".equals(collision)) collision = "rename";
        long speedKbps = Math.max(0L, args.optLong("speed_limit_kbps", 0L));
        String scheduledAt = args.optString("scheduled_at", "");
        if (!scheduledAt.isEmpty() && !scheduledAt.matches("(?:[01][0-9]|2[0-3]):[0-5][0-9]")) {
            throw new IOException("请使用 24 小时制选择计划开始时间");
        }
        String id = args.optString("id", "").trim();
        if (id.isEmpty()) id = "tpl-" + UUID.randomUUID().toString();
        JSONArray all = templatesList(context);
        JSONArray next = new JSONArray();
        boolean replaced = false, builtin = false;
        for (int i = 0; i < all.length(); i++) {
            JSONObject item = all.getJSONObject(i);
            if (id.equals(item.optString("id"))) { builtin = item.optBoolean("is_builtin", false); replaced = true; continue; }
            next.put(item);
        }
        JSONObject saved = NativeEngine.args("id", id, "name", name, "connections", conn,
                "speed_limit_kbps", speedKbps, "collision_policy", collision,
                "save_dir_uri", args.optString("save_dir_uri", ""),
                "save_dir_label", args.optString("save_dir_label", ""),
                "is_builtin", builtin);
        if (args.optJSONObject("headers") != null) saved.put("headers", args.optJSONObject("headers"));
        if (!scheduledAt.isEmpty()) saved.put("scheduled_at", scheduledAt);
        next.put(saved);
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("task_templates_json", next.toString()).apply();
        return saved;
    }

    static void templateDelete(Context context, String id) throws Exception {
        if (id == null || id.trim().isEmpty()) throw new IOException("缺少模板 ID");
        JSONArray all = templatesList(context), next = new JSONArray();
        boolean found = false;
        for (int i = 0; i < all.length(); i++) {
            JSONObject item = all.getJSONObject(i);
            if (id.equals(item.optString("id"))) {
                if (item.optBoolean("is_builtin", false)) throw new IOException("内置模板不支持删除");
                found = true;
                continue;
            }
            next.put(item);
        }
        if (!found) throw new IOException("模板不存在");
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("task_templates_json", next.toString()).apply();
    }
}
