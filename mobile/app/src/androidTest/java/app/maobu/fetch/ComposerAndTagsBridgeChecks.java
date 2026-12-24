package app.maobu.fetch;

import android.app.Instrumentation;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.os.SystemClock;
import android.webkit.WebView;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

import static app.maobu.fetch.EngineSmokeRunner.call;
import static app.maobu.fetch.EngineSmokeRunner.check;

/** Exercises the Android WebView dispatcher instead of calling its Rust engine directly. */
final class ComposerAndTagsBridgeChecks {
    private ComposerAndTagsBridgeChecks() {}

    static void run(Instrumentation test, LoopbackMedia http, Bundle report) throws Exception {
        Context context = test.getTargetContext();
        check(context.getPackageName().endsWith(".debug"), "该测试只能在调试应用中运行");
        Timeline timeline = new Timeline(test, report);
        timeline.mark("runtime_start");
        TransferRuntime.init(context);
        timeline.mark("runtime_ready");
        String leaf = "composer-bridge-" + UUID.randomUUID() + ".bin";
        String tagName = "Bridge fixture " + UUID.randomUUID().toString().substring(0, 8);
        http.serve("/" + leaf, "Maobu Composer bridge fixture\n".getBytes(StandardCharsets.UTF_8));
        MainActivity activity = (MainActivity) test.startActivitySync(new Intent(context, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        timeline.mark("activity_started");
        try {
            WebView web = activity.primaryWebView();
            check(web != null, "此测试需要实际 Android WebView");
            BridgeUi ui = new BridgeUi(test, web);
            submitComposer(ui, http.url("/" + leaf), leaf, timeline);
            JSONObject task = find((JSONArray) call("tasks_list"), "file_name", leaf);
            check(task != null, "普通链接通过下载弹窗提交后，应实际创建任务");
            verifyTags(ui, task.getString("id"), tagName);
            timeline.mark("tags_verified");
            report.putString("result", "Real Android Composer created an HTTP task and the WebView bridge created and attached its tag");
        } finally {
            try {
                timeline.mark("cleanup_started");
                JSONObject task = find((JSONArray) call("tasks_list"), "file_name", leaf);
                if (task != null) call("task_remove", "id", task.getString("id"), "deleteFiles", true);
                JSONObject tag = find((JSONArray) call("tags_list"), "name", tagName);
                if (tag != null) call("tag_delete", "id", tag.getString("id"));
            } finally {
                test.runOnMainSync(activity::finish);
                test.waitForIdleSync();
                timeline.mark("cleanup_finished");
            }
        }
    }

    private static void submitComposer(BridgeUi ui, String url, String leaf, Timeline timeline) throws Exception {
        String composerButton = "document.querySelector('button[aria-label=\"新建下载\"]')";
        ui.await("!!(" + composerButton + ") && typeof window.maobuReply === 'function'", "新建下载入口未出现");
        timeline.mark("composer_button_ready");
        ui.eval(composerButton + ".click()");
        ui.await("!!document.querySelector('textarea')", "下载弹窗未显示链接输入框");
        timeline.mark("composer_open");
        ui.eval("(function() { var input = document.querySelector('textarea');"
                + " Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, "
                + JSONObject.quote(url) + "); input.dispatchEvent(new Event('input', {bubbles: true})); })()");
        String submit = "Array.prototype.find.call(document.querySelectorAll('button'), function(button) {"
                + " return !button.disabled && button.textContent.trim() === '开始下载'; })";
        ui.await("!!(" + submit + ")", "合法 HTTP 链接未启用开始下载按钮");
        timeline.mark("composer_submit_ready");
        ui.eval("(" + submit + ").click()");
        ui.await("!document.querySelector('textarea') && document.body.innerText.includes(" + JSONObject.quote(leaf) + ")",
                "通过原生桥提交普通 HTTP 任务失败");
        timeline.mark("task_visible");
    }

    private static void verifyTags(BridgeUi ui, String taskId, String tagName) throws Exception {
        JSONObject tag = (JSONObject) ui.request("tag_create", NativeEngine.args("name", tagName, "color", "#2563EB"));
        String tagId = tag.getString("id");
        JSONObject attached = (JSONObject) ui.request("task_set_tags",
                NativeEngine.args("task_id", taskId, "tag_ids", new JSONArray().put(tagId)));
        check(taskId.equals(attached.optString("task_id")) && find(attached.getJSONArray("tags"), "id", tagId) != null,
                "WebView 原生桥应将新标签绑定到指定任务");
        JSONArray listedTags = (JSONArray) ui.request("tags_list", new JSONObject());
        JSONObject map = (JSONObject) ui.request("task_tags_map", new JSONObject());
        check(find(listedTags, "id", tagId) != null && find(map.getJSONArray(taskId), "id", tagId) != null,
                "Android 标签列表和任务标签映射应回读同一个已保存标签");
    }

    private static JSONObject find(JSONArray entries, String key, String expected) {
        for (int index = 0; index < entries.length(); index++) {
            JSONObject entry = entries.optJSONObject(index);
            if (entry != null && expected.equals(entry.optString(key))) return entry;
        }
        return null;
    }

    private static final class Timeline {
        private final Instrumentation test;
        private final Bundle report;
        private final long started = SystemClock.elapsedRealtime();

        Timeline(Instrumentation test, Bundle report) {
            this.test = test;
            this.report = report;
        }

        void mark(String stage) {
            long elapsed = SystemClock.elapsedRealtime() - started;
            report.putLong(stage + "_ms", elapsed);
            Bundle current = new Bundle();
            current.putString("composer_stage", stage);
            current.putLong("elapsed_ms", elapsed);
            test.sendStatus(1, current);
        }
    }

    private static final class BridgeUi {
        private final Instrumentation test;
        private final WebView web;
        private int sequence = 743400;

        BridgeUi(Instrumentation test, WebView web) { this.test = test; this.web = web; }

        Object request(String name, JSONObject args) throws Exception {
            int id = ++sequence;
            eval("(function() { var original = window.maobuReply; window.composerBridgeReceipt = null;"
                    + " window.maobuReply = function(actual, reply) {"
                    + " if (actual !== " + id + ") return original(actual, reply);"
                    + " window.maobuReply = original; window.composerBridgeReceipt = reply; };"
                    + " window.Maobu.request(" + id + ", " + JSONObject.quote(name) + ", "
                    + JSONObject.quote(args.toString()) + "); })()");
            await("!!window.composerBridgeReceipt", "Android 请求未响应：" + name);
            JSONObject reply = new JSONObject(eval("window.composerBridgeReceipt"));
            check(reply.optBoolean("ok"), "Android 请求失败：" + name + "，" + reply.optString("error"));
            return reply.get("value");
        }

        void await(String expression, String failure) throws InterruptedException {
            long deadline = SystemClock.elapsedRealtime() + 15_000;
            while (SystemClock.elapsedRealtime() < deadline) {
                if ("true".equals(eval(expression))) return;
                String error = eval("(function() { var node = document.querySelector('[role=alert], p.error');"
                        + " return node ? node.textContent.trim() : ''; })()");
                if (error != null && !"\"\"".equals(error) && !"null".equals(error)) {
                    throw new AssertionError(failure + "：" + error);
                }
                SystemClock.sleep(60);
            }
            throw new AssertionError(failure);
        }

        String eval(String script) throws InterruptedException {
            ArrayBlockingQueue<String> reply = new ArrayBlockingQueue<>(1);
            test.runOnMainSync(() -> web.evaluateJavascript(script, value -> reply.offer(value == null ? "null" : value)));
            return reply.poll(3, TimeUnit.SECONDS);
        }
    }
}
