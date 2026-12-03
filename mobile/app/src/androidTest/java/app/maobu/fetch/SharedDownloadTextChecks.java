package app.maobu.fetch;

import android.app.Instrumentation;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
import android.text.SpannableString;
import android.webkit.WebView;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

import static app.maobu.fetch.EngineSmokeRunner.check;

final class SharedDownloadTextChecks {
    private static final String FIRST = "https://example.invalid/first.zip";
    private static final String SECOND = "https://example.invalid/second.zip";
    private static final String THIRD = "https://example.invalid/third.zip";

    private SharedDownloadTextChecks() {}

    static void run(Instrumentation test, Bundle result) throws Exception {
        checkExtraction();
        checkPendingQueue();
        checkActivity(test);
        result.putString("result", "Android file-safe SEND and SEND_MULTIPLE text imports, bounded ordered bootstrap handoffs, cold and live Composer verified");
    }

    static void runSelection(Instrumentation test, Bundle result) throws Exception {
        String selected = FIRST + "\n另一个链接 " + SECOND;
        Intent selection = selection(selected).setPackage(test.getTargetContext().getPackageName());
        ResolveInfo handler = test.getTargetContext().getPackageManager()
                .resolveActivity(selection, PackageManager.MATCH_DEFAULT_ONLY);
        check(handler != null && SelectedTextActivity.class.getName().equals(handler.activityInfo.name),
                "系统应能找到猫步的 PROCESS_TEXT 入口");

        Intent extraOnly = selection("普通文字").putExtra(Intent.EXTRA_TEXT, FIRST);
        extraOnly.setClipData(ClipData.newPlainText("ignored", THIRD));
        SharedDownloadText.Result ignored = SharedDownloadText.read(extraOnly);
        check(ignored.text.isEmpty() && ignored.error != null && ignored.error.contains("没有可下载"),
                "文字选择只读取 EXTRA_PROCESS_TEXT");
        check(SharedDownloadText.read(selection(oversizedText())).error.contains("过长"),
                "超限文字不能截断进入下载草稿");
        check(!SharedDownloadText.read(selection(FIRST).setType("image/png")).hasContent(),
                "文字选择入口仅接受 text/plain");

        selection.setClass(test.getTargetContext(), MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        MainActivity activity = (MainActivity) test.startActivitySync(selection);
        try {
            WebView web = activity.primaryWebView();
            check(web != null, "文字选择测试要求可用的 Android WebView");
            awaitText(test, web, selected);
            assertNoSelectionTasks(selected);
            Intent newer = selection(THIRD).setClass(test.getTargetContext(), MainActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            test.getTargetContext().startActivity(newer);
            awaitJs(test, web, "document.body.innerText.includes('1 次分享待处理')", "第二次文字选择应等待打开的草稿");
            awaitText(test, web, selected);
            awaitJs(test, web, "(window.maobuBack(), true)", "无法关闭文字选择草稿");
            awaitText(test, web, THIRD);
            assertNoSelectionTasks(THIRD);
        } finally {
            test.runOnMainSync(activity::finish);
        }
        result.putString("result", "Selected Android text resolved to the registered activity, waited behind the current draft and never enqueued downloads");
    }

    private static Intent selection(String text) {
        return new Intent(Intent.ACTION_PROCESS_TEXT).setType("text/plain")
                .putExtra(Intent.EXTRA_PROCESS_TEXT, new SpannableString(text))
                .putExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, true);
    }

    private static void assertNoSelectionTasks(String links) throws Exception {
        JSONArray tasks = (JSONArray) EngineSmokeRunner.call("tasks_list");
        for (int i = 0; i < tasks.length(); i++) {
            String url = tasks.getJSONObject(i).optString("url");
            check(url.isEmpty() || !links.contains(url), "接收选中文字不得后台创建下载任务");
        }
    }

    private static void checkExtraction() {
        Intent standalone = new Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, new SpannableString(FIRST));
        check(FIRST.equals(SharedDownloadText.read(standalone).text), "SEND 应接受 CharSequence 文本");

        Intent multiple = multipleText();
        ClipData clip = ClipData.newPlainText("mirrored", FIRST);
        clip.addItem(new ClipData.Item(Uri.parse("content://fixture.invalid/unreadable")));
        clip.addItem(new ClipData.Item(THIRD));
        multiple.setClipData(clip);
        SharedDownloadText.Result combined = SharedDownloadText.read(multiple);
        check((FIRST + "\n" + SECOND + "\n" + THIRD).equals(combined.text), "多个 EXTRA_TEXT 与 ClipData 文本应保持先后顺序并跳过镜像重复");

        Intent uriOnly = new Intent(Intent.ACTION_SEND_MULTIPLE);
        uriOnly.setClipData(ClipData.newRawUri("opaque", Uri.parse("content://fixture.invalid/neither-open-nor-coerce")));
        check(!SharedDownloadText.read(uriOnly).hasContent(), "不得将分享 URI 隐式转成文本");
        check(!SharedDownloadText.read(new Intent(Intent.ACTION_VIEW).putExtra(Intent.EXTRA_TEXT, FIRST)).hasContent(),
                "额外文本只能来自 SEND 或 SEND_MULTIPLE");
        SharedDownloadText.Result large = SharedDownloadText.read(new Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, oversizedText()));
        check(large.text.isEmpty() && large.error != null && large.error.contains("分批"), "过长文本应整次拒绝并告知分批分享");
        ArrayList<CharSequence> items = new ArrayList<>();
        for (int i = 0; i < 33; i++) items.add(FIRST + i);
        SharedDownloadText.Result tooMany = SharedDownloadText.read(
                new Intent(Intent.ACTION_SEND_MULTIPLE).putCharSequenceArrayListExtra(Intent.EXTRA_TEXT, items));
        check(tooMany.text.isEmpty() && tooMany.error != null, "多于 32 段不应部分接收");

        String cloudShare = "通过网盘分享的文件：资料.zip\n链接: https://pan.baidu.com/s/1abcXYZ 提取码: abcd";
        check(cloudShare.equals(SharedDownloadText.read(
                new Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, cloudShare)).text),
                "SEND 应完整保留网盘提取码文案");
        check(cloudShare.equals(ClipboardLinks.payload(cloudShare)),
                "剪贴板网盘分享文案应完整保留提取码");
        check(FIRST.equals(ClipboardLinks.payload("普通分享 " + FIRST + " 看看")),
                "无提取码的普通剪贴板文本应仅提取链接");
        String magnet = "magnet:?dn=Sample&xt=urn:btih:0123456789abcdef0123456789abcdef01234567";
        check(magnet.equals(ClipboardLinks.extract("磁力 " + magnet)),
                "剪贴板应接受参数顺序非 xt 在前的磁力链");
        String wiki = "https://en.wikipedia.org/wiki/Rust_(programming_language)";
        check(wiki.equals(ClipboardLinks.extract("(" + wiki + ")。")),
                "剪贴板应保留 URL 中的平衡括号并仅去除外层括号与标点");
        check(PlatformDownloads.weiboPublicPost("https://weibo.cn/status/4189191225395228")
                && PlatformDownloads.weiboPublicPost("https://m.weibo.cn/detail/4189191225395228")
                && PlatformDownloads.weiboPublicPost("https://weibo.com/123456/AbCdEf123")
                && PlatformDownloads.weiboPublicPost("https://video.weibo.com/show?fid=1034:4912345678901234")
                && !PlatformDownloads.weiboPublicPost("https://weibo.com/login"),
                "微博公开贴路由白名单校验异常");
    }

    private static void checkPendingQueue() throws Exception {
        PendingIncoming pending = new PendingIncoming();
        pending.add(NativeEngine.args("clipboard", true, "text", "clip"));
        pending.add(NativeEngine.args("text", FIRST));
        pending.add(NativeEngine.args("taskId", "queued-task"));
        pending.add(NativeEngine.args("text", SECOND));
        check(pending.first().getBoolean("clipboard"), "bootstrap 首个事件应留在原字段");
        JSONArray tail = pending.afterFirst();
        check(tail.length() == 3 && FIRST.equals(tail.getJSONObject(0).getString("text"))
                && "queued-task".equals(tail.getJSONObject(1).getString("taskId"))
                && SECOND.equals(tail.getJSONObject(2).getString("text")), "bootstrap 续队列必须保持抵达顺序");
        check(FIRST.equals(pending.restorable().getString("text")), "恢复状态只保留一条可恢复分享，剪贴板事件不持久化");
        pending.clear();
        check(pending.first() == null && pending.afterFirst().length() == 0, "bootstrap 成功后不能重放旧分享");

        for (int i = 0; i < 24; i++) pending.add(NativeEngine.args("text", String.valueOf(i)));
        tail = pending.afterFirst();
        check("0".equals(pending.first().getString("text")) && "15".equals(tail.getJSONObject(14).getString("text"))
                && tail.length() == 16 && tail.getJSONObject(15).has("error"), "启动队列超限时应保留最早项目并提醒重试");
    }

    private static void checkActivity(Instrumentation test) throws Exception {
        Intent launch = multipleText().setClass(test.getTargetContext(), MainActivity.class)
                .setType("text/plain").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        MainActivity activity = (MainActivity) test.startActivitySync(launch);
        try {
            WebView web = activity.primaryWebView();
            check(web != null, "浏览器分享测试要求可用的 Android WebView");
            awaitText(test, web, FIRST + "\n" + SECOND);

            Intent warm = new Intent(Intent.ACTION_SEND_MULTIPLE).setClass(test.getTargetContext(), MainActivity.class)
                    .setType("text/plain").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ClipData clip = ClipData.newPlainText("plain text", THIRD);
            clip.addItem(new ClipData.Item(Uri.parse("content://fixture.invalid/ungranted-thumbnail")));
            warm.setClipData(clip);
            test.getTargetContext().startActivity(warm);
            awaitJs(test, web, "document.body.innerText.includes('1 次分享待处理')", "后续分享应等待当前草稿并显示提示");
            awaitText(test, web, FIRST + "\n" + SECOND);
            awaitJs(test, web, "(window.maobuBack(), true)", "无法关闭首个分享草稿");
            awaitText(test, web, THIRD);
            awaitJs(test, web, "(window.maobuBack(), true)", "无法关闭热启动分享页");
            awaitJs(test, web, "!document.querySelector('textarea')", "热启动分享页未关闭");

            Intent large = new Intent(Intent.ACTION_SEND).setClass(test.getTargetContext(), MainActivity.class)
                    .setType("text/plain").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra(Intent.EXTRA_TEXT, oversizedText());
            test.getTargetContext().startActivity(large);
            awaitJs(test, web, "!document.querySelector('textarea') && document.body.innerText.includes('分享文本过多')",
                    "超限分享应有提示且不打开含截断内容的新建下载页");
        } finally {
            test.runOnMainSync(activity::finish);
        }
    }

    private static Intent multipleText() {
        ArrayList<CharSequence> values = new ArrayList<>();
        values.add(new SpannableString(FIRST));
        values.add(SECOND);
        return new Intent(Intent.ACTION_SEND_MULTIPLE).putCharSequenceArrayListExtra(Intent.EXTRA_TEXT, values);
    }

    private static String oversizedText() {
        char[] chars = new char[65_537];
        Arrays.fill(chars, 'a');
        return new String(chars);
    }

    private static void awaitText(Instrumentation test, WebView web, String expected) throws Exception {
        awaitJs(test, web, "(function(){ var input = document.querySelector('textarea'); return !!input && input.value === "
                + JSONObject.quote(expected) + "; })()", "分享文本未按顺序进入新建下载");
    }

    private static void awaitJs(Instrumentation test, WebView web, String js, String message) throws Exception {
        long until = SystemClock.elapsedRealtime() + 8000;
        do {
            ArrayBlockingQueue<String> value = new ArrayBlockingQueue<>(1);
            test.runOnMainSync(() -> web.evaluateJavascript(js, value::offer));
            if ("true".equals(value.poll(1000, TimeUnit.MILLISECONDS))) return;
            SystemClock.sleep(70);
        } while (SystemClock.elapsedRealtime() < until);
        throw new AssertionError(message);
    }
}
