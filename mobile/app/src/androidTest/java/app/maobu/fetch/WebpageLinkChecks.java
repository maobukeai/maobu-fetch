package app.maobu.fetch;

import android.app.AlertDialog;
import android.app.Instrumentation;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.os.SystemClock;
import app.maobu.fetch.media.WebpageLinkPicker;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.json.JSONObject;
import static app.maobu.fetch.EngineSmokeRunner.check;

final class WebpageLinkChecks {
    private WebpageLinkChecks() {}

    static void run(Instrumentation test, LoopbackMedia http, Bundle result) throws Exception {
        Context context = test.getTargetContext();
        boolean update = AppUpdater.updatePrefsGet(context).optBoolean("auto_check_update", true);
        try {
            AppUpdater.updatePrefsSet(context, NativeEngine.args("auto_check_update", false));
            verifyPage(test, context, http);
            result.putString("result", "The Chinese and English page pickers resolved, deduplicated and filtered document links with no download started");
        } finally { AppUpdater.updatePrefsSet(context, NativeEngine.args("auto_check_update", update)); }
    }

    private static void verifyPage(Instrumentation test, Context context, LoopbackMedia http) throws Exception {
        String page = "/file-link-picker.html";
        String archive = "/release/maobu.zip?ticket=example!";
        String opaque = "/download-token";
        String magnet = "magnet:?xt=urn%3Abtih%3A0123456789abcdef0123456789abcdef01234567";
        http.serve(page, ("<!doctype html><head><base href='/release/'></head><body>"
                + "<a href='maobu.zip?ticket=example!'>Archive</a>"
                + "<a href='maobu.zip?ticket=example!#dup'>Duplicate</a>"
                + "<a href='/download-token' download>File</a><a href='/navigation'>Website</a>"
                + "<a href='data:text/html,bad' download>Blocked</a><a href='https://t.me/private.mp4'>Protected</a>"
                + "<a href='" + magnet + "'>Torrent</a></body>").getBytes(StandardCharsets.UTF_8));
        AtomicInteger assetRequests = new AtomicInteger();
        http.serve(archive, (range, authorization, cookie, output) -> assetRequests.incrementAndGet());
        http.serve(opaque, (range, authorization, cookie, output) -> assetRequests.incrementAndGet());
        MainActivity activity = (MainActivity) test.startActivitySync(new Intent(context, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        AtomicReference<AlertDialog> dialog = new AtomicReference<>();
        try {
            TransferRuntime.init(activity);
            int count = ((JSONArray) NativeEngine.run("tasks_list", new JSONObject())).length();
            JSONArray chinese = readPage(test, activity, http.url(page), dialog, "zh-CN", "读取文件链接", "重新打开", "取消");
            JSONArray links = readPage(test, activity, http.url(page), dialog, "en", "Read file links", "Reload", "Cancel");
            check(chinese.toString().equals(links.toString()), "语言切换不得改变网页文件链接结果");
            check(links.length() == 3 && http.url(archive).equals(links.getString(0))
                            && http.url(opaque).equals(links.getString(1)) && magnet.equals(links.getString(2)),
                    "网页文件链接必须按文档顺序去重，解析相对路径，保留签名参数");
            check(((JSONArray) NativeEngine.run("tasks_list", new JSONObject())).length() == count && assetRequests.get() == 0,
                    "读取链接不得预取文件或新建任务");
            JSONArray match = (JSONArray) NativeEngine.run("page_filter_links",
                    NativeEngine.args("pattern", "\\.zip\\?", "subjects", links));
            check(match.length() == 1 && match.getInt(0) == 0, "网页筛选应匹配文件链接");
        } finally {
            test.runOnMainSync(() -> {
                if (dialog.get() != null && dialog.get().isShowing()) dialog.get().dismiss();
                activity.finish();
            });
        }
    }

    private static JSONArray readPage(Instrumentation test, MainActivity activity, String url,
                                      AtomicReference<AlertDialog> dialog, String language,
                                      String read, String reload, String cancel) throws Exception {
        CompletableFuture<JSONObject> picked = new CompletableFuture<>();
        test.runOnMainSync(() -> {
            String previous = AndroidUiLanguage.resources(activity).getConfiguration().getLocales().get(0).getLanguage();
            try {
                AndroidUiLanguage.set(language);
                AlertDialog opened = WebpageLinkPicker.open(activity, url, picked::complete);
                dialog.set(opened);
                check(read.contentEquals(opened.getButton(AlertDialog.BUTTON_POSITIVE).getText())
                                && reload.contentEquals(opened.getButton(AlertDialog.BUTTON_NEUTRAL).getText())
                                && cancel.contentEquals(opened.getButton(AlertDialog.BUTTON_NEGATIVE).getText()),
                        "网页文件链接应使用猫步下载器选择的显示语言");
            } catch (Exception failure) {
                picked.completeExceptionally(failure);
            } finally {
                AndroidUiLanguage.set(previous);
            }
        });
        if (picked.isCompletedExceptionally()) picked.get();
        clickRead(test, dialog.get());
        return picked.get(10, TimeUnit.SECONDS).getJSONArray("links");
    }

    private static void clickRead(Instrumentation test, AlertDialog dialog) {
        long deadline = SystemClock.uptimeMillis() + 10_000;
        while (SystemClock.uptimeMillis() < deadline) {
            AtomicBoolean clicked = new AtomicBoolean();
            test.runOnMainSync(() -> {
                var button = dialog.getButton(AlertDialog.BUTTON_POSITIVE);
                if (button.isEnabled()) clicked.set(button.performClick());
            });
            if (clicked.get()) return;
            SystemClock.sleep(90);
        }
        throw new AssertionError("网页文件链接读取按钮未在加载后启用");
    }
}
