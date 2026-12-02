package app.maobu.fetch;

import android.app.Instrumentation;
import android.os.SystemClock;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.json.JSONObject;
import org.json.JSONTokener;

import static app.maobu.fetch.EngineSmokeRunner.check;

/** Measures the native playback clock after a rate request from the Android WebView bridge. */
final class PlaybackRateChecks {
    private static final int REQUEST_ID = 731020;

    private PlaybackRateChecks() {}

    static double verify(Instrumentation test, MainActivity activity) throws Exception {
        JSONObject rapid = request(test, activity, "native_player_set_rate", NativeEngine.args("rate", 3));
        check(rapid.optBoolean("ok") && rapid.optDouble("rate") == 3,
                "Android 应确认 H.264/AAC 的实际 3× 倍速：" + rapid);
        // Wait for the new audio clock and codec queue to settle after the rate change.
        SystemClock.sleep(500);
        JSONObject first = state(test, activity);
        int startMs = first.getInt("currentMs");
        check(first.getInt("durationMs") - startMs > 3700, "H.264/AAC 倍速测试样本剩余时长不足：" + first);
        long startTime = SystemClock.elapsedRealtime();
        SystemClock.sleep(1000);
        JSONObject second = state(test, activity);
        double measured = (second.getInt("currentMs") - startMs) / (double) (SystemClock.elapsedRealtime() - startTime);
        check(second.optBoolean("playing") && second.isNull("error") && second.optDouble("rate") == 3
                        && measured >= 2.40 && measured <= 3.60,
                "原生视频播放时钟应接近 3×，测量值=" + measured + "，状态=" + second);
        JSONArray tracks = request(test, activity, "native_player_tracks", new JSONObject()).getJSONArray("tracks");
        boolean audioSelected = false;
        for (int index = 0; index < tracks.length(); index++) {
            JSONObject track = tracks.getJSONObject(index);
            if ("audio".equals(track.optString("kind")) && track.optBoolean("selected")) audioSelected = true;
        }
        check(audioSelected, "3× 播放时应保持 AAC 音轨选中：" + tracks);

        activity.nativePlayer.pause(-1);
        test.waitForIdleSync();
        JSONObject slow = request(test, activity, "native_player_set_rate", NativeEngine.args("rate", 1.5));
        int pausedMs = state(test, activity).getInt("currentMs");
        SystemClock.sleep(180);
        JSONObject stillPaused = state(test, activity);
        check(slow.optBoolean("ok") && slow.optDouble("rate") == 1.5 && !stillPaused.optBoolean("playing")
                        && Math.abs(stillPaused.getInt("currentMs") - pausedMs) < 120,
                "暂停中改速应保留暂停与原播放位置：" + stillPaused);
        return measured;
    }

    private static JSONObject request(Instrumentation test, MainActivity activity, String name, JSONObject args) throws Exception {
        eval(test, activity, "(() => {"
                + "const id = " + REQUEST_ID + ";"
                + "const reply = window.maobuReply;"
                + "window.maobuTestRateReply = null;"
                + "window.maobuReply = (actualId, value) => {"
                + "if (actualId !== id) return reply(actualId, value);"
                + "window.maobuReply = reply; window.maobuTestRateReply = value;"
                + "}; window.Maobu.request(id, " + JSONObject.quote(name) + ", " + JSONObject.quote(args.toString()) + ");"
                + "})()");
        long deadline = SystemClock.elapsedRealtime() + 3000;
        while (SystemClock.elapsedRealtime() < deadline) {
            String value = eval(test, activity, "window.maobuTestRateReply");
            if (value != null && !"null".equals(value)) {
                JSONObject envelope = (JSONObject) new JSONTokener(value).nextValue();
                check(envelope.optBoolean("ok"), "Android 倍速命令失败：" + envelope);
                return envelope.getJSONObject("value");
            }
            SystemClock.sleep(40);
        }
        throw new AssertionError("Android 倍速命令未返回");
    }

    private static String eval(Instrumentation test, MainActivity activity, String script) throws InterruptedException {
        ArrayBlockingQueue<String> reply = new ArrayBlockingQueue<>(1);
        test.runOnMainSync(() -> activity.primaryWebView().evaluateJavascript(script, value -> reply.offer(value == null ? "null" : value)));
        return reply.poll(3, TimeUnit.SECONDS);
    }

    private static JSONObject state(Instrumentation test, MainActivity activity) {
        AtomicReference<JSONObject> value = new AtomicReference<>();
        test.runOnMainSync(() -> value.set(activity.nativePlayerState()));
        return value.get();
    }
}
