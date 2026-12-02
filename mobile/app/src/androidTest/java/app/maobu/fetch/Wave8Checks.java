package app.maobu.fetch;

import android.app.Instrumentation;
import android.app.Notification;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.media.MediaPlayer;
import android.os.Build;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import android.service.notification.StatusBarNotification;
import android.webkit.WebView;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.nio.file.Files;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import static app.maobu.fetch.EngineSmokeRunner.awaitFile;
import static app.maobu.fetch.EngineSmokeRunner.call;
import static app.maobu.fetch.EngineSmokeRunner.check;

/** Wave 8 real-device instrumentation checks: live FLV auto-remux, multi-track, native PiP, and completion notification actions. */
final class Wave8Checks {
    static void runLiveRemux(Instrumentation test, LoopbackMedia http, Bundle options, Bundle result) throws Exception {
        Context ctx = test.getTargetContext();
        File dlDir = new File(ctx.getFilesDir(), "downloads");
        File srcFlv = new File(dlDir, options.getString("flvName", "wave8-h264.flv")).getCanonicalFile();
        check(srcFlv.isFile() && srcFlv.length() > 1024, "缺少直播 FLV 测试样本：" + srcFlv.getAbsolutePath());

        byte[] validFlv = Files.readAllBytes(srcFlv.toPath());
        http.serve("/wave8-live-ok.flv", validFlv);
        byte[] unsupportedFlv = buildUnsupportedCodecFlv();
        http.serve("/wave8-live-bad.flv", unsupportedFlv);

        call("settings_save", "live_remux_mp4", true);

        // 1. Valid H.264+AAC live FLV -> auto lossless remux to .mp4 on finish
        JSONObject okTask = (JSONObject) call("task_add", "url", http.url("/wave8-live-ok.flv"),
                "kind", "live-flv", "filename", "wave8直播录播.flv");
        File okOut = awaitFile(okTask.getString("id"));
        check(okOut.isFile() && okOut.length() > 100_000, "自动转封装 MP4 产物无效：" + okOut);
        check(okOut.getName().toLowerCase(java.util.Locale.ROOT).endsWith(".mp4"),
                "完录后文件名未自动切换为 .mp4：" + okOut.getName());
        byte[] hdr = Files.readAllBytes(okOut.toPath());
        check(hdr.length > 12 && hdr[4] == 'f' && hdr[5] == 't' && hdr[6] == 'y' && hdr[7] == 'p',
                "自动转封装产物缺少有效 MP4 ftyp 头");

        // Save copy into app downloads so wave8_media verifies direct NativeMediaPlayer playback of this exact remuxed MP4
        File playCopy = new File(dlDir, "wave8-auto-remuxed.mp4");
        Files.write(playCopy.toPath(), hdr);
        call("task_remove", "id", okTask.getString("id"), "deleteFiles", true);

        // 2. Unsupported codec FLV -> fallback preserves original .flv safely without data loss
        JSONObject badTask = (JSONObject) call("task_add", "url", http.url("/wave8-live-bad.flv"),
                "kind", "live-flv", "filename", "wave8保底录播.flv");
        File badOut = awaitFile(badTask.getString("id"));
        check(badOut.isFile() && badOut.length() == unsupportedFlv.length,
                "转封失败保底 FLV 字节长度不符：" + badOut.length() + " vs " + unsupportedFlv.length);
        check(badOut.getName().toLowerCase(java.util.Locale.ROOT).endsWith(".flv"),
                "转封失败未保留 .flv 后缀：" + badOut.getName());
        byte[] badBytes = Files.readAllBytes(badOut.toPath());
        check(badBytes.length > 9 && badBytes[0] == 'F' && badBytes[1] == 'L' && badBytes[2] == 'V',
                "保底文件缺少 FLV 头");
        call("task_remove", "id", badTask.getString("id"), "deleteFiles", true);

        result.putString("remuxedName", okOut.getName());
        result.putLong("remuxedBytes", hdr.length);
        result.putString("fallbackName", badOut.getName());
        result.putLong("fallbackBytes", badBytes.length);
        result.putString("result", "Live FLV auto-remux verified: valid FLV -> " + okOut.getName()
                + " (" + hdr.length + " B, ftyp OK); unsupported FLV fallback preserved "
                + badOut.getName() + " (" + badBytes.length + " B)");
    }

    static void runMediaExtras(Instrumentation test, Bundle options, Bundle result) throws Exception {
        Context ctx = test.getTargetContext();
        File dlDir = new File(ctx.getFilesDir(), "downloads");
        File remuxedMp4 = new File(dlDir, options.getString("remuxedName", "wave8-auto-remuxed.mp4")).getCanonicalFile();
        File dualAudio = new File(dlDir, options.getString("dualAudioName", "wave8-dual-audio.mp4")).getCanonicalFile();
        check(remuxedMp4.isFile() && remuxedMp4.length() > 1024, "缺少自动转封 MP4：" + remuxedMp4);
        check(dualAudio.isFile() && dualAudio.length() > 1024, "缺少双音轨测试文件：" + dualAudio);

        // 1. Multi-audio-track detection & switching via NativePlayerExtras (real Android MediaPlayer)
        int trackCount;
        String firstLang, secondLang;
        int switchedIndex;
        try (ParcelFileDescriptor fd = ParcelFileDescriptor.open(dualAudio, ParcelFileDescriptor.MODE_READ_ONLY)) {
            MediaPlayer mp = new MediaPlayer();
            try {
                mp.setDataSource(fd.getFileDescriptor());
                mp.prepare();
                JSONArray tracks = NativePlayerExtras.listTracks(mp);
                trackCount = tracks.length();
                check(trackCount >= 2, "双音轨 MP4 未识别出 2 条音轨，实际：" + tracks);
                JSONObject t0 = tracks.getJSONObject(0);
                JSONObject t1 = tracks.getJSONObject(1);
                firstLang = t0.optString("language");
                secondLang = t1.optString("language");
                int targetIdx = t0.optBoolean("selected") ? t1.getInt("index") : t0.getInt("index");
                JSONObject switched = NativePlayerExtras.selectTrack(mp, targetIdx);
                check(switched.optBoolean("ok"), "切换音轨失败：" + switched);
                JSONArray after = switched.getJSONArray("tracks");
                boolean targetSelected = false;
                for (int i = 0; i < after.length(); i++) {
                    JSONObject item = after.getJSONObject(i);
                    if (item.getInt("index") == targetIdx && item.optBoolean("selected")) targetSelected = true;
                }
                check(targetSelected, "切换后目标音轨未呈选中态：" + after);
                switchedIndex = targetIdx;
            } finally {
                mp.release();
            }
        }

        // 2. Completion notification quick actions ("打开" & "分享")
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        String testTaskId = "wave8-notif-" + (System.currentTimeMillis() % 100000);
        TransferNotices.post(ctx, new JSONObject()
                .put("id", testTaskId).put("kind", "completed")
                .put("title", "下载完成").put("body", "wave8-auto-remuxed.mp4"));
        SystemClock.sleep(400);
        int actionCount = 0;
        StringBuilder actionTitles = new StringBuilder();
        for (StatusBarNotification sbn : nm.getActiveNotifications()) {
            if (testTaskId.equals(sbn.getTag())) {
                Notification.Action[] acts = sbn.getNotification().actions;
                if (acts != null) {
                    actionCount = acts.length;
                    for (Notification.Action a : acts) {
                        if (actionTitles.length() > 0) actionTitles.append(",");
                        actionTitles.append(a.title);
                    }
                }
            }
        }
        nm.cancel(testTaskId, TransferNotices.RESULT_NOTICE);
        check(actionCount == 2 && actionTitles.toString().contains("打开") && actionTitles.toString().contains("分享"),
                "完成通知快捷按钮不完整：count=" + actionCount + " titles=" + actionTitles);

        // 3. Direct hardware playback of auto-remuxed MP4 + Native PiP (including extreme ratio clamping protection)
        Intent launch = new Intent(ctx, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        MainActivity activity = (MainActivity) test.startActivitySync(launch);
        try {
            awaitWebReady(test, activity);
            JSONObject loadArgs = new JSONObject().put("volumePct", 100).put("rate", 1.0).put("fit", "contain");
            activity.nativePlayer.load(-1, remuxedMp4, loadArgs);
            JSONObject ready = null;
            long deadline = SystemClock.elapsedRealtime() + 10_000;
            while (SystemClock.elapsedRealtime() < deadline) {
                JSONObject snap = readState(test, activity);
                if (!snap.isNull("error") && !snap.optString("error").isEmpty()) {
                    check(false, "自动转封 MP4 硬解播放失败：" + snap.optString("error"));
                }
                if (snap.optInt("width") > 0 && snap.optInt("height") > 0
                        && snap.optInt("durationMs") > 0 && snap.optBoolean("playing")) {
                    ready = snap;
                    break;
                }
                SystemClock.sleep(150);
            }
            check(ready != null, "自动转封 MP4 超时未就绪");
            int startMs = ready.optInt("currentMs");
            SystemClock.sleep(1000);
            int advMs = readState(test, activity).optInt("currentMs");
            check(advMs > startMs, "自动转封 MP4 进度未推进：" + startMs + "->" + advMs);

            // Extreme aspect ratio (10x1000 -> clamped to 0.42) must NOT crash Android enterPictureInPictureMode!
            AtomicBoolean pipOk = new AtomicBoolean(false);
            test.runOnMainSync(() -> pipOk.set(NativePlayerExtras.enterPip(activity, 10, 1000)));
            SystemClock.sleep(1000);
            AtomicBoolean inPip = new AtomicBoolean(false);
            test.runOnMainSync(() -> inPip.set(Build.VERSION.SDK_INT >= 26 && activity.isInPictureInPictureMode()));
            check(pipOk.get() && inPip.get(), "原生 PiP 进入失败或非法宽高比保护异常：pipOk=" + pipOk.get() + " inPip=" + inPip.get());

            result.putInt("remuxPlayWidth", ready.optInt("width"));
            result.putInt("remuxPlayHeight", ready.optInt("height"));
            result.putInt("remuxPlayAdvancedMs", advMs);
            result.putInt("dualAudioTrackCount", trackCount);
            result.putInt("switchedTrackIndex", switchedIndex);
            result.putString("notificationActions", actionTitles.toString());
            result.putBoolean("pipEnteredWithExtremeRatioClamp", inPip.get());
            result.putString("result", "Wave8 verified: auto-remuxed MP4 playback ("
                    + ready.optInt("width") + "x" + ready.optInt("height") + ", adv=" + advMs + "ms), "
                    + "multi-audio tracks=" + trackCount + " (" + firstLang + "/" + secondLang + ", switched->" + switchedIndex + "), "
                    + "PiP extreme-ratio clamp entered=" + inPip.get() + ", "
                    + "completion notification actions=[" + actionTitles + "]");
        } finally {
            test.runOnMainSync(() -> {
                if (activity.nativePlayer != null) activity.nativePlayer.release(-1);
                activity.finish();
            });
        }
    }

    private static byte[] buildUnsupportedCodecFlv() {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(new byte[]{'F', 'L', 'V', 1, 1, 0, 0, 0, 9, 0, 0, 0, 0}, 0, 13);
        // Video tag (type=9) with Sorenson H.263 (codecId=2, keyframe=1 -> 0x12) so flv_frames sees media but flv_remux rejects codec
        byte[] payload = new byte[]{0x12, 0x00, 0x00, 0x00, 0x00, 0x55, 0x66, 0x77, 0x01, 0x02};
        int n = payload.length;
        out.write(9);
        out.write((n >> 16) & 0xff); out.write((n >> 8) & 0xff); out.write(n & 0xff);
        out.write(0); out.write(0); out.write(0); out.write(0);
        out.write(0); out.write(0); out.write(0);
        out.write(payload, 0, n);
        int prev = 11 + n;
        out.write((prev >> 24) & 0xff); out.write((prev >> 16) & 0xff); out.write((prev >> 8) & 0xff); out.write(prev & 0xff);
        return out.toByteArray();
    }

    private static JSONObject readState(Instrumentation test, MainActivity activity) {
        AtomicReference<JSONObject> ref = new AtomicReference<>(new JSONObject());
        test.runOnMainSync(() -> ref.set(activity.nativePlayerState()));
        return ref.get();
    }

    private static void awaitWebReady(Instrumentation test, MainActivity activity) {
        long deadline = SystemClock.elapsedRealtime() + 8000;
        while (SystemClock.elapsedRealtime() < deadline) {
            AtomicBoolean ok = new AtomicBoolean(false);
            test.runOnMainSync(() -> {
                WebView web = activity.primaryWebView();
                ok.set(web != null && web.getHeight() > 0 && activity.nativePlayer != null);
            });
            if (ok.get()) return;
            SystemClock.sleep(150);
        }
    }
}
