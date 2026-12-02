package app.maobu.fetch;

import android.media.MediaDataSource;
import android.util.Base64;
import org.json.JSONObject;
import java.io.IOException;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicBoolean;

/** MediaPlayer random access backed by bytes committed by the native download engine. */
final class VerifiedMediaDataSource extends MediaDataSource {
    enum Kind {
        BT("bt_preview_", "BT"), HTTP("http_preview_", "HTTP");

        final String commandPrefix;
        final String label;

        Kind(String commandPrefix, String label) {
            this.commandPrefix = commandPrefix;
            this.label = label;
        }
    }

    private static final int MAX_READ = 64 * 1024;
    private final Executor cleanup;
    private final Kind kind;
    private final String token;
    private final long size;
    private final AtomicBoolean closed = new AtomicBoolean();
    private volatile String readError;

    VerifiedMediaDataSource(Executor cleanup, Kind kind, JSONObject request) throws Exception {
        JSONObject args = NativeEngine.args("id", request.getString("id"));
        if (kind == Kind.BT) args.put("index", request.getInt("fileIndex"));
        JSONObject opened = (JSONObject) NativeEngine.run(kind.commandPrefix + "open", args);
        this.cleanup = cleanup;
        this.kind = kind;
        token = opened.getString("token");
        size = opened.getLong("size");
    }

    String readError() { return readError; }

    @Override public long getSize() { return size; }

    @Override public int readAt(long position, byte[] buffer, int offset, int length) throws IOException {
        if (length == 0) return 0;
        if (closed.get() || position >= size) return -1;
        if (position < 0 || offset < 0 || length < 0 || offset > buffer.length - length) {
            throw new IOException(kind.label + " 预览读取范围无效");
        }
        int requested = (int) Math.min(Math.min(length, MAX_READ), size - position);
        try {
            Object value = NativeEngine.run(kind.commandPrefix + "read", NativeEngine.args(
                    "token", token, "offset", position, "length", requested));
            if (closed.get()) return -1;
            if (!(value instanceof String)) throw new IOException(kind.label + " 预览响应提前结束");
            byte[] chunk = Base64.decode((String) value, Base64.NO_WRAP);
            if (chunk.length == 0 || chunk.length > requested) throw new IOException(kind.label + " 预览响应大小无效");
            System.arraycopy(chunk, 0, buffer, offset, chunk.length);
            return chunk.length;
        } catch (Exception error) {
            readError = error.getMessage() == null ? "此播放位置的数据尚未准备好，请稍后重试" : error.getMessage();
            throw new IOException(readError);
        }
    }

    @Override public void close() {
        if (!closed.compareAndSet(false, true)) return;
        try {
            cleanup.execute(() -> {
                try { NativeEngine.run(kind.commandPrefix + "close", NativeEngine.args("token", token)); }
                catch (Exception ignored) { /* The engine also expires abandoned sessions. */ }
            });
        } catch (RejectedExecutionException ignored) { /* Activity is shutting down; expiry still applies. */ }
    }
}
