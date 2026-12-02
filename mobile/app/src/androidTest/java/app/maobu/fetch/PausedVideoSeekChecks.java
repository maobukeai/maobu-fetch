package app.maobu.fetch;

import android.app.Instrumentation;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Point;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Base64;
import android.view.TextureView;
import android.view.View;
import android.view.ViewGroup;
import java.io.InputStream;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONObject;

import static app.maobu.fetch.EngineSmokeRunner.check;

/** Checks the real completed-task player with a nine-second red, green, blue AVC fixture. */
final class PausedVideoSeekChecks {
    private static final int PAUSE = 731500;
    private static final int FIRST_SEEK = PAUSE + 1;
    private static final int BURST_FIRST = PAUSE + 2;
    private static final int BURST_LATEST = PAUSE + 3;
    private static final int COPY_FRAME = PAUSE + 4;
    private static final int SEEK_BEFORE_RESUME = PAUSE + 5;
    private static final int PLAY = PAUSE + 6;
    private static final int GREEN_MS = 4200;
    private static final int BLUE_MS = 7200;
    private static final int BEFORE_RESUME_MS = 5500;
    private static final int RESUMED_BLUE_MS = 6300;
    private static final int POSITION_TOLERANCE_MS = 250;

    private PausedVideoSeekChecks() {}

    static void run(Instrumentation test, LoopbackMedia http, Bundle options, Bundle report) throws Exception {
        Context context = test.getTargetContext();
        check(context.getPackageName().endsWith(".debug"), "暂停跳转测试只允许使用隔离的调试应用");
        String encoded = options.getString("paused_seek_mp4", "");
        check(!encoded.isEmpty() && encoded.length() <= 65_536,
                "需要 paused_seek_mp4 参数，内容为红、绿、蓝各三秒的紧凑 AVC MP4 Base64");
        byte[] fixture = Base64.decode(encoded, Base64.NO_WRAP);
        String name = "paused-video-seek-" + UUID.randomUUID() + ".mp4";
        http.serve("/" + name, fixture);
        TransferRuntime.init(context);
        JSONObject task = (JSONObject) EngineSmokeRunner.call("task_add", "url", http.url("/" + name), "filename", name);
        String id = task.getString("id");
        try {
            EngineSmokeRunner.awaitFile(id);
            MainActivity activity = (MainActivity) test.startActivitySync(new Intent(context, MainActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            try { verifyPlayback(new WebPlayer(test, activity), name, report); }
            finally { test.runOnMainSync(activity::finish); test.waitForIdleSync(); }
        } finally { EngineSmokeRunner.call("task_remove", "id", id, "deleteFiles", true); }
    }

    private static void verifyPlayback(WebPlayer web, String name, Bundle report) throws Exception {
        web.openTask(name);
        web.observeBridge();
        web.awaitFrame(0);
        web.evaluate(command(PAUSE, "native_player_pause", new JSONObject()));
        web.awaitReply(PAUSE);
        JSONObject paused = web.awaitPausedAt(-1);
        check(paused.optInt("durationMs") >= 8500 && paused.optInt("currentMs") < 3000,
                "应在红色画面暂停九秒测试视频：" + paused);
        web.evaluate("window.maobuSeekProbe.keepPaused = true");

        web.evaluate(seek(FIRST_SEEK, GREEN_MS));
        web.awaitReply(FIRST_SEEK);
        JSONObject green = web.awaitPausedAt(GREEN_MS);
        web.awaitFrame(1);

        web.evaluate(seek(BURST_FIRST, 1400) + ";" + seek(BURST_LATEST, BLUE_MS));
        web.awaitReply(BURST_LATEST);
        JSONObject blue = web.awaitPausedAt(BLUE_MS);
        web.awaitFrame(2);
        SystemClock.sleep(650);
        JSONObject settled = web.latestState();
        check(atPausedPosition(settled, BLUE_MS) && web.frameChannel() == 2
                        && "false".equals(web.evaluate("window.maobuSeekProbe.resumed")),
                "连续跳转后应保留最后一帧及暂停状态：" + settled);
        web.verifyCopiedFrame(2);
        JSONObject resumed = verifyResume(web);

        report.putInt("pausedSeekFirstMs", green.getInt("currentMs"));
        report.putInt("pausedSeekLatestMs", blue.getInt("currentMs"));
        report.putBoolean("pausedSeekCopiedBlueFrame", true);
        report.putInt("pausedSeekResumedMs", resumed.getInt("currentMs"));
        report.putString("result", "Paused display changed red to green to blue, copied the blue PNG, and showed moving video after resume");
    }

    private static JSONObject verifyResume(WebPlayer web) throws Exception {
        web.evaluate(seek(SEEK_BEFORE_RESUME, BEFORE_RESUME_MS));
        web.awaitReply(SEEK_BEFORE_RESUME);
        web.awaitPausedAt(BEFORE_RESUME_MS);
        web.awaitFrame(1);
        check("false".equals(web.evaluate("window.maobuSeekProbe.resumed")), "恢复播放前仍应保持暂停");
        web.evaluate("window.maobuSeekProbe.keepPaused = false;" + command(PLAY, "native_player_play", new JSONObject()));
        web.awaitReply(PLAY);
        return web.awaitResumedBlueFrame();
    }

    private static String seek(int request, int ms) throws Exception {
        return command(request, "native_player_seek", NativeEngine.args("ms", ms));
    }

    private static String command(int request, String name, JSONObject args) {
        return "window.Maobu.request(" + request + ", " + JSONObject.quote(name) + ", "
                + JSONObject.quote(args.toString()) + ")";
    }

    private static boolean atPausedPosition(JSONObject state, int ms) {
        return state != null && state.optBoolean("active") && !state.optBoolean("playing")
                && !state.optBoolean("seeking") && !state.optBoolean("buffering") && state.isNull("error")
                && (ms < 0 || Math.abs(state.optInt("currentMs", -1000) - ms) <= POSITION_TOLERANCE_MS);
    }

    private static TextureView findTexture(View view) {
        if (view instanceof TextureView texture) return texture;
        if (view instanceof ViewGroup group) {
            for (int index = 0; index < group.getChildCount(); index++) {
                TextureView texture = findTexture(group.getChildAt(index));
                if (texture != null) return texture;
            }
        }
        return null;
    }

    private static int dominantChannel(int pixel) {
        int red = Color.red(pixel), green = Color.green(pixel), blue = Color.blue(pixel);
        if (red > Math.max(green, blue) + 65) return 0;
        if (green > Math.max(red, blue) + 65) return 1;
        if (blue > Math.max(red, green) + 65) return 2;
        return -1;
    }

    private static final class WebPlayer {
        private final Instrumentation test;
        private final MainActivity activity;

        WebPlayer(Instrumentation test, MainActivity activity) {
            this.test = test;
            this.activity = activity;
        }

        void openTask(String name) throws Exception {
            check(activity.primaryWebView() != null, "暂停跳转测试要求可用的 Android WebView");
            String findPlayer = "Array.from(document.querySelectorAll('.taskRow')).find(function(row) {"
                    + " var title = row.querySelector('.taskTitle');"
                    + " return title && title.textContent === " + JSONObject.quote(name) + ";"
                    + " })";
            String button = "(function() { var row = " + findPlayer
                    + ";return row && row.querySelector('button[aria-label=\"播放媒体\"]'); })()";
            awaitJavascript("!!(" + button + ")", "已完成测试任务缺少播放入口");
            evaluate("(" + button + ").click()");
            awaitJavascript("!!document.querySelector('.mpOverlay.native-player-active')", "已完成测试任务未进入原生播放器");
        }

        void observeBridge() throws Exception {
            evaluate("(function() { var reply = window.maobuReply; var events = window.maobuEvents;"
                    + " var probe = window.maobuSeekProbe = { state:null,replies:{},keepPaused:false,resumed:false };"
                    + " window.maobuReply = function(id, value) {"
                    + " if (id >= " + PAUSE + " && id <= " + PLAY + ") probe.replies[id] = value;"
                    + " else reply.apply(this, arguments); };"
                    + " window.maobuEvents = function(batch) { batch.forEach(function(event) {"
                    + " if (event.name === 'native-player-state') { probe.state = event.payload;"
                    + " if (probe.keepPaused && event.payload.playing) probe.resumed = true; } });"
                    + " return events.apply(this, arguments); }; })()");
        }

        void awaitReply(int request) throws Exception {
            String expression = "window.maobuSeekProbe.replies[" + request + "]";
            awaitJavascript("!!(" + expression + ")", "Android 原生播放器命令未回执：" + request);
            JSONObject envelope = new JSONObject(evaluate(expression));
            Object value = envelope.opt("value");
            check(envelope.optBoolean("ok") && (Boolean.TRUE.equals(value)
                            || value instanceof JSONObject details && details.optBoolean("ok")),
                    "Android 原生播放器未确认命令：" + envelope);
        }

        JSONObject latestState() throws Exception {
            String state = evaluate("window.maobuSeekProbe.state");
            return state == null || "null".equals(state) ? null : new JSONObject(state);
        }

        JSONObject awaitPausedAt(int target) throws Exception {
            long deadline = SystemClock.elapsedRealtime() + 8000;
            JSONObject last;
            do {
                last = latestState();
                if (atPausedPosition(last, target)) return last;
                SystemClock.sleep(60);
            } while (SystemClock.elapsedRealtime() < deadline);
            throw new AssertionError("WebView 未收到正确的暂停位置，目标=" + target + "，状态=" + last);
        }

        JSONObject awaitResumedBlueFrame() throws Exception {
            long deadline = SystemClock.elapsedRealtime() + 8000;
            JSONObject last;
            int channel = -1;
            do {
                last = latestState();
                if (last != null && last.optBoolean("active") && last.optBoolean("playing")
                        && !last.optBoolean("seeking") && !last.optBoolean("buffering") && last.isNull("error")
                        && last.optInt("currentMs") >= RESUMED_BLUE_MS) {
                    channel = frameChannel();
                    if (channel == 2) return last;
                }
                SystemClock.sleep(60);
            } while (SystemClock.elapsedRealtime() < deadline);
            throw new AssertionError("恢复播放后，实际画面没有由绿色推进到蓝色，画面通道=" + channel + "，状态=" + last);
        }

        void awaitFrame(int channel) {
            long deadline = SystemClock.elapsedRealtime() + 8000;
            int last;
            do {
                last = frameChannel();
                if (last == channel) return;
                SystemClock.sleep(60);
            } while (SystemClock.elapsedRealtime() < deadline);
            throw new AssertionError("原生视频画面颜色未随跳转更新，预期通道=" + channel + "，实测=" + last);
        }

        int frameChannel() {
            AtomicReference<Point> sample = new AtomicReference<>();
            test.runOnMainSync(() -> {
                TextureView texture = findTexture(activity.findViewById(android.R.id.content));
                if (texture == null || !(texture.getParent() instanceof View stage) || !stage.isShown()) return;
                int[] position = new int[2];
                stage.getLocationOnScreen(position);
                sample.set(new Point(position[0] + stage.getWidth() / 2,
                        position[1] + stage.getHeight() / 2 - Math.min(stage.getWidth(), stage.getHeight()) / 10));
            });
            Point point = sample.get();
            if (point == null) return -1;
            Bitmap screen = test.getUiAutomation().takeScreenshot();
            if (screen == null) return -1;
            try {
                if (point.x < 0 || point.x >= screen.getWidth() || point.y < 0 || point.y >= screen.getHeight()) return -1;
                if (screen.getConfig() != Bitmap.Config.HARDWARE) return dominantChannel(screen.getPixel(point.x, point.y));
                Bitmap readable = screen.copy(Bitmap.Config.ARGB_8888, false);
                if (readable == null) return -1;
                try { return dominantChannel(readable.getPixel(point.x, point.y)); }
                finally { readable.recycle(); }
            } finally { screen.recycle(); }
        }

        void verifyCopiedFrame(int expectedChannel) throws Exception {
            ClipboardManager clipboard = activity.getSystemService(ClipboardManager.class);
            check(clipboard != null, "Android 系统剪贴板不可用");
            AtomicReference<ClipData> clip = new AtomicReference<>();
            test.runOnMainSync(() -> clip.set(clipboard.getPrimaryClip()));
            ClipData previous = clip.get();
            boolean touched = false;
            try {
                evaluate(command(COPY_FRAME, "native_player_copy_frame", new JSONObject()));
                awaitReply(COPY_FRAME);
                touched = true;
                test.runOnMainSync(() -> clip.set(clipboard.getPrimaryClip()));
                ClipData copied = clip.get();
                check(copied != null && copied.getItemCount() == 1 && copied.getDescription().hasMimeType("image/png"),
                        "复制已跳转的画面后，应取得系统剪贴板 PNG");
                Uri uri = copied.getItemAt(0).getUri();
                check(uri != null && (activity.getPackageName() + ".files").equals(uri.getAuthority())
                        && PlayerFrameClipboard.isFrameUri(uri), "剪贴板应指向本应用的画面提供方");
                try (InputStream input = activity.getContentResolver().openInputStream(uri)) {
                    Bitmap frame = input == null ? null : BitmapFactory.decodeStream(input);
                    check(frame != null, "剪贴板 PNG 无法读取");
                    try {
                        check(dominantChannel(frame.getPixel(frame.getWidth() / 2, frame.getHeight() / 2)) == expectedChannel,
                                "剪贴板 PNG 应符合最后一次跳转后的屏幕画面");
                    } finally { frame.recycle(); }
                }
            } finally {
                if (touched) test.runOnMainSync(() -> {
                    if (previous != null) clipboard.setPrimaryClip(previous);
                    else if (Build.VERSION.SDK_INT >= 28) clipboard.clearPrimaryClip();
                    else clipboard.setPrimaryClip(ClipData.newPlainText("", ""));
                });
            }
        }

        private void awaitJavascript(String expression, String failure) throws Exception {
            long deadline = SystemClock.elapsedRealtime() + 10_000;
            do {
                if ("true".equals(evaluate(expression))) return;
                SystemClock.sleep(80);
            } while (SystemClock.elapsedRealtime() < deadline);
            throw new AssertionError(failure);
        }

        String evaluate(String expression) throws InterruptedException {
            ArrayBlockingQueue<String> output = new ArrayBlockingQueue<>(1);
            test.runOnMainSync(() -> activity.primaryWebView().evaluateJavascript(expression, output::offer));
            return output.poll(1, TimeUnit.SECONDS);
        }
    }
}
