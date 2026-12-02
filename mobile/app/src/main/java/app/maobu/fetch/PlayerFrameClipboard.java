package app.maobu.fetch;

import android.content.Context;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.StandardOpenOption;
import java.util.UUID;

/** Exposes only the current generated PNG to the system clipboard. */
final class PlayerFrameClipboard {
    static final String NAME = "视频画面.png";
    private static final String URI_PATH = "/clipboard-frame.png";
    private static final String FILE_PREFIX = "maobu-clipboard-frame-";
    private static final long TTL_MS = 5L * 60 * 1000;
    private static final Handler EXPIRY = new Handler(Looper.getMainLooper());
    private static Frame active, pending;

    private PlayerFrameClipboard() {}

    private static final class Frame {
        final Uri uri;
        final File file;
        final long expires = SystemClock.elapsedRealtime() + TTL_MS;
        final Runnable expiry = () -> expire(this);

        Frame(Uri uri, File file) {
            this.uri = uri;
            this.file = file;
        }
    }

    static void copy(MainActivity activity, int requestId, byte[] png) throws IOException {
        Frame frame = prepare(activity, png);
        activity.runOnUiThread(() -> {
            boolean copied = false;
            try {
                if (activity.isDestroyed() || !activity.hasWindowFocus() || !isPending(frame)) throw new IllegalStateException();
                ImageFileActions.putClipboardImage(activity, frame.uri, NAME, "image/png");
                copied = true;
            } catch (RuntimeException error) {
                activity.fail(requestId, "无法复制当前画面，请保持播放器打开后重试");
            } finally {
                finish(frame, copied);
            }
            if (copied) activity.done(requestId, true);
        });
    }

    private static synchronized Frame prepare(Context context, byte[] png) throws IOException {
        pruneExpired();
        if (pending != null) throw new IOException("正在复制一张画面，请稍后重试");
        File cache = cacheDirectory(context);
        if (!cache.isDirectory() && !cache.mkdir() && !cache.isDirectory())
            throw new IOException("无法准备剪贴板图片，请检查手机存储后重试");
        removeOrphans(cache);

        String token = UUID.randomUUID().toString();
        Uri uri = new Uri.Builder().scheme("content").authority(context.getPackageName() + ".files")
                .path(URI_PATH).appendQueryParameter("frame", token).build();
        File file = new File(cache, FILE_PREFIX + token + ".png");
        try { Files.write(file.toPath(), png, StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE); }
        catch (IOException error) {
            if (!(error instanceof FileAlreadyExistsException)) file.delete();
            throw new IOException("无法准备剪贴板图片，请检查手机存储后重试", error);
        }
        Frame frame = new Frame(uri, file);
        pending = frame;
        EXPIRY.postDelayed(frame.expiry, TTL_MS);
        return frame;
    }

    private static File cacheDirectory(Context context) throws IOException {
        File appCache = context.getCacheDir();
        if (appCache == null) throw new IOException("无法准备剪贴板图片，请检查手机存储后重试");
        File cache = new File(appCache.getCanonicalFile(), "player-clipboard");
        if (!cache.equals(cache.getCanonicalFile())) throw new IOException("无法准备剪贴板图片，请检查手机存储后重试");
        return cache;
    }

    static synchronized void cleanAfterRestart(Context context) {
        if (context == null) return;
        try { removeOrphans(cacheDirectory(context)); }
        catch (IOException unavailable) { /* The next copy retries cleanup within the dedicated cache. */ }
    }

    private static void removeOrphans(File cache) {
        File[] orphaned = cache.listFiles((dir, name) -> name.matches(FILE_PREFIX + "[0-9a-f-]{36}\\.png")
                && (active == null || !name.equals(active.file.getName()))
                && (pending == null || !name.equals(pending.file.getName())));
        if (orphaned != null) for (File orphan : orphaned) orphan.delete();
    }

    private static synchronized boolean isPending(Frame frame) {
        pruneExpired();
        return pending == frame && frame.file.isFile();
    }

    private static synchronized void finish(Frame frame, boolean copied) {
        if (pending != frame) return;
        pending = null;
        if (copied) {
            if (active != null) expire(active);
            active = frame;
        } else expire(frame);
    }

    static boolean isFrameUri(Uri uri) {
        return URI_PATH.equals(uri.getPath()) && uri.getEncodedQuery() != null;
    }

    static synchronized File resolve(Uri uri) throws FileNotFoundException {
        pruneExpired();
        if (active != null && active.uri.equals(uri)) return active.file;
        if (pending != null && pending.uri.equals(uri)) return pending.file;
        throw new FileNotFoundException("剪贴板图片已失效，请回到播放器重新复制");
    }

    private static void pruneExpired() {
        long now = SystemClock.elapsedRealtime();
        if (active != null && active.expires <= now) expire(active);
        if (pending != null && pending.expires <= now) expire(pending);
    }

    private static synchronized void expire(Frame frame) {
        if (active == frame) active = null;
        if (pending == frame) pending = null;
        EXPIRY.removeCallbacks(frame.expiry);
        frame.file.delete();
    }
}
