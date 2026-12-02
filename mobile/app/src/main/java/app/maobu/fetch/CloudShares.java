package app.maobu.fetch;

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.UUID;

/** Keeps provider tokens and signed addresses on the native side of the UI. */
final class CloudShares {
    private final String deviceId;
    private final Context context;
    private Session current;
    private static final class Session {
        final String key = UUID.randomUUID().toString();
        final String provider, url, code;
        final JSONObject share;
        Session(String provider, String url, String code, JSONObject share) {
            this.provider = provider; this.url = url; this.code = code; this.share = share;
        }
    }

    CloudShares(Context context) {
        this.context = context.getApplicationContext();
        android.content.SharedPreferences prefs = context.getSharedPreferences("drives", Context.MODE_PRIVATE);
        String saved = prefs.getString("pikpakDevice", null);
        if (saved == null) {
            saved = UUID.randomUUID().toString().replace("-", "");
            prefs.edit().putString("pikpakDevice", saved).apply();
        }
        deviceId = saved;
    }

    JSONObject inspect(JSONObject input) throws Exception {
        String provider = input.getString("provider");
        if (!java.util.Arrays.asList("quark","pikpak","baidupan","lanzou","pan123").contains(provider))
            throw new Exception("无法识别网盘");
        String url = input.getString("url"), code = input.optString("pass_code").trim();
        if ("pan123".equals(provider) && code.isEmpty()) {
            code = DriveCookies.pan123PassCode(url);
        }
        JSONObject request = NativeEngine.args("url", url, "pass_code", code.isEmpty() ? null : code,
                "device_id", deviceId);
        if ("quark".equals(provider) && input.optBoolean("allow_visible")) request.put("allow_visible", true);
        JSONObject info = request(provider, "_inspect_share", url, request);
        Session session = new Session(provider, url, code, info);
        JSONArray rows = new JSONArray();
        JSONArray files = info.getJSONArray("files");
        if ("lanzou".equals(provider) && !info.optBoolean("is_folder") && !info.optBoolean("requires_password")
                && files.length() == 1) {
            JSONObject file = files.getJSONObject(0);
            if (file.optLong("size") == 0 && file.optString("name").equals("蓝奏云文件 - " + file.optString("id")))
                throw new Exception("蓝奏云未返回文件信息。请点“在分享页中选择下载”，查看分享是否有效或需要验证。");
        }
        for (int i = 0; i < files.length(); i++) {
            JSONObject file = files.getJSONObject(i);
            if (file.optString("kind").endsWith("folder")) continue;
            rows.put(NativeEngine.args("index", i, "name", file.optString("path", file.getString("name")), "size", file.optLong("size")));
        }
        if (rows.length() == 0) throw new Exception(info.optBoolean("passCodeRequired") || info.optBoolean("requires_password")
                ? "此分享需要提取码" : "分享中没有可下载的文件");
        synchronized (this) { current = session; }
        return NativeEngine.args("key", session.key, "files", rows, "omitted_items", info.optInt("omittedItems", 0));
    }

    Object add(JSONObject input) throws Exception {
        Session session;
        synchronized (this) { session = current; }
        if (session == null || !session.key.equals(input.getString("key"))) throw new Exception("分享列表已更新，请重新解析");
        JSONObject file = session.share.getJSONArray("files").getJSONObject(input.getInt("index"));
        JSONObject args = NativeEngine.args("fileId", file.get("id"), "pass_code", session.code.isEmpty() ? null : session.code);
        JSONObject info = session.share;
        JSONObject options = input.optJSONObject("options");
        switch (session.provider) {
            case "pikpak":
                args.put("shareId", info.get("shareId")).put("device_id", deviceId).put("passCodeToken", info.opt("passCodeToken"));
                break;
            case "quark":
                args.put("pwdId", info.get("pwdId")).put("fid", file.get("id")).put("shareFidToken", file.opt("shareFidToken"))
                        .put("stoken", info.opt("stoken")).put("shareUrl", session.url).put("track_refresh", true)
                        .put("allow_save", options != null && Boolean.TRUE.equals(options.opt("allow_save")));
                if (file.optLong("size") > 0) args.put("expected_size", file.optLong("size"));
                break;
            case "baidupan":
                args.put("surl", info.get("surl")).put("fsId", file.get("id")).put("shareId", info.opt("shareId"));
                for (String key : new String[]{"uk","sign","timestamp","seckey","randsk"}) args.put(key, info.opt(key));
                break;
            case "pan123":
                args.put("shareKey", info.get("share_key")).put("s3KeyFlag", file.get("s3_key_flag"))
                        .put("size", file.get("size")).put("etag", file.get("etag"));
                break;
            case "lanzou": args.put("shareUrl", file.optString("url", session.url)); break;
            default: throw new Exception("无法识别网盘");
        }
        JSONObject direct = request(session.provider, "_resolve_file", session.url, args);
        JSONObject task = NativeEngine.args("url", direct.getString("url"), "headers", direct.optJSONObject("headers"),
                "filename", file.getString("name"));
        if (options != null) for (String key : new String[]{"connections", "expected_checksum", "per_task_speed_limit",
                "scheduled_at", "filename", "priority", "collision_policy", "completion_action", "save_dir_uri", "save_dir_label"}) {
            if (options.has(key)) task.put(key, options.get(key));
        }
        if ("pikpak".equals(session.provider))
            task.put("cloud_refresh", NativeEngine.args("platform","pikpak","share_id",info.get("shareId"),
                    "file_id",file.get("id"),"pass_code_token",info.opt("passCodeToken"),"device_id",deviceId));
        if ("quark".equals(session.provider) && direct.optJSONObject("cloudRefresh") != null)
            task.put("cloud_refresh", direct.getJSONObject("cloudRefresh"));
        if ("pan123".equals(session.provider) || "lanzou".equals(session.provider)
                || "quark".equals(session.provider)) task.put("source", session.provider);
        MobileCommands.add(context, task);
        return true;
    }

    private static JSONObject request(String provider, String operation, String url, JSONObject args) throws Exception {
        try {
            args.put("session_mode", "guest");
            JSONObject guest = (JSONObject) NativeEngine.run(provider + operation, args);
            if (!Boolean.TRUE.equals(guest.opt("requiresAccount"))) return guest;
            String cookie = DriveCookies.forShare(provider, url);
            if (cookie == null || cookie.trim().isEmpty())
                throw new Exception(guest.optString("message", "请在网盘官方分享页确认权限"));
            args.put("session_mode", "account").put("cookie", cookie);
            return (JSONObject) NativeEngine.run(provider + operation, args);
        } catch (Exception failure) {
            String reason = failure.getMessage();
            if ("baidupan".equals(provider) && reason != null && reason.contains("同步 Cookie")) {
                throw new Exception("百度网盘需要验证登录状态。请点“在分享页中选择下载”，在百度网盘官方页面完成登录或验证后重试。");
            }
            throw failure;
        } finally {
            args.remove("cookie");
        }
    }
}
