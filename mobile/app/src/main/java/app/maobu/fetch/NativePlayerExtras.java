package app.maobu.fetch;

import android.app.AlertDialog;
import android.app.PictureInPictureParams;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.media.MediaPlayer;
import android.os.Build;
import android.provider.Settings;
import android.util.Rational;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Comparator;
import java.util.Locale;

/** Helper for NativeMediaPlayer PiP, multi-audio/subtitle tracks, FLV cache, and notification file actions. */
final class NativePlayerExtras {
    private static final long MAX_REMUX_CACHE_BYTES = 200L * 1024L * 1024L;
    private NativePlayerExtras() {}

    static void showWebViewUnavailable(MainActivity activity) {
        new AlertDialog.Builder(activity)
                .setTitle("系统网页组件无法启动")
                .setMessage("请在系统设置中启用或更新 Android System WebView，部分手机由 Chrome 提供此组件。完成后请重新打开猫步下载器。")
                .setPositiveButton("打开设置", (d, w) -> activity.startActivity(new Intent(Settings.ACTION_APPLICATION_SETTINGS)))
                .setNegativeButton("关闭", null)
                .setOnDismissListener(d -> activity.finish())
                .show();
    }

    static void applyWindowOrientation(MainActivity activity, String mode, boolean immersive) {
        if ("landscape".equals(mode)) activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        else if ("portrait".equals(mode)) activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
        else activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = activity.getWindow().getInsetsController();
            if (controller != null) {
                if (immersive) {
                    controller.hide(WindowInsets.Type.systemBars());
                    controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                } else {
                    controller.show(WindowInsets.Type.systemBars());
                }
            }
        }
    }

    static File remuxFlvCached(MainActivity activity, File flvFile) throws Exception {
        File cacheRoot = new File(activity.getCacheDir(), "remux").getCanonicalFile();
        if (!cacheRoot.isDirectory() && !cacheRoot.mkdirs() && !cacheRoot.isDirectory()) throw new IOException("无法创建 FLV 转封装缓存目录");
        String keyInput = flvFile.getCanonicalPath() + "|" + flvFile.length() + "|" + flvFile.lastModified();
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(keyInput.getBytes(StandardCharsets.UTF_8));
        StringBuilder hex = new StringBuilder(32);
        for (int i = 0; i < 16; i++) hex.append(String.format(Locale.ROOT, "%02x", digest[i]));
        File target = new File(cacheRoot, hex + ".mp4").getCanonicalFile();
        if (!target.getPath().startsWith(cacheRoot.getPath() + File.separator)) throw new IOException("缓存路径无效");
        if (Files.isRegularFile(target.toPath(), LinkOption.NOFOLLOW_LINKS) && target.length() > 0) {
            target.setLastModified(System.currentTimeMillis());
            return target;
        }
        pruneRemuxCache(cacheRoot);
        NativeEngine.run("flv_remux_to_mp4", NativeEngine.args("input", flvFile.getCanonicalPath(), "output", target.getPath()));
        if (!Files.isRegularFile(target.toPath(), LinkOption.NOFOLLOW_LINKS) || target.length() <= 0) throw new IOException("FLV 转封装产物无效");
        return target;
    }

    private static void pruneRemuxCache(File cacheRoot) {
        File[] files = cacheRoot.listFiles();
        if (files == null || files.length == 0) return;
        long total = 0;
        for (File f : files) if (Files.isRegularFile(f.toPath(), LinkOption.NOFOLLOW_LINKS)) total += f.length();
        if (total <= MAX_REMUX_CACHE_BYTES) return;
        Arrays.sort(files, Comparator.comparingLong(File::lastModified));
        for (File f : files) {
            if (total <= MAX_REMUX_CACHE_BYTES / 2) break;
            if (!Files.isRegularFile(f.toPath(), LinkOption.NOFOLLOW_LINKS)) continue;
            long len = f.length();
            if (f.delete()) total -= len;
        }
    }

    static boolean enterPip(MainActivity activity, int videoWidth, int videoHeight) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
        if (!activity.getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)) return false;
        if (activity.isDestroyed() || activity.isFinishing()) return false;
        double ratio = (videoWidth > 0 && videoHeight > 0)
                ? ((double) videoWidth / (double) videoHeight)
                : (16.0 / 9.0);
        double clamped = Math.max(0.42, Math.min(2.38, ratio));
        Rational rational = new Rational((int) Math.round(clamped * 1000.0), 1000);
        try {
            PictureInPictureParams params = new PictureInPictureParams.Builder()
                    .setAspectRatio(rational)
                    .build();
            return activity.enterPictureInPictureMode(params);
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    static JSONArray listTracks(MediaPlayer player) {
        JSONArray list = new JSONArray();
        if (player == null) return list;
        MediaPlayer.TrackInfo[] infos;
        try {
            infos = player.getTrackInfo();
        } catch (RuntimeException ignored) {
            return list;
        }
        if (infos == null || infos.length == 0) return list;
        int selectedAudio = safeSelectedTrack(player, MediaPlayer.TrackInfo.MEDIA_TRACK_TYPE_AUDIO);
        int selectedTimed = safeSelectedTrack(player, MediaPlayer.TrackInfo.MEDIA_TRACK_TYPE_TIMEDTEXT);
        int selectedSub = Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP
                ? safeSelectedTrack(player, MediaPlayer.TrackInfo.MEDIA_TRACK_TYPE_SUBTITLE)
                : -1;
        int audioSeq = 0;
        int subSeq = 0;
        for (int i = 0; i < infos.length; i++) {
            MediaPlayer.TrackInfo info = infos[i];
            if (info == null) continue;
            int type = info.getTrackType();
            String kind;
            boolean selected;
            String defaultLabel;
            if (type == MediaPlayer.TrackInfo.MEDIA_TRACK_TYPE_AUDIO) {
                kind = "audio";
                selected = i == selectedAudio;
                defaultLabel = "音轨 " + (++audioSeq);
            } else if (type == MediaPlayer.TrackInfo.MEDIA_TRACK_TYPE_TIMEDTEXT
                    || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP
                    && type == MediaPlayer.TrackInfo.MEDIA_TRACK_TYPE_SUBTITLE)) {
                kind = "subtitle";
                selected = i == selectedTimed || i == selectedSub;
                defaultLabel = "内嵌字幕 " + (++subSeq);
            } else {
                continue;
            }
            String lang = safeLanguage(info);
            String label = (!lang.isEmpty() && !"und".equalsIgnoreCase(lang))
                    ? (defaultLabel + " (" + lang.toUpperCase(Locale.ROOT) + ")")
                    : defaultLabel;
            try {
                list.put(new JSONObject()
                        .put("index", i)
                        .put("kind", kind)
                        .put("language", lang)
                        .put("label", label)
                        .put("selected", selected));
            } catch (Exception ignored) {}
        }
        return list;
    }

    static JSONObject selectTrack(MediaPlayer player, int index) throws Exception {
        if (player == null) throw new IllegalStateException("原生播放器未就绪");
        MediaPlayer.TrackInfo[] infos;
        try {
            infos = player.getTrackInfo();
        } catch (RuntimeException e) {
            throw new IllegalStateException("当前设备不支持读取媒体轨道");
        }
        if (infos == null || index < 0 || index >= infos.length || infos[index] == null) {
            throw new IllegalArgumentException("轨道索引无效");
        }
        int type = infos[index].getTrackType();
        boolean supported = type == MediaPlayer.TrackInfo.MEDIA_TRACK_TYPE_AUDIO
                || type == MediaPlayer.TrackInfo.MEDIA_TRACK_TYPE_TIMEDTEXT
                || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP
                && type == MediaPlayer.TrackInfo.MEDIA_TRACK_TYPE_SUBTITLE);
        if (!supported) throw new IllegalArgumentException("仅支持切换音轨或内嵌字幕轨");
        try {
            player.selectTrack(index);
        } catch (RuntimeException e) {
            throw new IllegalStateException("当前视频或系统解码器不支持切换该轨道");
        }
        return new JSONObject().put("ok", true).put("tracks", listTracks(player));
    }

    static boolean handleNotificationAction(MainActivity activity, Intent intent) {
        if (intent == null) return false;
        String action = intent.getAction();
        boolean open = TransferService.ACTION_OPEN_TASK.equals(action);
        boolean share = TransferService.ACTION_SHARE_TASK.equals(action);
        if (!open && !share) return false;
        String taskId = intent.getStringExtra(TransferService.EXTRA_TASK_ID);
        if (taskId == null || taskId.trim().isEmpty()) return false;
        activity.clipLinks.sharedIntent();
        activity.setIntent(new Intent(activity, MainActivity.class));
        final String mode = open ? "open" : "share";
        activity.io.execute(() -> {
            try {
                TransferRuntime.init(activity.getApplicationContext());
                activity.documents.fileAction(-1, mode, NativeEngine.args("id", taskId));
            } catch (Exception e) {
                if (e.getMessage() != null && !e.getMessage().isEmpty()) activity.documentNotice(e.getMessage());
            }
        });
        return true;
    }

    private static int safeSelectedTrack(MediaPlayer player, int trackType) {
        try {
            return player.getSelectedTrack(trackType);
        } catch (RuntimeException ignored) {
            return -1;
        }
    }

    private static String safeLanguage(MediaPlayer.TrackInfo info) {
        try {
            String lang = info.getLanguage();
            return lang == null ? "" : lang.trim();
        } catch (RuntimeException ignored) {
            return "";
        }
    }
}
