package app.maobu.fetch;

import android.app.Instrumentation;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.res.AssetFileDescriptor;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import java.io.ByteArrayOutputStream;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.concurrent.atomic.AtomicReference;
import static app.maobu.fetch.EngineSmokeRunner.check;

final class PlayerFrameClipboardChecks {
    private PlayerFrameClipboardChecks() {}

    static void run(Instrumentation test, Bundle result) throws Exception {
        Intent launch = new Intent(test.getTargetContext(), MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        MainActivity activity = (MainActivity) test.startActivitySync(launch);
        ClipboardManager clipboard = activity.getSystemService(ClipboardManager.class);
        Uri first = null, latest = null;
        try {
            awaitFocus(test, activity);
            test.runOnMainSync(() -> clipboard.setPrimaryClip(ClipData.newPlainText("fixture", "无下载链接")));
            byte[] red = frame(Color.RED), blue = frame(Color.BLUE);
            PlayerFrameClipboard.copy(activity, -1, red);
            first = awaitFrame(test, clipboard, null);
            latest = first;
            ContentResolver resolver = activity.getContentResolver();
            assertPng(resolver, first, red);
            expectMissing(resolver, first.buildUpon().appendQueryParameter("other", "cache-file").build());
            try (ParcelFileDescriptor ignored = resolver.openFileDescriptor(first, "rw")) {
                throw new AssertionError("剪贴板图片不得允许写入");
            } catch (SecurityException expected) { /* The generated clipboard grant is read-only. */ }

            PlayerFrameClipboard.copy(activity, -1, blue);
            latest = awaitFrame(test, clipboard, first);
            assertPng(resolver, latest, blue);
            expectMissing(resolver, first);
            result.putString("result", "Android 系统剪贴板持有可读 PNG，第二次复制撤销前一张，伪造链接和写入均拒绝");
        } finally {
            try {
                if (latest != null) {
                    test.runOnMainSync(() -> clipboard.setPrimaryClip(ClipData.newPlainText("fixture", "无下载链接")));
                    Files.deleteIfExists(PlayerFrameClipboard.resolve(latest).toPath());
                }
            } finally { test.runOnMainSync(activity::finish); }
        }
    }

    private static byte[] frame(int color) throws IOException {
        Bitmap bitmap = Bitmap.createBitmap(6, 4, Bitmap.Config.ARGB_8888);
        bitmap.eraseColor(color);
        return VideoFrame.encode(bitmap);
    }

    private static void awaitFocus(Instrumentation test, MainActivity activity) {
        AtomicReference<Boolean> focus = new AtomicReference<>(false);
        long deadline = SystemClock.elapsedRealtime() + 10_000;
        do {
            test.runOnMainSync(() -> focus.set(activity.hasWindowFocus()));
            if (focus.get()) return;
            SystemClock.sleep(50);
        } while (SystemClock.elapsedRealtime() < deadline);
        throw new AssertionError("测试播放器没有取得窗口焦点");
    }

    private static Uri awaitFrame(Instrumentation test, ClipboardManager clipboard, Uri previous) {
        AtomicReference<ClipData> data = new AtomicReference<>();
        long deadline = SystemClock.elapsedRealtime() + 10_000;
        do {
            test.runOnMainSync(() -> data.set(clipboard.getPrimaryClip()));
            ClipData clip = data.get();
            if (clip != null && clip.getDescription().hasMimeType("image/png") && clip.getItemCount() == 1) {
                Uri uri = clip.getItemAt(0).getUri();
                if (uri != null && !uri.equals(previous)) return uri;
            }
            SystemClock.sleep(50);
        } while (SystemClock.elapsedRealtime() < deadline);
        throw new AssertionError("系统剪贴板未收到本次 PNG");
    }

    private static void assertPng(ContentResolver resolver, Uri uri, byte[] expected) throws IOException {
        check(PlayerFrameClipboard.isFrameUri(uri) && "image/png".equals(resolver.getType(uri)),
                "系统应按 PNG 图像读取受控的剪贴板 URI");
        try (AssetFileDescriptor asset = resolver.openTypedAssetFileDescriptor(uri, "image/png", null)) {
            check(asset != null, "剪贴板内容提供方应返回 PNG 描述符");
            try (InputStream input = asset.createInputStream(); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[256];
                for (int count; (count = input.read(buffer)) >= 0;) output.write(buffer, 0, count);
                check(Arrays.equals(output.toByteArray(), expected), "剪贴板 PNG 应与捕获数据一致");
            }
        }
    }

    private static void expectMissing(ContentResolver resolver, Uri uri) throws IOException {
        try (ParcelFileDescriptor ignored = resolver.openFileDescriptor(uri, "r")) {
            throw new AssertionError("无效或已撤销的 URI 不得读取缓存");
        } catch (FileNotFoundException expected) { /* No active clipboard image matches this URI. */ }
    }
}
