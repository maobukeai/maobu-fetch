package app.maobu.fetch;

import android.app.Instrumentation;
import android.content.Intent;
import android.graphics.Rect;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.inspector.WindowInspector;
import android.webkit.CookieManager;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.TextView;
import java.io.File;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Predicate;
import org.json.JSONArray;
import org.json.JSONObject;

/** The official-page action sends a user-selected browser attachment through MobileCommands. */
final class CloudWebDownloadCheck {
    static void verifyLanzouResponsePolicy(LoopbackMedia loopback, Bundle report) throws Exception {
        byte[] body = html("需要重新打开分享页");
        String response = "/lanzou-expired.html";
        loopback.serve(response, body);
        String url = loopback.url(response);
        String blocked = ((JSONObject)EngineSmokeRunner.call("task_add", "source", "lanzou", "url", url,
                "filename", "expired-attachment.zip")).getString("id");
        try {
            try {
                EngineSmokeRunner.awaitFile(blocked);
                throw new AssertionError("蓝奏云验证网页被发布为 ZIP");
            } catch (AssertionError rejected) {
                EngineSmokeRunner.check(rejected.getMessage().contains("蓝奏云返回了网页"),
                        "蓝奏云任务没有拒绝 HTML 响应：" + rejected.getMessage());
            }
        } finally { EngineSmokeRunner.call("task_remove", "id", blocked, "deleteFiles", true); }

        String allowed = ((JSONObject)EngineSmokeRunner.call("task_add", "source", "lanzou", "url", url,
                "filename", "shared-page.html")).getString("id");
        try {
            File saved = EngineSmokeRunner.awaitFile(allowed);
            EngineSmokeRunner.check(Arrays.equals(body, Files.readAllBytes(saved.toPath())), "真实 HTML 附件未正常保留");
        } finally { EngineSmokeRunner.call("task_remove", "id", allowed, "deleteFiles", true); }
        report.putString("result", "Lanzou replay HTML rejected for ZIP and preserved for explicit HTML attachment");
    }

    static void verifyLanzouPublisher(Instrumentation test, Bundle report) throws Exception {
        // The publisher links both copies in https://github.com/25H/MayeNano/blob/main/README.md.
        String page = "https://wwaom.lanzoub.com/idOcH3j2wf1i";
        String name = "ToMayeNano.zip";
        String expected = "d2274555115d9edd97a5b58e3737b33461558675776e70ec77a8aaacd1438c99";
        Intent intent = new Intent(test.getTargetContext(), MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        MainActivity activity = (MainActivity)test.startActivitySync(intent);
        boolean requested = false;
        try {
            TransferRuntime.init(activity);
            EngineSmokeRunner.check(findTask(name) == null, "该公开样本已存在于测试队列");
            JSONObject request = NativeEngine.args("url", page);
            test.runOnMainSync(() -> new MobileCommands(activity).submit(802, "resolve_page", request));
            WebView browser = (WebView)find(test, v -> v instanceof WebView && page.equals(((WebView)v).getUrl()));
            clickPublisherLink(test, browser, false);
            clickPublisherLink(test, browser, true);
            report.putString("page", "已在蓝奏云官方公开页面选择下载");
            String downloadLabel = AndroidUiLanguage.resources(activity).getString(R.string.web_download);
            Button confirm = (Button)find(test, v -> v instanceof Button
                    && (downloadLabel.contentEquals(((Button)v).getText()) || "下载".contentEquals(((Button)v).getText())));
            find(test, v -> v instanceof TextView && name.contentEquals(((TextView)v).getText()));
            EngineSmokeRunner.check(findTask(name) == null, "用户确认前已创建下载任务");
            requested = true;
            test.runOnMainSync(confirm::performClick);
            JSONObject task = awaitTask(name);
            File saved = EngineSmokeRunner.awaitFile(task.getString("id"));
            String actual = PublicPostChecks.digest(saved);
            EngineSmokeRunner.check(saved.length() == 178_487 && expected.equals(actual), "分享成品与 GitHub 原件不一致");
            report.putLong("bytes", saved.length());
            report.putString("sha256", actual);
            report.putString("result", "Lanzou public attachment matches the publisher's GitHub original");
        } finally {
            JSONObject task = requested ? findTask(name) : null;
            if (task != null) EngineSmokeRunner.call("task_remove", "id", task.getString("id"), "deleteFiles", true);
            test.runOnMainSync(activity::finish);
        }
    }

    private static void clickPublisherLink(Instrumentation test, WebView browser, boolean downloadPage) throws Exception {
        String locate = """
                (() => {
                    const second = %s;
                    const share = location.pathname.replace(/\\/$/,'') === '/idOcH3j2wf1i';
                    if (location.hostname !== 'wwaom.lanzoub.com' || (second ? share : !share)) return null;
                    const label = '下载(174.4K)';
                    const text = el => String(el.value || el.textContent || '').replace(/\\s/g,'');
                    const link = second && document.body && document.body.innerText.includes('ToMayeNano.zip')
                        ? [...document.body.querySelectorAll('*')].reverse().find(el => text(el) === label && el.getClientRects().length)
                        : document.getElementById('ddown');
                    if (!link || text(link) !== label) return null;
                    const r = link.getBoundingClientRect();
                    const vv = window.visualViewport;
                    const vw = vv ? vv.width : innerWidth;
                    const vh = vv ? vv.height : innerHeight;
                    const ox = vv ? vv.offsetLeft : 0;
                    const oy = vv ? vv.offsetTop : 0;
                    if (!r.width || !r.height || !vw || !vh) return null;
                    if (r.top < oy || r.bottom > oy + vh || r.left < ox || r.right > ox + vw) {
                        link.scrollIntoView({ block: 'center', inline: 'center' });
                        return null;
                    }
                    const cx = r.left + r.width / 2;
                    const cy = r.top + r.height / 2;
                    const hit = document.elementFromPoint(cx, cy);
                    if (!hit || !link.contains(hit)) return null;
                    return [(cx - ox) / vw, (cy - oy) / vh];
                })()
                """.formatted(downloadPage);
        long deadline = SystemClock.uptimeMillis() + 16000;
        do {
            CompletableFuture<String> geometry = new CompletableFuture<>();
            test.runOnMainSync(() -> browser.evaluateJavascript(locate, geometry::complete));
            String value = geometry.get(2, TimeUnit.SECONDS);
            if (value != null && value.startsWith("[")) {
                JSONArray center = new JSONArray(value);
                double x = center.getDouble(0), y = center.getDouble(1);
                if (tapRatio(test, browser, x, y)) return;
            }
            SystemClock.sleep(200);
        } while (SystemClock.uptimeMillis() < deadline);
        String message = downloadPage ? "蓝奏云下载中间页未显示公开下载按钮" : "蓝奏云分享页未显示公开下载按钮";
        CompletableFuture<String> pageState = new CompletableFuture<>();
        test.runOnMainSync(() -> browser.evaluateJavascript("""
                ({share:location.pathname === '/idOcH3j2wf1i', publisher: location.hostname === 'wwaom.lanzoub.com',
                name: Boolean(document.body && document.body.innerText.includes('ToMayeNano.zip')),
                label: Boolean(document.body && document.body.innerText.replace(/\\s/g,'').includes('下载(174.4K)'))})
                """, pageState::complete));
        throw new AssertionError(message + " " + pageState.get(2, TimeUnit.SECONDS));
    }

    static void run(Instrumentation test, LoopbackMedia outer, Bundle report) throws Exception {
        String name = "cloud-web-" + UUID.randomUUID() + ".bin";
        String page = outer.url("/share.html");
        String cookieName = "maobu_web_" + UUID.randomUUID().toString().replace("-", "");
        AtomicInteger firstHop = new AtomicInteger(), secondHop = new AtomicInteger();
        CountDownLatch frameRead = new CountDownLatch(1);
        try (LoopbackMedia frame = new LoopbackMedia(); LoopbackMedia cdn = new LoopbackMedia()) {
            String iframe = frame.url("/frame.html").replace("127.0.0.1", "localhost");
            String attachment = cdn.url("/attachment");
            CookieManager jar = CookieManager.getInstance();
            jar.setCookie(iframe, cookieName + "=page; Path=/");
            jar.setCookie(attachment, cookieName + "=file; Path=/attachment");
            outer.serve("/share.html", html(
                    "<iframe title='download' onload='window.fixtureReady=true' style='display:block;width:100%;height:140px;border:0' src='"
                            + iframe + "'></iframe>"));
            frame.serve("/frame.html", (range, authorization, cookie, output) -> {
                write(output, "200 OK", "Content-Type: text/html; charset=UTF-8\r\n",
                        html("<style>html,body{margin:0;width:100%;height:100%}</style>"
                                + "<a href='/start' target='_blank' style='display:flex;align-items:center;justify-content:center;width:100%;height:100%;box-sizing:border-box;padding:24px'>下载附件</a>"));
                frameRead.countDown();
            });
            frame.serve("/start", (range, authorization, cookie, output) -> {
                firstHop.incrementAndGet();
                write(output, "302 Found", "Location: " + outer.url("/redirect") + "\r\n", new byte[0]);
            });
            outer.serve("/redirect", (range, authorization, cookie, output) -> {
                secondHop.incrementAndGet();
                write(output, "302 Found", "Location: " + attachment + "\r\n", new byte[0]);
            });
            cdn.serve("/attachment", (range, authorization, cookie, output) -> {
                if (cookie == null || !cookie.contains(cookieName + "=file") || cookie.contains(cookieName + "=page")) {
                    write(output, "403 Forbidden", "Content-Type: text/html; charset=UTF-8\r\n", html("需要文件访问权限"));
                    return;
                }
                write(output, "200 OK",
                    "Content-Type: application/octet-stream\r\nContent-Disposition: attachment; filename=\"" + name + "\"\r\n",
                    LoopbackMedia.FILE);
            });

            Intent intent = new Intent(test.getTargetContext(), MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            MainActivity activity = (MainActivity)test.startActivitySync(intent);
            try {
                TransferRuntime.init(activity);
                JSONObject request = NativeEngine.args("url", page);
                test.runOnMainSync(() -> new MobileCommands(activity).submit(801, "resolve_page", request));
                WebView browser = (WebView)find(test, v -> v instanceof WebView && page.equals(((WebView)v).getUrl()));
                EngineSmokeRunner.check(frameRead.await(10, TimeUnit.SECONDS), "分享页没有加载跨域 iframe");
                awaitFrame(test, browser);
                clickFrameLink(test, browser, firstHop);
                String downloadLabel = AndroidUiLanguage.resources(activity).getString(R.string.web_download);
                Button confirm = (Button)find(test, v -> v instanceof Button
                        && (downloadLabel.contentEquals(((Button)v).getText()) || "下载".contentEquals(((Button)v).getText())));
                EngineSmokeRunner.check(findTask(name) == null, "用户确认前已创建下载任务");
                test.runOnMainSync(confirm::performClick);
                JSONObject task = awaitTask(name);
                File saved = EngineSmokeRunner.awaitFile(task.getString("id"));
                EngineSmokeRunner.check(firstHop.get() > 0 && secondHop.get() > 0, "下载没有经过两个公开跳转");
                EngineSmokeRunner.check(task.getString("url").equals(attachment), "入队任务未使用最终附件地址");
                EngineSmokeRunner.check(Arrays.equals(Files.readAllBytes(saved.toPath()), LoopbackMedia.FILE), "原始附件字节不一致");
                report.putLong("bytes", saved.length());
                report.putString("sha256", PublicPostChecks.digest(saved));
                report.putString("result", "Cross-origin iframe, two redirects, consent and native attachment download with the target Cookie verified");
            } finally {
                JSONObject task = findTask(name);
                if (task != null) EngineSmokeRunner.call("task_remove", "id", task.getString("id"), "deleteFiles", true);
                jar.setCookie(iframe, cookieName + "=; Max-Age=0; Path=/");
                jar.setCookie(attachment, cookieName + "=; Max-Age=0; Path=/attachment");
                test.runOnMainSync(activity::finish);
            }
        }
    }

    private static byte[] html(String content) {
        return ("<!doctype html><meta charset='UTF-8'><meta name='viewport' content='width=device-width,initial-scale=1'>" + content)
                .getBytes(StandardCharsets.UTF_8);
    }

    private static void write(OutputStream output, String status, String headers, byte[] bytes) throws java.io.IOException {
        output.write(("HTTP/1.1 " + status + "\r\n" + headers + "Content-Length: " + bytes.length +
                "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
        output.write(bytes);
    }

    private static void clickFrameLink(Instrumentation test, WebView browser, AtomicInteger firstHop) throws Exception {
        String locate = """
                (() => {
                    const frame = document.querySelector('iframe[title="download"]');
                    if (!frame) return null;
                    const r = frame.getBoundingClientRect();
                    const vv = window.visualViewport;
                    const vw = vv ? vv.width : innerWidth;
                    const vh = vv ? vv.height : innerHeight;
                    const ox = vv ? vv.offsetLeft : 0;
                    const oy = vv ? vv.offsetTop : 0;
                    if (!r.width || !r.height || !vw || !vh) return null;
                    if (r.top < oy || r.bottom > oy + vh || r.left < ox || r.right > ox + vw) {
                        frame.scrollIntoView({ block: 'center', inline: 'center' });
                        return null;
                    }
                    const cx = r.left + r.width / 2;
                    const cy = r.top + r.height / 2;
                    const hit = document.elementFromPoint(cx, cy);
                    if (!hit || (hit !== frame && !frame.contains(hit))) return null;
                    return [(cx - ox) / vw, (cy - oy) / vh];
                })()
                """;
        long deadline = SystemClock.uptimeMillis() + 10000;
        String lastGeometry = "null";
        do {
            if (firstHop.get() > 0) return;
            CompletableFuture<String> geometry = new CompletableFuture<>();
            test.runOnMainSync(() -> browser.evaluateJavascript(locate, geometry::complete));
            String value = geometry.get(2, TimeUnit.SECONDS);
            lastGeometry = String.valueOf(value);
            if (value != null && value.startsWith("[")) {
                JSONArray center = new JSONArray(value);
                if (tapRatio(test, browser, center.getDouble(0), center.getDouble(1))) {
                    long tapDeadline = SystemClock.uptimeMillis() + 800;
                    while (SystemClock.uptimeMillis() < tapDeadline) {
                        if (firstHop.get() > 0) return;
                        SystemClock.sleep(50);
                    }
                }
            } else {
                SystemClock.sleep(150);
            }
        } while (SystemClock.uptimeMillis() < deadline);
        throw new AssertionError("跨域 iframe 下载链接未能命中触发跳转 geometry=" + lastGeometry
                + " webView=" + browser.getWidth() + "x" + browser.getHeight());
    }

    private static boolean tapRatio(Instrumentation test, WebView browser, double rx, double ry) {
        AtomicReference<float[]> coords = new AtomicReference<>();
        test.runOnMainSync(() -> {
            if (!browser.isAttachedToWindow() || browser.getWidth() <= 0 || browser.getHeight() <= 0) return;
            browser.requestFocus();
            browser.requestRectangleOnScreen(new Rect(0, 0, browser.getWidth(), browser.getHeight()), true);
            float w = browser.getWidth();
            float h = browser.getHeight();
            float x = Math.max(1f, Math.min(w - 1f, (float)(rx * w)));
            float y = Math.max(1f, Math.min(h - 1f, (float)(ry * h)));
            coords.set(new float[]{x, y});
        });
        float[] point = coords.get();
        if (point == null) return false;
        tap(test, browser, point[0], point[1]);
        return true;
    }

    private static void tap(Instrumentation test, WebView browser, float x, float y) {
        long downTime = SystemClock.uptimeMillis();
        test.runOnMainSync(() -> {
            MotionEvent down = MotionEvent.obtain(downTime, downTime, MotionEvent.ACTION_DOWN, x, y, 0);
            down.setSource(InputDevice.SOURCE_TOUCHSCREEN);
            try { browser.dispatchTouchEvent(down); }
            finally { down.recycle(); }
        });
        SystemClock.sleep(40);
        test.runOnMainSync(() -> {
            long upTime = Math.max(downTime + 1, SystemClock.uptimeMillis());
            MotionEvent up = MotionEvent.obtain(downTime, upTime, MotionEvent.ACTION_UP, x, y, 0);
            up.setSource(InputDevice.SOURCE_TOUCHSCREEN);
            try { browser.dispatchTouchEvent(up); }
            finally { up.recycle(); }
        });
    }

    private static void awaitFrame(Instrumentation test, WebView browser) throws Exception {
        long deadline = SystemClock.uptimeMillis() + 5000;
        do {
            CompletableFuture<String> ready = new CompletableFuture<>();
            test.runOnMainSync(() -> browser.evaluateJavascript("window.fixtureReady === true", ready::complete));
            if ("true".equals(ready.get(2, TimeUnit.SECONDS))) return;
            SystemClock.sleep(80);
        } while (SystemClock.uptimeMillis() < deadline);
        throw new AssertionError("跨域 iframe 未完成加载");
    }

    private static View find(Instrumentation test, Predicate<View> matches) {
        long deadline = SystemClock.uptimeMillis() + 12000;
        AtomicReference<View> found = new AtomicReference<>();
        do {
            test.runOnMainSync(() -> {
                for (View window : WindowInspector.getGlobalWindowViews()) {
                    View match = findIn(window, matches);
                    if (match != null) { found.set(match); break; }
                }
            });
            if (found.get() != null) return found.get();
            SystemClock.sleep(80);
        } while (SystemClock.uptimeMillis() < deadline);
        throw new AssertionError("分享网页或下载确认未显示");
    }

    private static View findIn(View view, Predicate<View> matches) {
        if (matches.test(view)) return view;
        if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup)view;
            for (int i = 0; i < group.getChildCount(); i++) {
                View child = findIn(group.getChildAt(i), matches);
                if (child != null) return child;
            }
        }
        return null;
    }

    private static JSONObject findTask(String name) throws Exception {
        JSONArray tasks = (JSONArray)EngineSmokeRunner.call("tasks_list");
        for (int i = 0; i < tasks.length(); i++) {
            JSONObject task = tasks.getJSONObject(i);
            if (name.equals(task.optString("file_name"))) return task;
        }
        return null;
    }

    private static JSONObject awaitTask(String name) throws Exception {
        long deadline = SystemClock.uptimeMillis() + 10000;
        do {
            JSONObject task = findTask(name);
            if (task != null) return task;
            SystemClock.sleep(100);
        } while (SystemClock.uptimeMillis() < deadline);
        throw new AssertionError("确认后没有创建下载任务");
    }
}
