package app.maobu.fetch;

import android.app.Instrumentation;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.MediaStore;
import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.file.Files;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.json.JSONObject;

final class LocalVideoChecks {
    private LocalVideoChecks() {}

    static boolean verify(Instrumentation test, MainActivity activity, File fixture, Bundle result) throws Exception {
        Intent picker = LocalVideos.picker();
        EngineSmokeRunner.check(Intent.ACTION_OPEN_DOCUMENT.equals(picker.getAction()) && "video/*".equals(picker.getType())
                        && picker.getBooleanExtra(Intent.EXTRA_LOCAL_ONLY, false)
                        && picker.getBooleanExtra(Intent.EXTRA_ALLOW_MULTIPLE, false)
                        && picker.getFlags() == Intent.FLAG_GRANT_READ_URI_PERMISSION,
                "播放选择器应请求本机视频的只读访问并支持多选");
        if (Build.VERSION.SDK_INT < 29) return false;
        ContentResolver resolver = activity.getContentResolver();
        String name = "maobu-local-video-test-" + UUID.randomUUID() + ".mp4";
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        values.put(MediaStore.MediaColumns.MIME_TYPE, "video/mp4");
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, "Movies/MaobuFetchFixture");
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri video = resolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values);
        if (video == null) throw new IOException("无法为设备测试创建 MediaStore 样本");
        JSONArray tokenList = new JSONArray();
        try {
            try (OutputStream output = resolver.openOutputStream(video, "w")) {
                if (output == null) throw new IOException("无法写入 MediaStore 样本");
                Files.copy(fixture.toPath(), output);
            }
            ContentValues published = new ContentValues();
            published.put(MediaStore.MediaColumns.IS_PENDING, 0);
            EngineSmokeRunner.check(resolver.update(video, published, null, null) == 1, "测试样本应完成 MediaStore 发布");
            ClipData selections = ClipData.newRawUri("video", video);
            selections.addItem(new ClipData.Item(video));
            selections.addItem(new ClipData.Item(Uri.parse("https://fixture.invalid/forbidden.mp4")));
            Intent selection = new Intent();
            selection.setClipData(selections);
            JSONObject selected = activity.documents.localVideos.register(selection);
            JSONArray items = selected.getJSONArray("items");
            EngineSmokeRunner.check(items.length() == 1 && selected.getInt("skipped") == 1,
                    "选择结果应去掉重复文件及非 content URI");
            JSONObject item = items.getJSONObject(0);
            String token = item.getString("token");
            tokenList.put(token);
            EngineSmokeRunner.check(item.length() == 3 && !item.toString().contains("content://"),
                    "网页播放队列只能取得不透明令牌及文件展示信息");
            assertProviderMetadata(resolver, video, item);

            test.waitForIdleSync();
            activity.nativePlayer.handleCommand(-1, "native_player_load_local", NativeEngine.args("token", token));
            waitForPlaying(test, activity);
            result.putDouble("localVideoMeasured3x", PlaybackRateChecks.verify(test, activity));
            activity.nativePlayer.release(-1);
            activity.documents.localVideos.release(tokenList);
            MediaPlayer testPlayer = new MediaPlayer();
            try {
                activity.documents.localVideos.setDataSource(testPlayer, token);
                throw new AssertionError("退出播放会话后不得再次使用旧选择令牌");
            } catch (IOException expected) {
                EngineSmokeRunner.check(expected.getMessage() != null && expected.getMessage().contains("已失效"),
                        "旧选择令牌必须在访问 ContentResolver 之前失效");
            } finally { testPlayer.release(); }
            return true;
        } finally {
            activity.nativePlayer.release(-1);
            activity.documents.localVideos.release(tokenList);
            test.waitForIdleSync();
            resolver.delete(video, null, null);
        }
    }

    private static void assertProviderMetadata(ContentResolver resolver, Uri video, JSONObject item) throws Exception {
        try (Cursor row = resolver.query(video, new String[]{MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.SIZE},
                null, null, null)) {
            EngineSmokeRunner.check(row != null && row.moveToFirst(), "发布后的 MediaStore 视频缺少元信息");
            EngineSmokeRunner.check(row.getString(0).equals(item.getString("name")), "队列名称应使用文件提供方发布的显示名称");
            long providerSize = row.isNull(1) ? 0 : Math.max(0, row.getLong(1));
            EngineSmokeRunner.check(providerSize == item.getLong("size") || item.getLong("size") == 0,
                    "队列大小应使用文件提供方的已知字节数，未知时保持为零");
        }
    }

    private static void waitForPlaying(Instrumentation test, MainActivity activity) {
        AtomicReference<JSONObject> snapshot = new AtomicReference<>();
        long deadline = SystemClock.elapsedRealtime() + 10_000;
        while (SystemClock.elapsedRealtime() < deadline) {
            test.runOnMainSync(() -> snapshot.set(activity.nativePlayer.stateSnapshot()));
            JSONObject state = snapshot.get();
            if (!state.isNull("error") && !state.optString("error").isEmpty()) throw new AssertionError("本地 H.264 文件无法通过原生解码器播放");
            if (state.optBoolean("active") && state.optBoolean("playing") && !state.optBoolean("buffering")
                    && state.optInt("width") > 0 && state.optInt("durationMs") > 0 && state.optInt("currentMs") > 0) return;
            SystemClock.sleep(60);
        }
        throw new AssertionError("本地 H.264 播放进度未推进");
    }
}
