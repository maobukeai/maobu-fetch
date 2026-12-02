package app.maobu.fetch.media;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URL;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.Properties;
import java.util.concurrent.atomic.AtomicBoolean;

/** Downloads only this immutable, SHA-256-pinned pure-Python wheel. Never unpacks it. */
final class ExtractorPackage {
    static final String VERSION = "2026.11.23";
    static final long SIZE = 3186416L;
    private static final String DIGEST = "e9188e0c559905f7ee05acc1ba0b6fb3f310e7565bf6dea5f62b5300e0775e35";
    private static final String SOURCE = "https://files.pythonhosted.org/packages/30/1e/f4bf64ca733135e609696c6df77a6c22c6d4909b6e293e4563ae51ea335c/yt_dlp-2026.11.23-py3-none-any.whl";
    private static final Object LOCK = new Object();

    interface Progress { void update(long bytes); }
    private final File wheel, partial, validators;
    private final long expectedSize;
    private final String source, digest;
    private final AtomicBoolean cancelled = new AtomicBoolean();
    private volatile HttpURLConnection request;

    ExtractorPackage(File directory) {
        this(directory, SOURCE, SIZE, DIGEST);
    }

    ExtractorPackage(File directory, String source, long size, String digest) {
        this.source = source; this.expectedSize = size; this.digest = digest;
        File root = new File(directory, "media-tools");
        wheel = new File(root, "yt_dlp-" + VERSION + ".whl");
        partial = new File(root, wheel.getName() + ".part");
        validators = new File(root, wheel.getName() + ".validators");
    }

    void cancel() {
        cancelled.set(true);
        HttpURLConnection active = request;
        if (active != null) active.disconnect();
    }

    boolean installed() { return wheel.isFile() && wheel.length() == expectedSize; }

    File requireVerified(boolean install, Proxy proxy, Progress progress) throws Exception {
        synchronized (LOCK) {
            checkCancelled();
            if (installed() && verified(wheel)) return wheel;
            if (!install) throw new IOException("增强组件需要安装或重新校验");
            File root = wheel.getParentFile();
            if (!root.isDirectory() && !root.mkdirs()) throw new IOException("无法创建媒体组件目录");
            if (partial.length() > expectedSize) discardPartial();
            if (root.getUsableSpace() < expectedSize - partial.length() + 1024 * 1024) throw new IOException("存储空间不足，安装媒体组件至少需要 4 MB");
            if (partial.length() != expectedSize) fetch(proxy, progress, true);
            checkCancelled();
            if (partial.length() != expectedSize || !verified(partial)) {
                discardPartial();
                throw new IOException("组件校验失败，已移除损坏文件，请重试");
            }
            Files.move(partial.toPath(), wheel.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            Files.deleteIfExists(validators.toPath());
            return wheel;
        }
    }

    private void checkCancelled() throws IOException {
        if (cancelled.get()) throw new IOException("安装已取消");
    }

    private void discardPartial() throws IOException {
        Files.deleteIfExists(partial.toPath());
        Files.deleteIfExists(validators.toPath());
    }

    private boolean verified(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] buffer = new byte[65536];
        try (InputStream stream = new FileInputStream(file)) {
            for (int n; (n = stream.read(buffer)) >= 0;) { checkCancelled(); digest.update(buffer, 0, n); }
        }
        StringBuilder hex = new StringBuilder(64);
        for (byte b : digest.digest()) hex.append(String.format(Locale.ROOT, "%02x", b));
        return this.digest.contentEquals(hex);
    }

    private void fetch(Proxy proxy, Progress progress, boolean permitRestart) throws Exception {
        long start = partial.length();
        Properties prior = new Properties();
        if (start > 0 && validators.isFile()) {
            try (InputStream input = new FileInputStream(validators)) { prior.load(input); }
        }
        String etag = prior.getProperty("etag", ""), modified = prior.getProperty("modified", "");
        if (start > 0 && etag.isEmpty() && modified.isEmpty()) { discardPartial(); start = 0; }
        URL address = new URL(source);
        HttpURLConnection connection = (HttpURLConnection)(proxy == null ? address.openConnection() : address.openConnection(proxy));
        request = connection;
        boolean restart = false;
        try {
            connection.setConnectTimeout(12000);
            connection.setReadTimeout(16000);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("Accept-Encoding", "identity");
            if (start > 0) {
                connection.setRequestProperty("Range", "bytes=" + start + "-");
                connection.setRequestProperty("If-Range", etag.isEmpty() ? modified : etag);
            }
            checkCancelled();
            int code = connection.getResponseCode();
            String nextETag = value(connection, "ETag"), nextModified = value(connection, "Last-Modified");
            if (start > 0 && code == 206 && (!("bytes " + start + "-" + (expectedSize-1) + "/" + expectedSize)
                    .equalsIgnoreCase(value(connection, "Content-Range")) || !etag.equals(nextETag) || !modified.equals(nextModified))) {
                restart = true;
            } else if (start > 0 && code == 416) restart = true;
            else {
                if (code == 200) start = 0;
                else if (code != 206 || start == 0) throw new IOException("组件服务器返回 HTTP " + code + "，请稍后重试");
                copy(connection, start, nextETag, nextModified, progress);
            }
        } finally { connection.disconnect(); request = null; }
        if (restart) {
            discardPartial();
            if (!permitRestart) throw new IOException("组件服务器未返回正确范围，请重试");
            checkCancelled();
            fetch(proxy, progress, false);
        }
    }

    private void copy(HttpURLConnection connection, long start, String etag, String modified, Progress progress) throws Exception {
        long announced = connection.getHeaderFieldLong("Content-Length", -1);
        if (announced >= 0 && announced != expectedSize - start) throw new IOException("组件大小与版本清单不符");
        Properties meta = new Properties();
        meta.setProperty("etag", etag); meta.setProperty("modified", modified);
        try (FileOutputStream output = new FileOutputStream(partial, start > 0);
             InputStream input = connection.getInputStream()) {
            try (FileOutputStream record = new FileOutputStream(validators)) { meta.store(record, null); }
            byte[] block = new byte[32768];
            long received = start;
            progress.update(received);
            for (int read; (read = input.read(block)) >= 0;) {
                checkCancelled();
                if (received + read > expectedSize) throw new IOException("媒体组件超过清单大小");
                output.write(block, 0, read);
                received += read;
                progress.update(received);
            }
            output.getFD().sync();
            if (received != expectedSize) throw new IOException("组件传输中断，重试可继续安装");
        }
    }

    private static String value(HttpURLConnection connection, String key) {
        String value = connection.getHeaderField(key);
        return value == null ? "" : value;
    }
}
