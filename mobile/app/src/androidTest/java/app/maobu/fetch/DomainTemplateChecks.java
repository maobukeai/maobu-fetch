package app.maobu.fetch;

import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.DocumentsContract;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.util.Arrays;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

import static app.maobu.fetch.EngineSmokeRunner.awaitFile;
import static app.maobu.fetch.EngineSmokeRunner.call;
import static app.maobu.fetch.EngineSmokeRunner.check;

final class DomainTemplateChecks {
    private DomainTemplateChecks() {}

    static void run(Context context, LoopbackMedia http, Bundle options, Bundle result) throws Exception {
        String host = "maobu-domain-" + UUID.randomUUID() + ".invalid";
        String url = "https://" + host + "/fixture.bin";
        String grantedTree = options.getString("domain_tree_uri", "");
        rejectDirectory(context, host, "file:///android-private");
        rejectDirectory(context, host, "content://fixtures.invalid/tree/never-granted");
        JSONObject created = (JSONObject) DomainTemplateOptions.command(context, "domain_template_save", NativeEngine.args(
                "name", "本机模板", "domain_pattern", host, "mobile_completion_action", "open", "save_dir_uri", grantedTree));
        String id = created.getString("id");
        try {
            JSONObject defaults = preview(context, url);
            check("open".equals(defaults.getString("mobile_completion_action")) && !defaults.has("save_dir_uri"), "模板预览仅暴露可供界面显示的摘要");
            JSONObject stored = ((JSONArray) call("domain_templates_list")).getJSONObject(0);
            check(stored.isNull("destination") && stored.isNull("completion_action") && !stored.has("save_dir_uri"), "共享模板不得持久化 Android 目录或动作");
            checkTask(context, url, "open", false, "export", "open", false, grantedTree);
            checkTask(context, url, "export", false, "export", "export", true, "");
            checkTask(context, url, "open", true, "none", "none", false, grantedTree);
            checkTask(context, url, "", false, "", "none", false, grantedTree);
            checkTask(context, url.replace(host, "other-" + host), "open", false, "none", "none", false, "");
            if (!grantedTree.isEmpty()) verifyExport(context, http, Uri.parse(grantedTree));
            DomainTemplateOptions.command(context, "domain_template_save", NativeEngine.args("id", id, "name", "本机模板",
                    "domain_pattern", host, "mobile_completion_action", "none", "save_dir_uri", ""));
            checkTask(context, url, "none", false, "export", "none", false, "");
            result.putBoolean("authorizedTreeChecked", !grantedTree.isEmpty());
            result.putBoolean("domainExportBytesVerified", !grantedTree.isEmpty());
            result.putString("result", "Domain template matching, local-only options, action precedence and rejection of ungranted directories verified");
        } finally {
            DomainTemplateOptions.command(context, "domain_template_delete", NativeEngine.args("id", id));
        }
        check(preview(context, url).length() == 0, "移除模板后不得继续应用本机选项");
    }

    private static void verifyExport(Context context, LoopbackMedia http, Uri tree) throws Exception {
        String name = "maobu-domain-export-" + UUID.randomUUID() + ".bin";
        byte[] expected = {77, 97, 111, 98, 117, 10, 21};
        check(findDocument(context, tree, name) == null, "测试目录已有同名文件");
        String path = "/" + name;
        http.serve(path, expected);
        JSONObject rule = (JSONObject) DomainTemplateOptions.command(context, "domain_template_save", NativeEngine.args(
                "name", "回环导出", "domain_pattern", "127.0.0.1", "mobile_completion_action", "export", "save_dir_uri", tree.toString()));
        try { downloadAndExport(context, http.url(path), tree, name, expected); }
        finally { DomainTemplateOptions.command(context, "domain_template_delete", NativeEngine.args("id", rule.getString("id"))); }
    }

    private static void downloadAndExport(Context context, String url, Uri tree, String name, byte[] expected) throws Exception {
        File downloads = DownloadProvider.directory(context).getCanonicalFile();
        File source = new File(downloads, name);
        check(!source.exists(), "测试暂存目录已有同名文件");
        JSONObject task = MobileCommands.add(context, NativeEngine.args("url", url, "filename", name, "start_paused", true,
                "collision_policy", "skip", "use_domain_defaults", true, "completion_action", "none", "completion_action_explicit", false,
                "domain_completion_shown", "export"));
        String id = task.getString("id");
        try {
            check(name.equals(task.getString("file_name")) && downloads.equals(new File(task.getString("destination")).getCanonicalFile()),
                    "测试源文件须位于自己的应用下载目录");
            check("export".equals(DownloadDirectories.completionAction(context, id)), "回环任务须按模板应用完成动作");
            call("task_action", "id", id, "action", "resume");
            check(source.equals(awaitFile(id).getCanonicalFile()), "回环任务写入了意外的下载目录");
            JSONObject finalized = ((JSONArray) call("tasks_list")).getJSONObject(0);
            check(id.equals(finalized.getString("id")), "测试任务状态不一致");
            CountDownLatch finished = new CountDownLatch(1);
            DownloadDirectories.onTaskCompleted(context, finalized, DownloadDirectories.completionAction(context, id), finished::countDown);
            check(finished.await(12, TimeUnit.SECONDS), "域名模板的后台导出超时");
            Uri exported = findDocument(context, tree, name);
            check(exported != null, "域名模板未写入已授权文件夹");
            try (InputStream input = context.getContentResolver().openInputStream(exported);
                 ByteArrayOutputStream read = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[32];
                for (int count; (count = input.read(buffer)) != -1 && read.size() <= expected.length; ) read.write(buffer, 0, count);
                check(Arrays.equals(expected, read.toByteArray()), "域名模板导出的真实文件字节不一致");
            }
        } finally {
            try {
                Uri exported = findDocument(context, tree, name);
                if (exported != null) check(DocumentsContract.deleteDocument(context.getContentResolver(), exported), "无法清理测试导出文件");
            } finally {
                call("task_remove", "id", id, "deleteFiles", true);
                DownloadDirectories.forgetTask(context, id);
            }
        }
    }

    private static Uri findDocument(Context context, Uri tree, String name) {
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
        try (Cursor cursor = context.getContentResolver().query(children, new String[]{
                DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME}, null, null, null)) {
            while (cursor != null && cursor.moveToNext()) {
                if (name.equals(cursor.getString(1))) return DocumentsContract.buildDocumentUriUsingTree(tree, cursor.getString(0));
            }
        }
        return null;
    }

    private static JSONObject preview(Context context, String url) throws Exception {
        return (JSONObject) DomainTemplateOptions.command(context, "domain_template_defaults", NativeEngine.args("url", url));
    }

    private static void rejectDirectory(Context context, String host, String uri) throws Exception {
        try {
            DomainTemplateOptions.command(context, "domain_template_save", NativeEngine.args("name", "未授权", "domain_pattern", host, "save_dir_uri", uri));
            throw new AssertionError("拒绝未获持久授权的目录");
        } catch (IOException expected) {
            check(expected.getMessage().contains("持久写入权限"), "目录错误应指引重新选择");
        }
        check(((JSONArray) call("domain_templates_list")).length() == 0, "无效目录不应建立共享模板");
    }

    private static void checkTask(Context context, String url, String shown, boolean explicit, String action,
                                  String expectedAction, boolean globalDirectory, String expectedUri) throws Exception {
        JSONObject request = NativeEngine.args("url", url, "start_paused", true, "use_domain_defaults", true,
                "domain_completion_shown", shown, "completion_action_explicit", explicit, "use_global_directory", globalDirectory);
        if (!action.isEmpty()) request.put("completion_action", action);
        JSONObject task = MobileCommands.add(context, request);
        String id = task.getString("id");
        try {
            check(expectedAction.equals(DownloadDirectories.completionAction(context, id)), "完成动作优先级不正确");
            check(expectedUri.equals(request.optString("save_dir_uri")), "保存目录优先级不正确");
            check("paused".equals(task.getString("status")), "模板应用不应开始测试传输");
        } finally {
            call("task_remove", "id", id, "deleteFiles", false);
            DownloadDirectories.forgetTask(context, id);
        }
    }
}
