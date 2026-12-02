package app.maobu.fetch;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.provider.DocumentsContract;
import java.io.IOException;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

/** Android-only task output choices keyed by the shared engine's domain template ID. */
final class DomainTemplateOptions {
    private static final String PREFS = "maobu_domain_template_options";
    private static final String DIRECTORY = "directory:";
    private static final String ACTION = "action:";
    private static final String URI = "save_dir_uri";
    private static final String LABEL = "save_dir_label";
    private static final String COMPLETION = "mobile_completion_action";

    private DomainTemplateOptions() {}

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static Object command(Context context, String command, JSONObject args) throws Exception {
        switch (command) {
            case "domain_templates_list":
                JSONArray templates = (JSONArray) NativeEngine.run(command, args);
                for (int i = 0; i < templates.length(); i++) {
                    JSONObject template = templates.getJSONObject(i);
                    read(context, template.getString("id")).appendTo(template, true);
                }
                return templates;
            case "domain_template_save": return save(context, args);
            case "domain_template_delete":
                Object result = NativeEngine.run(command, args);
                String id = args.getString("id");
                if (!prefs(context).edit().remove(DIRECTORY + id).remove(ACTION + id).commit()) {
                    throw new IOException("域名模板已移除，但无法清理其本机选项");
                }
                return result;
            case "domain_template_defaults":
                JSONObject defaults = new JSONObject();
                matched(context, args.getString("url")).appendTo(defaults, false);
                return defaults;
            default: throw new IOException("不支持该域名模板操作");
        }
    }

    private static JSONObject save(Context context, JSONObject args) throws Exception {
        String uri = optional(args, URI), action = optional(args, COMPLETION);
        if (uri != null && !uri.isEmpty() && !authorizedDirectory(context, uri)) {
            throw new IOException("域名模板的目录没有持久写入权限，请重新选择文件夹");
        }
        if (action != null && !action.isEmpty() && !MobileCompletionPreference.supported(action)) {
            throw new IOException("不支持此完成动作");
        }
        JSONObject request = new JSONObject(args.toString());
        request.remove(URI);
        request.remove(LABEL);
        request.remove(COMPLETION);
        request.remove("new_id");
        NativeEngine.run("domain_template_validate", request);
        String existingId = request.optString("id", "").trim();
        String id = existingId.isEmpty() ? UUID.randomUUID().toString() : existingId;
        if (existingId.isEmpty()) request.put("new_id", id);
        SharedPreferences preferences = prefs(context);
        String previousUri = preferences.getString(DIRECTORY + id, "");
        String previousAction = preferences.getString(ACTION + id, "");
        SharedPreferences.Editor editor = preferences.edit();
        update(editor, DIRECTORY + id, uri);
        update(editor, ACTION + id, action);
        if (!editor.commit()) {
            restore(preferences, id, previousUri, previousAction);
            throw new IOException("无法保存域名模板的本机选项，请检查设备存储");
        }
        JSONObject template;
        try { template = (JSONObject) NativeEngine.run("domain_template_save", request); }
        catch (Exception failure) {
            restore(preferences, id, previousUri, previousAction);
            throw failure;
        }
        read(context, id).appendTo(template, true);
        return template;
    }

    private static void restore(SharedPreferences preferences, String id, String uri, String action) throws IOException {
        SharedPreferences.Editor editor = preferences.edit();
        update(editor, DIRECTORY + id, uri);
        update(editor, ACTION + id, action);
        if (!editor.commit()) throw new IOException("域名模板保存失败，且本机选项无法恢复，请检查设备存储");
    }

    private static String optional(JSONObject args, String key) throws Exception {
        if (!args.has(key)) return null;
        Object value = args.get(key);
        if (value == JSONObject.NULL) return "";
        if (value instanceof String) return ((String) value).trim();
        throw new IOException("域名模板的本机选项无效");
    }

    private static void update(SharedPreferences.Editor editor, String key, String value) {
        if (value == null) return;
        if (value.isEmpty()) editor.remove(key);
        else editor.putString(key, value);
    }

    private static Options matched(Context context, String url) throws Exception {
        if (prefs(context).getAll().isEmpty()) return Options.EMPTY;
        JSONObject match = (JSONObject) NativeEngine.run("domain_template_test", NativeEngine.args("url", url));
        return match.optBoolean("matched") ? read(context, match.optString("matched_template_id")) : Options.EMPTY;
    }

    private static Options read(Context context, String id) {
        SharedPreferences p = prefs(context);
        String uri = p.getString(DIRECTORY + id, "");
        String action = p.getString(ACTION + id, "");
        return new Options(uri, MobileCompletionPreference.supported(action) ? action : "",
                !uri.isEmpty() && authorizedDirectory(context, uri));
    }

    private static boolean authorizedDirectory(Context context, String raw) {
        if (raw.length() > 4096) return false;
        Uri uri = Uri.parse(raw);
        return "content".equals(uri.getScheme()) && !((context.getPackageName() + ".files").equals(uri.getAuthority()))
                && DocumentsContract.isTreeUri(uri) && DownloadDirectories.hasPersistedGrant(context, raw);
    }

    static boolean usesDirectory(Context context, String raw) {
        return prefs(context).getAll().entrySet().stream().anyMatch(entry ->
                entry.getKey().startsWith(DIRECTORY) && raw.equals(entry.getValue()));
    }

    static void applyToTask(Context context, JSONObject args) throws Exception {
        boolean useDirectory = !args.optBoolean("use_global_directory") && args.optString(URI).isEmpty();
        boolean explicitAction = args.optBoolean("completion_action_explicit", args.has("completion_action"));
        String shownAction = args.optString("domain_completion_shown");
        boolean useAction = MobileCompletionPreference.supported(shownAction) && !explicitAction;
        if (!args.optBoolean("use_domain_defaults") || !"http".equals(args.optString("kind", "http")) || (!useDirectory && !useAction)) return;
        Options options = matched(context, args.getString("url"));
        if (useDirectory && !options.uri.isEmpty()) {
            if (!options.authorized) throw new IOException("域名模板的目录授权已失效，请重新授权或为任务另选目录");
            args.put(URI, options.uri).put(LABEL, options.label());
        }
        if (useAction && shownAction.equals(options.action)) args.put("completion_action", options.action);
    }

    private static final class Options {
        static final Options EMPTY = new Options("", "", false);
        final String uri;
        final String action;
        final boolean authorized;

        Options(String uri, String action, boolean authorized) {
            this.uri = uri;
            this.action = action;
            this.authorized = authorized;
        }

        String label() { return DownloadDirectories.formatTreeLabel(Uri.parse(uri)); }

        void appendTo(JSONObject output, boolean edit) throws Exception {
            if (!uri.isEmpty()) {
                if (edit) output.put(URI, uri);
                output.put(LABEL, label()).put("directory_authorized", authorized);
            }
            if (!action.isEmpty()) output.put(COMPLETION, action);
        }
    }
}
