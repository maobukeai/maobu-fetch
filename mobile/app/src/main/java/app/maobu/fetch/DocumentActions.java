package app.maobu.fetch;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Base64;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

final class DocumentActions {
    static final int PICK = 21, SAVE = 22, PICK_JSON = 24, SAVE_JSON = 25, SAVE_PNG = 28, PICK_VIDEOS = 32;
    static final int SAVE_DIAGNOSTICS = 33, PICK_IMAGES = 34, PICK_SUBTITLE = 35;
    private static final int TORRENT_LIMIT = 16 * 1024 * 1024;
    private static final int JSON_LIMIT = 5 * 1024 * 1024;
    private final MainActivity activity;
    final LocalVideos localVideos;
    final LocalImages localImages;
    private int pendingId = -1;
    private int pendingRequest;
    private String taskId = "", relative;
    private String pendingJsonContent;
    private byte[] pendingPng;
    private byte[] pendingDiagnostics;
    private String stagedId;
    private JSONObject stagedTorrent;

    DocumentActions(MainActivity activity) {
        this.activity = activity;
        localVideos = new LocalVideos(activity.getContentResolver(), activity.getPackageName());
        localImages = new LocalImages(activity.getContentResolver(), activity.getPackageName());
    }

    void pickVideos(int id) {
        pickLocalMedia(id, PICK_VIDEOS, LocalVideos.picker());
    }

    void pickImages(int id) {
        pickLocalMedia(id, PICK_IMAGES, LocalImages.picker());
    }

    void pickSubtitle(int id) {
        pickLocalMedia(id, PICK_SUBTITLE, LocalSubtitleDocuments.picker());
    }

    private void pickLocalMedia(int id, int request, Intent picker) {
        if (!begin(id, request)) return;
        activity.markExternalIntentPending();
        try { activity.startActivityForResult(picker, request); }
        catch (RuntimeException e) { activity.clearExternalIntentPending(); clear(); activity.fail(id, "手机上没有可用的文件选择器"); }
    }

    void close() {
        localVideos.close();
        localImages.close();
    }

    void restore(Bundle state) {
        if (state != null) {
            int request = state.getInt("documentRequest");
            taskId = state.getString("documentTask", "");
            relative = state.getString("documentRelative");
            if (request == PICK || request == SAVE_PNG || (request == SAVE && !taskId.isEmpty())) pendingRequest = request;
            if (request == SAVE_DIAGNOSTICS) {
                pendingDiagnostics = state.getByteArray("documentDiagnostics");
                pendingRequest = request;
            }
        }
        DocumentExports.recover(activity);
    }

    void save(Bundle state) {
        if (pendingRequest == 0) return;
        state.putInt("documentRequest", pendingRequest);
        if (pendingRequest == SAVE) {
            state.putString("documentTask", taskId);
            state.putString("documentRelative", relative);
        }
        if (pendingRequest == SAVE_DIAGNOSTICS) state.putByteArray("documentDiagnostics", pendingDiagnostics);
    }

    void pick(int id) {
        if (!begin(id, PICK)) return;
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
        activity.markExternalIntentPending();
        try { activity.startActivityForResult(intent, PICK); }
        catch (RuntimeException e) { activity.clearExternalIntentPending(); clear(); activity.fail(id, "手机上没有可用的文件选择器"); }
    }

    void pickJson(int id) {
        if (!begin(id, PICK_JSON)) return;
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType("*/*").putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/json", "text/plain"});
        activity.markExternalIntentPending();
        try { activity.startActivityForResult(intent, PICK_JSON); }
        catch (RuntimeException e) { activity.clearExternalIntentPending(); clear(); activity.fail(id, "手机上没有可用的文件选择器"); }
    }

    void exportJson(int id, String filename, String content) {
        if (content == null || content.getBytes(StandardCharsets.UTF_8).length > JSON_LIMIT) {
            activity.fail(id, "备份内容为空或超过 5 MB 限制");
            return;
        }
        if (!begin(id, SAVE_JSON)) return;
        pendingJsonContent = content;
        String safe = (filename == null || filename.trim().isEmpty()) ? "maobu-fetch-backup.json"
                : filename.replaceAll("[/\\\\:*?\"<>|\\p{Cntrl}]", "_").trim();
        if (!safe.toLowerCase(java.util.Locale.ROOT).endsWith(".json")) safe = safe + ".json";
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE).setType("application/json")
                .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
                .putExtra(Intent.EXTRA_TITLE, safe);
        try { activity.startActivityForResult(intent, SAVE_JSON); }
        catch (RuntimeException e) { clear(); activity.fail(id, "手机上没有可用的文件保存器"); }
    }

    void exportFrame(int id, byte[] png) {
        activity.runOnUiThread(() -> {
            if (!begin(id, SAVE_PNG)) return;
            pendingPng = png;
            String timestamp = new java.text.SimpleDateFormat("yyyyMMdd-HHmmss", java.util.Locale.ROOT)
                    .format(new java.util.Date());
            try {
                activity.startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE).setType("image/png")
                        .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
                        .putExtra(Intent.EXTRA_TITLE, "Maobu-" + timestamp + ".png"), SAVE_PNG);
            } catch (RuntimeException e) {
                clear(); activity.fail(id, "手机上没有可用的图片保存器");
            }
        });
    }

    void exportDiagnostics(int id, byte[] report) {
        if (!begin(id, SAVE_DIAGNOSTICS)) return;
        pendingDiagnostics = report;
        try {
            activity.startActivityForResult(DiagnosticDocuments.saveIntent(), SAVE_DIAGNOSTICS);
        } catch (RuntimeException e) {
            clear();
            activity.fail(id, "手机上没有可用的文件保存器");
        }
    }

    private boolean begin(int id, int request) {
        if (pendingRequest != 0) { activity.fail(id, "请先完成当前文件操作"); return false; }
        pendingRequest = request;
        pendingId = id;
        return true;
    }

    private void clear() {
        pendingId = -1;
        pendingRequest = 0;
        taskId = "";
        relative = null;
        pendingJsonContent = null;
        pendingPng = null;
        pendingDiagnostics = null;
    }

    void fileAction(int id, String action, JSONObject args) throws Exception {
        File file = new File((String) NativeEngine.run("task_file_path", args)).getCanonicalFile();
        Uri uri = DownloadProvider.uriFor(activity, file);
        String type = DownloadProvider.mime(file.getName());
        activity.runOnUiThread(() -> {
            try {
                if (action.equals("export")) {
                    if (!begin(id, SAVE)) return;
                    taskId = args.optString("id");
                    relative = args.isNull("relative") ? null : args.optString("relative");
                    activity.startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT)
                            .addCategory(Intent.CATEGORY_OPENABLE).setType(type)
                            .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
                            .putExtra(Intent.EXTRA_TITLE, file.getName()), SAVE);
                    return;
                }
                if (action.equals("share")) {
                    Intent share = new Intent(Intent.ACTION_SEND)
                            .setType(type)
                            .putExtra(Intent.EXTRA_STREAM, uri)
                            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    activity.startActivity(Intent.createChooser(share, "分享文件"));
                    activity.done(id, true);
                    return;
                }
                Intent open = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, type)
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                activity.startActivity(open);
                activity.done(id, null);
            } catch (RuntimeException e) {
                if (pendingId == id) clear();
                activity.fail(id, "找不到可打开此文件的应用，可以使用“另存到手机”");
            }
        });
    }

    void result(int request, int result, Intent data) {
        if (request != pendingRequest || pendingRequest == 0) return;
        int id = pendingId;
        String task = taskId, member = relative, jsonPayload = pendingJsonContent;
        byte[] png = pendingPng;
        byte[] diagnostics = pendingDiagnostics;
        clear();
        if (request == PICK_VIDEOS || request == PICK_IMAGES) {
            boolean video = request == PICK_VIDEOS;
            if (result != Activity.RESULT_OK || data == null) activity.done(id, null);
            else activity.io.execute(() -> {
                try { activity.done(id, video ? localVideos.register(data) : localImages.register(data)); }
                catch (Exception error) { activity.fail(id, video ? "无法读取所选视频，请重新选择本机文件" : "无法读取所选图片，请重新选择本机文件"); }
            });
            return;
        }
        if (result != Activity.RESULT_OK || data == null || data.getData() == null) {
            if (id >= 0) activity.done(id, request == SAVE_JSON || request == SAVE_PNG
                    || request == SAVE_DIAGNOSTICS ? safeResult(false, "") : null);
            return;
        }
        if (request == SAVE) {
            DocumentExports.start(activity, id, task, member, data);
            return;
        }
        Uri uri = data.getData();
        if (request == PICK_SUBTITLE) {
            activity.io.execute(() -> {
                try { activity.done(id, LocalSubtitleDocuments.read(activity.getContentResolver(), uri,
                        activity.getPackageName() + ".files")); }
                catch (IOException error) { activity.fail(id, error.getMessage()); }
                catch (Exception error) { activity.fail(id, LocalSubtitleDocuments.READ_FAILED); }
            });
            return;
        }
        if (request == SAVE_JSON) {
            activity.io.execute(() -> writeJson(id, uri, jsonPayload));
            return;
        }
        if (request == SAVE_PNG) {
            if (png == null) activity.documentNotice("截图已失效，请返回播放器重新保存");
            else activity.io.execute(() -> writeFrame(id, uri, png));
            return;
        }
        if (request == SAVE_DIAGNOSTICS) {
            activity.io.execute(() -> writeDiagnostics(id, uri, diagnostics));
            return;
        }
        if (request == PICK_JSON) {
            activity.io.execute(() -> readJson(id, uri));
            return;
        }
        activity.io.execute(() -> {
            try {
                JSONObject picked = stage(torrent(uri));
                if (id >= 0) activity.done(id, picked);
                else activity.deliver(NativeEngine.args("torrent", picked));
            } catch (Exception e) {
                String message = "读取种子失败，请选择有效的 .torrent 文件（最大 16 MB）";
                if (id >= 0) activity.fail(id, message); else activity.documentNotice(message);
            }
        });
    }

    private static JSONObject safeResult(boolean saved, String name) {
        try { return NativeEngine.args("saved", saved, "name", name); }
        catch (Exception impossible) { return new JSONObject(); }
    }

    private void writeDiagnostics(int id, Uri uri, byte[] report) {
        try {
            String name = DiagnosticDocuments.write(activity, uri, report);
            if (id >= 0) activity.done(id, safeResult(true, name));
            else activity.documentNotice("诊断日志已保存");
        } catch (Exception e) {
            String message = "保存诊断日志失败，请检查剩余空间或重新选择保存位置";
            if (id >= 0) activity.fail(id, message);
            else activity.documentNotice(message);
        }
    }

    private void writeJson(int id, Uri uri, String content) {
        try {
            if (!"content".equals(uri.getScheme()) || (activity.getPackageName() + ".files").equals(uri.getAuthority())) {
                throw new IOException("请选择系统文件选择器中的保存位置");
            }
            ContentResolver resolver = activity.getContentResolver();
            try (OutputStream out = resolver.openOutputStream(uri, "wt")) {
                if (out == null) throw new IOException("无法写入目标文件");
                out.write((content == null ? "" : content).getBytes(StandardCharsets.UTF_8));
                out.flush();
            }
            String name = displayName(resolver, uri, "maobu-fetch-backup.json");
            if (id >= 0) activity.done(id, NativeEngine.args("saved", true, "name", name));
        } catch (Exception e) {
            if (id >= 0) activity.fail(id, "保存备份文件失败，请检查存储权限或剩余空间");
        }
    }

    private void writeFrame(int id, Uri uri, byte[] png) {
        try {
            if (!"content".equals(uri.getScheme()) || (activity.getPackageName() + ".files").equals(uri.getAuthority()))
                throw new IOException("请选择系统文件选择器中的保存位置");
            ContentResolver resolver = activity.getContentResolver();
            try (OutputStream out = resolver.openOutputStream(uri, "wt")) {
                if (out == null) throw new IOException("无法写入目标文件");
                out.write(png);
            }
            activity.done(id, safeResult(true, displayName(resolver, uri, "视频截图.png")));
        } catch (Exception e) {
            activity.fail(id, "保存截图失败，请检查存储权限和剩余空间");
        }
    }

    private void readJson(int id, Uri uri) {
        try {
            if (!"content".equals(uri.getScheme()) || (activity.getPackageName() + ".files").equals(uri.getAuthority())) {
                throw new IOException("请选择系统文件选择器中的备份文件");
            }
            ContentResolver resolver = activity.getContentResolver();
            String name = displayName(resolver, uri, "backup.json");
            byte[] bytes = readBounded(resolver.openInputStream(uri), JSON_LIMIT, "备份文件不能超过 5 MB");
            if (id >= 0) activity.done(id, NativeEngine.args("name", name, "content", new String(bytes, StandardCharsets.UTF_8)));
        } catch (Exception e) {
            if (id >= 0) activity.fail(id, e.getMessage() == null ? "读取备份文件失败" : e.getMessage());
        }
    }

    static String displayName(ContentResolver resolver, Uri uri, String fallback) {
        try (Cursor cursor = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) return cursor.getString(0);
        } catch (RuntimeException ignored) { /* Fallback to default name. */ }
        return fallback;
    }

    static byte[] readBounded(InputStream stream, int limit, String tooLarge) throws IOException {
        if (stream == null) throw new IOException("无法读取所选文件");
        try (InputStream in = stream) {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            byte[] buffer = new byte[16384];
            for (int n; (n = in.read(buffer)) >= 0;) {
                if (output.size() + n > limit) throw new IOException(tooLarge);
                output.write(buffer, 0, n);
            }
            return output.toByteArray();
        }
    }

    synchronized JSONObject stage(JSONObject torrent) throws Exception {
        stagedId = java.util.UUID.randomUUID().toString();
        stagedTorrent = torrent;
        return NativeEngine.args("source", torrent.getString("source"), "token", stagedId);
    }

    synchronized JSONObject withTorrent(JSONObject request) throws Exception {
        if (!request.has("token")) {
            if (!request.optString("source").trim().toLowerCase(java.util.Locale.ROOT).startsWith("magnet:")) {
                throw new IOException("请重新选择种子文件");
            }
            return request;
        }
        if (stagedTorrent == null || !request.getString("token").equals(stagedId)) throw new IOException("种子已变更，请重新选择");
        return new JSONObject(request.toString()).put("source", stagedTorrent.getString("source"))
                .put("torrentBase64", stagedTorrent.getString("torrentBase64"));
    }

    synchronized void clearTorrent(String token) {
        if (token.equals(stagedId)) { stagedTorrent = null; stagedId = null; }
    }

    JSONObject torrent(Uri uri) throws Exception {
        if (!"content".equals(uri.getScheme()) || (activity.getPackageName() + ".files").equals(uri.getAuthority()))
            throw new IOException("请选择系统文件选择器中的种子");
        ContentResolver resolver = activity.getContentResolver();
        String name = displayName(resolver, uri, "下载.torrent");
        try (InputStream stream = resolver.openInputStream(uri)) {
            return readTorrent(stream, name);
        }
    }

    static JSONObject readTorrent(InputStream stream, String name) throws Exception {
        byte[] bytes = readBounded(stream, TORRENT_LIMIT, "种子超过 16 MB");
        if (bytes.length == 0 || bytes[0] != 'd') throw new IOException("请选择有效的 .torrent 文件");
        return NativeEngine.args("source", name, "torrentBase64", Base64.encodeToString(bytes, Base64.NO_WRAP));
    }

    static JSONObject mergeMobileSettings(android.content.Context context, JSONObject base) throws Exception {
        android.content.SharedPreferences p = context.getSharedPreferences(MobileCommands.PREFS, android.content.Context.MODE_PRIVATE);
        if (!base.has("bt_dht_enabled")) base.put("bt_dht_enabled", p.getBoolean("bt_dht_enabled", true));
        base.put("bt_pex_enabled", p.getBoolean("bt_pex_enabled", true));
        if (!base.has("bt_listen_port")) base.put("bt_listen_port", p.getInt("bt_listen_port", 0));
        return base;
    }

    static JSONObject extractMobileSettings(android.content.Context context, JSONObject raw) throws Exception {
        JSONObject copy = new JSONObject(raw.toString());
        JSONObject target = copy.optJSONObject("settings") != null ? copy.getJSONObject("settings") : copy;
        android.content.SharedPreferences.Editor ed = context
                .getSharedPreferences(MobileCommands.PREFS, android.content.Context.MODE_PRIVATE).edit();
        if (target.has("bt_dht_enabled")) ed.putBoolean("bt_dht_enabled", target.optBoolean("bt_dht_enabled", true));
        if (target.has("bt_pex_enabled")) ed.putBoolean("bt_pex_enabled", target.optBoolean("bt_pex_enabled", true));
        if (target.has("bt_listen_port")) {
            int port = target.optInt("bt_listen_port", 0);
            if (port != 0 && (port < 1024 || port > 65535 || port == 17433)) {
                throw new IOException("BT 监听端口须为 0（随机）或 1024-65535（不含 17433）");
            }
            ed.putInt("bt_listen_port", port);
        }
        ed.apply();
        target.remove("bt_pex_enabled");
        return copy;
    }

    static JSONObject sanitizeTaskRequest(JSONObject raw) throws Exception {
        JSONObject clean = new JSONObject(raw.toString());
        JSONObject headers = clean.optJSONObject("headers");
        if (headers != null) {
            JSONObject safe = new JSONObject();
            java.util.Iterator<String> keys = headers.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                if (!"Referer".equalsIgnoreCase(k) && !"User-Agent".equalsIgnoreCase(k)
                        && !"Cookie".equalsIgnoreCase(k) && !"Authorization".equalsIgnoreCase(k)) continue;
                String v = headers.optString(k, "");
                if (v.isEmpty()) continue;
                if (v.chars().anyMatch(c -> c < 32 || c == 127)
                        || v.getBytes(java.nio.charset.StandardCharsets.UTF_8).length > 4096)
                    throw new Exception("请求头必须为一行，且不超过 4096 字节");
                if ("Authorization".equalsIgnoreCase(k) && !android.webkit.URLUtil.isHttpsUrl(clean.optString("url")))
                    throw new Exception("请使用 HTTPS 链接发送 Authorization");
                safe.put(k, v.trim());
            }
            clean.put("headers", safe);
        }
        clean.remove("save_dir_uri");
        clean.remove("save_dir_label");
        clean.remove("completion_action");
        return clean;
    }
}
