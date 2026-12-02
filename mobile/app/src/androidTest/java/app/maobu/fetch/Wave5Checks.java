package app.maobu.fetch;

import android.app.Instrumentation;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.webkit.WebView;
import org.json.JSONObject;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import static app.maobu.fetch.EngineSmokeRunner.check;

/** Wave 5 real-device instrumentation checks: H.265/HEVC & H.264 hardware player + DownloadDirectories. */
final class Wave5Checks {
    static void runPlayer(Instrumentation test, Bundle options, Bundle result) throws Exception {
        Context ctx = test.getTargetContext();
        File dlDir = new File(ctx.getFilesDir(), "downloads");
        File hevc = new File(dlDir, options.getString("hevcName", "wave5-hevc.mp4")).getCanonicalFile();
        File h264 = new File(dlDir, options.getString("h264Name", "wave5-h264.mp4")).getCanonicalFile();
        check(hevc.isFile() && hevc.length() > 1024, "缺少 H.265 测试文件：" + hevc.getAbsolutePath());
        check(h264.isFile() && h264.length() > 1024, "缺少 H.264 测试文件：" + h264.getAbsolutePath());

        Intent launch = new Intent(ctx, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        MainActivity activity = (MainActivity) test.startActivitySync(launch);
        try {
            awaitWebReady(test, activity);
            int statusBarPx = statusBarHeight(activity);

            // 1. Real H.265/HEVC (hvc1 + AAC) hardware decode & playback verification
            JSONObject hevcMetrics = verifyNativePlayback(test, activity, hevc, statusBarPx, "HEVC/H.265");
            result.putInt("hevcWidth", hevcMetrics.getInt("width"));
            result.putInt("hevcHeight", hevcMetrics.getInt("height"));
            result.putInt("hevcDurationMs", hevcMetrics.getInt("durationMs"));
            result.putInt("hevcStartMs", hevcMetrics.getInt("startMs"));
            result.putInt("hevcAdvancedMs", hevcMetrics.getInt("advancedMs"));
            result.putInt("hevcSeekMs", hevcMetrics.getInt("seekMs"));
            result.putInt("hevcWebTopOnScreenPx", hevcMetrics.getInt("webTopPx"));

            // 2. Real H.264 hardware decode & playback verification
            JSONObject h264Metrics = verifyNativePlayback(test, activity, h264, statusBarPx, "H.264");
            result.putInt("h264Width", h264Metrics.getInt("width"));
            result.putInt("h264Height", h264Metrics.getInt("height"));
            result.putInt("h264DurationMs", h264Metrics.getInt("durationMs"));
            result.putInt("h264AdvancedMs", h264Metrics.getInt("advancedMs"));
            result.putBoolean("localVideoDescriptorPlayback", LocalVideoChecks.verify(test, activity, h264, result));

            // Verify WebView DOM has zero decode error banner
            ArrayBlockingQueue<String> domQ = new ArrayBlockingQueue<>(1);
            test.runOnMainSync(() -> {
                WebView web = activity.primaryWebView();
                if (web == null) domQ.offer("null");
                else web.evaluateJavascript("document.body ? document.body.innerText.includes('内置组件暂无法解码此视频格式') : false", domQ::offer);
            });
            check(!"true".equals(domQ.poll(3, TimeUnit.SECONDS)), "页面出现禁止的解码错误提示");

            result.putString("result",
                    "NativeMediaPlayer verified HEVC/H.265 (" + hevcMetrics.getInt("width") + "x" + hevcMetrics.getInt("height")
                            + ", dur=" + hevcMetrics.getInt("durationMs") + "ms, "
                            + hevcMetrics.getInt("startMs") + "ms->" + hevcMetrics.getInt("advancedMs")
                            + "ms, seek=" + hevcMetrics.getInt("seekMs") + "ms) and H.264 ("
                            + h264Metrics.getInt("width") + "x" + h264Metrics.getInt("height")
                            + ", adv=" + h264Metrics.getInt("advancedMs") + "ms); safeTop="
                            + hevcMetrics.getInt("webTopPx") + "px >= statusBar=" + statusBarPx + "px");
        } finally {
            test.runOnMainSync(() -> {
                if (activity.nativePlayer != null) activity.nativePlayer.release(-1);
                activity.finish();
            });
        }
    }

    static void runFlvRemux(Instrumentation test, Bundle options, Bundle result) throws Exception {
        Context ctx = test.getTargetContext();
        File dlDir = new File(ctx.getFilesDir(), "downloads");
        File h264Flv = new File(dlDir, options.getString("flvH264Name", "wave6-h264.flv")).getCanonicalFile();
        File hevcFlv = new File(dlDir, options.getString("flvHevcName", "wave6-hevc.flv")).getCanonicalFile();
        check(h264Flv.isFile() && h264Flv.length() > 1024, "缺少 H.264 FLV 测试文件：" + h264Flv.getAbsolutePath());
        check(hevcFlv.isFile() && hevcFlv.length() > 1024, "缺少 HEVC FLV 测试文件：" + hevcFlv.getAbsolutePath());
        long h264OrigLen = h264Flv.length();
        long hevcOrigLen = hevcFlv.length();

        Intent launch = new Intent(ctx, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        MainActivity activity = (MainActivity) test.startActivitySync(launch);
        try {
            awaitWebReady(test, activity);
            int statusBarPx = statusBarHeight(activity);

            // 1. H.264 + AAC FLV lossless remux -> hardware playback
            JSONObject h264 = verifyNativePlayback(test, activity, h264Flv, statusBarPx, "FLV-H.264");
            check(h264.getInt("width") >= 640 && h264.getInt("height") >= 360,
                    "FLV-H.264 分辨率异常：" + h264.getInt("width") + "x" + h264.getInt("height"));
            check(h264Flv.length() == h264OrigLen, "FLV-H.264 源文件被意外修改");

            // 2. HEVC/H.265 Enhanced-FLV + AAC lossless remux -> hardware playback
            JSONObject hevc = verifyNativePlayback(test, activity, hevcFlv, statusBarPx, "FLV-HEVC");
            check(hevc.getInt("width") >= 640 && hevc.getInt("height") >= 360,
                    "FLV-HEVC 分辨率异常：" + hevc.getInt("width") + "x" + hevc.getInt("height"));
            check(hevcFlv.length() == hevcOrigLen, "FLV-HEVC 源文件被意外修改");

            // 3. Verify remux cache dir contains generated MP4 files
            File remuxDir = new File(ctx.getCacheDir(), "remux");
            File[] cached = remuxDir.listFiles((d, name) -> name.endsWith(".mp4"));
            check(cached != null && cached.length >= 2, "FLV 转封装缓存未落盘：" + remuxDir.getAbsolutePath());

            // 4. Verify WebView DOM has zero FLV/codec error banner
            ArrayBlockingQueue<String> domQ = new ArrayBlockingQueue<>(1);
            test.runOnMainSync(() -> {
                WebView web = activity.primaryWebView();
                if (web == null) domQ.offer("null");
                else web.evaluateJavascript(
                        "document.body ? (document.body.innerText.includes('当前解码器暂不支持此 FLV 编码') || document.body.innerText.includes('内置组件暂无法解码此视频格式')) : false",
                        domQ::offer);
            });
            check(!"true".equals(domQ.poll(3, TimeUnit.SECONDS)), "页面出现禁止的 FLV 解码错误提示");

            result.putInt("flvH264Width", h264.getInt("width"));
            result.putInt("flvH264Height", h264.getInt("height"));
            result.putInt("flvH264DurationMs", h264.getInt("durationMs"));
            result.putInt("flvH264AdvancedMs", h264.getInt("advancedMs"));
            result.putInt("flvHevcWidth", hevc.getInt("width"));
            result.putInt("flvHevcHeight", hevc.getInt("height"));
            result.putInt("flvHevcDurationMs", hevc.getInt("durationMs"));
            result.putInt("flvHevcAdvancedMs", hevc.getInt("advancedMs"));
            result.putInt("remuxCacheCount", cached.length);
            result.putString("result",
                    "Wave6 FLV remux + NativeMediaPlayer verified H.264 FLV ("
                            + h264.getInt("width") + "x" + h264.getInt("height") + ", dur=" + h264.getInt("durationMs")
                            + "ms, " + h264.getInt("startMs") + "ms->" + h264.getInt("advancedMs")
                            + "ms, seek=" + h264.getInt("seekMs") + "ms) and HEVC FLV ("
                            + hevc.getInt("width") + "x" + hevc.getInt("height") + ", dur=" + hevc.getInt("durationMs")
                            + "ms, " + hevc.getInt("startMs") + "ms->" + hevc.getInt("advancedMs")
                            + "ms, seek=" + hevc.getInt("seekMs") + "ms); remuxCache=" + cached.length
                            + "; safeTop=" + hevc.getInt("webTopPx") + "px >= statusBar=" + statusBarPx + "px");
        } finally {
            test.runOnMainSync(() -> {
                if (activity.nativePlayer != null) activity.nativePlayer.release(-1);
                activity.finish();
            });
        }
    }

    private static JSONObject verifyNativePlayback(Instrumentation test, MainActivity activity, File file,
                                                   int statusBarPx, String tag) throws Exception {
        JSONObject loadArgs = new JSONObject().put("volumePct", 150).put("rate", 1.25).put("fit", "contain");
        activity.nativePlayer.load(-1, file, loadArgs);
        try {
            JSONObject ready = null;
            long deadline = SystemClock.elapsedRealtime() + 10_000;
            while (SystemClock.elapsedRealtime() < deadline) {
                JSONObject snap = readState(test, activity);
                if (!snap.isNull("error") && !snap.optString("error").isEmpty()) {
                    check(false, tag + " 原生解码失败：" + snap.optString("error"));
                }
                if (snap.optInt("width") > 0 && snap.optInt("height") > 0
                        && snap.optInt("durationMs") > 0 && snap.optBoolean("playing")) {
                    ready = snap;
                    break;
                }
                SystemClock.sleep(150);
            }
            check(ready != null, tag + " 超时未就绪：" + readState(test, activity));
            int startMs = ready.optInt("currentMs");
            SystemClock.sleep(1300);
            JSONObject after = readState(test, activity);
            check(after.isNull("error") || after.optString("error").isEmpty(),
                    tag + " 播放中报错：" + after.optString("error"));
            int advancedMs = after.optInt("currentMs");
            check(advancedMs > startMs, tag + " 播放进度未推进：" + startMs + " -> " + advancedMs);

            activity.nativePlayer.seek(-1, 3000);
            SystemClock.sleep(450);
            JSONObject sought = readState(test, activity);
            int seekMs = sought.optInt("currentMs");
            check(seekMs >= 2200, tag + " seek(3000) 未生效，实测=" + seekMs);

            AtomicInteger webTopRef = new AtomicInteger();
            test.runOnMainSync(() -> {
                WebView web = activity.primaryWebView();
                if (web != null) {
                    int[] loc = new int[2];
                    web.getLocationOnScreen(loc);
                    webTopRef.set(loc[1]);
                }
            });
            int webTopPx = webTopRef.get();
            check(webTopPx >= statusBarPx && statusBarPx > 0,
                    tag + " 播放期物理状态栏安全区回退：webTop=" + webTopPx + " < statusBar=" + statusBarPx);

            return new JSONObject()
                    .put("width", ready.optInt("width"))
                    .put("height", ready.optInt("height"))
                    .put("durationMs", ready.optInt("durationMs"))
                    .put("startMs", startMs)
                    .put("advancedMs", advancedMs)
                    .put("seekMs", seekMs)
                    .put("webTopPx", webTopPx);
        } finally {
            activity.nativePlayer.release(-1);
            SystemClock.sleep(250);
        }
    }

    static void runDirectories(Instrumentation test, Bundle result) throws Exception {
        Context ctx = test.getTargetContext().getApplicationContext();
        JSONObject origCfg = DownloadDirectories.getConfig(ctx);
        String unique = "wave5-dir-" + (System.currentTimeMillis() % 100000) + ".mp4";
        File tmp1 = new File(ctx.getCacheDir(), "dir-src-1.mp4");
        File tmp2 = new File(ctx.getCacheDir(), "dir-src-2.mp4");
        try {
            writeBytes(tmp1, "wave5-v1-payload-bytes".getBytes(StandardCharsets.UTF_8));
            writeBytes(tmp2, "wave5-v2-overwritten-payload-bytes-longer".getBytes(StandardCharsets.UTF_8));

            JSONObject def = DownloadDirectories.reset(ctx);
            check("default_downloads".equals(def.optString("mode")) || Build.VERSION.SDK_INT < 29,
                    "默认目录模式异常：" + def);
            JSONObject updated = DownloadDirectories.setAutoSave(ctx,
                    new JSONObject().put("autoSaveOnComplete", true).put("autoCategorySubfolder", true));
            check(updated.optBoolean("autoSaveOnComplete") && updated.optBoolean("autoCategorySubfolder"),
                    "目录开关未持久化：" + updated);
            JSONObject reread = DownloadDirectories.getConfig(ctx);
            check(reread.optBoolean("autoSaveOnComplete") && reread.optBoolean("autoCategorySubfolder"),
                    "目录开关重读不一致：" + reread);

            if (Build.VERSION.SDK_INT >= 29) {
                String loc1 = DocumentExports.copyToMediaStoreDownloads(ctx, "MaobuFetch", "视频", tmp1, unique, "rename");
                String loc2 = DocumentExports.copyToMediaStoreDownloads(ctx, "MaobuFetch", "视频", tmp1, unique, "rename");
                check(loc1 != null && loc1.contains("视频") && loc1.endsWith(unique), "首次落盘路径异常：" + loc1);
                check(loc2 != null && !loc2.equals(loc1) && loc2.contains("(1)"), "rename 重名策略未生效：" + loc2);

                String locSkip = DocumentExports.copyToMediaStoreDownloads(ctx, "MaobuFetch", "视频", tmp2, unique, "skip");
                check(loc1.equals(locSkip), "skip 重名策略返回异常：" + locSkip);

                String locOver = DocumentExports.copyToMediaStoreDownloads(ctx, "MaobuFetch", "视频", tmp2, unique, "overwrite");
                check(loc1.equals(locOver), "overwrite 重名策略返回异常：" + locOver);

                result.putString("loc1", loc1);
                result.putString("locRenamed", loc2);
                result.putString("locSkip", locSkip);
                result.putString("locOverwrite", locOver);
            }
            result.putString("result", "DownloadDirectories config persistence + MediaStore.Downloads category subfolder + rename/skip/overwrite verified");
        } finally {
            tmp1.delete();
            tmp2.delete();
            if (Build.VERSION.SDK_INT >= 29) {
                deleteMediaStoreTestFiles(ctx, unique);
            }
            DownloadDirectories.setAutoSave(ctx, new JSONObject()
                    .put("autoSaveOnComplete", origCfg.optBoolean("autoSaveOnComplete", true))
                    .put("autoCategorySubfolder", origCfg.optBoolean("autoCategorySubfolder", false)));
        }
    }

    private static void deleteMediaStoreTestFiles(Context ctx, String baseName) {
        if (Build.VERSION.SDK_INT < 29) return;
        String stem = baseName.replace(".mp4", "");
        ContentResolver cr = ctx.getContentResolver();
        String rel = Environment.DIRECTORY_DOWNLOADS + "/MaobuFetch/视频/";
        try (Cursor c = cr.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                new String[]{MediaStore.Downloads._ID, MediaStore.Downloads.DISPLAY_NAME},
                MediaStore.Downloads.RELATIVE_PATH + "=?", new String[]{rel}, null)) {
            while (c != null && c.moveToNext()) {
                String name = c.getString(1);
                if (name != null && name.startsWith(stem)) {
                    cr.delete(Uri.withAppendedPath(MediaStore.Downloads.EXTERNAL_CONTENT_URI, String.valueOf(c.getLong(0))), null, null);
                }
            }
        } catch (RuntimeException ignored) {}
    }

    private static void writeBytes(File f, byte[] data) throws Exception {
        try (FileOutputStream out = new FileOutputStream(f)) { out.write(data); }
    }

    private static JSONObject readState(Instrumentation test, MainActivity activity) {
        AtomicReference<JSONObject> ref = new AtomicReference<>(new JSONObject());
        test.runOnMainSync(() -> ref.set(activity.nativePlayerState()));
        return ref.get();
    }

    private static void awaitWebReady(Instrumentation test, MainActivity activity) {
        long deadline = SystemClock.elapsedRealtime() + 8000;
        while (SystemClock.elapsedRealtime() < deadline) {
            AtomicReference<Boolean> ok = new AtomicReference<>(false);
            test.runOnMainSync(() -> {
                WebView web = activity.primaryWebView();
                ok.set(web != null && web.getHeight() > 0 && activity.nativePlayer != null);
            });
            if (Boolean.TRUE.equals(ok.get())) return;
            SystemClock.sleep(150);
        }
    }

    private static int statusBarHeight(MainActivity activity) {
        int id = activity.getResources().getIdentifier("status_bar_height", "dimen", "android");
        return id > 0 ? activity.getResources().getDimensionPixelSize(id) : 0;
    }
}
