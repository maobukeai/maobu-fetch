package app.maobu.fetch;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.SystemClock;
import android.provider.OpenableColumns;
import android.webkit.WebResourceResponse;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

/** Holds read-only picker grants for the currently open local image gallery. */
final class LocalImages {
    private static final int MAX_ITEMS = 64;
    private static final long MAX_IMAGE_BYTES = 32L * 1024 * 1024;
    private static final long TTL_MS = 30L * 60 * 1000;
    private final ContentResolver resolver;
    private final String privateAuthority;
    private final Map<String, SelectedImage> images = new LinkedHashMap<>();
    private long expires;
    private boolean closed;

    LocalImages(ContentResolver resolver, String packageName) {
        this.resolver = resolver;
        privateAuthority = packageName + ".files";
    }

    private static final class SelectedImage {
        final Uri uri;
        final String name, mime;
        final long size;

        SelectedImage(Uri uri, String name, String mime, long size) {
            this.uri = uri;
            this.name = name;
            this.mime = mime;
            this.size = size;
        }
    }

    static Intent picker() {
        return new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("image/*")
                .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true).putExtra(Intent.EXTRA_LOCAL_ONLY, true)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    }

    JSONObject register(Intent selection) throws Exception {
        Set<Uri> candidates = new LinkedHashSet<>();
        if (selection.getData() != null) candidates.add(selection.getData());
        ClipData clip = selection.getClipData();
        int examined = clip == null ? 0 : Math.min(clip.getItemCount(), MAX_ITEMS);
        for (int index = 0; index < examined; index++) {
            Uri uri = clip.getItemAt(index).getUri();
            if (uri != null) candidates.add(uri);
        }
        int skipped = clip == null ? 0 : clip.getItemCount() - examined;
        JSONArray items = new JSONArray();
        Map<String, SelectedImage> selected = new LinkedHashMap<>();
        for (Uri uri : candidates) {
            SelectedImage image = selected.size() < MAX_ITEMS ? readMetadata(uri) : null;
            if (image == null) { skipped++; continue; }
            String token = UUID.randomUUID().toString();
            selected.put(token, image);
            items.put(NativeEngine.args("token", token, "name", image.name, "mime", image.mime, "size", image.size,
                    "url", LocalPage.localImageUrl(token)));
        }
        synchronized (this) {
            if (closed) throw new IOException("看图页面已关闭，请重新选择图片");
            images.clear();
            images.putAll(selected);
            expires = SystemClock.elapsedRealtime() + TTL_MS;
        }
        return NativeEngine.args("items", items, "skipped", skipped);
    }

    private SelectedImage readMetadata(Uri uri) {
        if (!"content".equals(uri.getScheme()) || uri.getAuthority() == null || privateAuthority.equals(uri.getAuthority())) return null;
        String name = "";
        long size = 0;
        try (Cursor cursor = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int nameColumn = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int sizeColumn = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (nameColumn >= 0 && !cursor.isNull(nameColumn)) name = cursor.getString(nameColumn);
                if (sizeColumn >= 0 && !cursor.isNull(sizeColumn)) size = Math.max(0, cursor.getLong(sizeColumn));
            }
            if (size > MAX_IMAGE_BYTES) return null;
            String mime = resolver.getType(uri);
            if (mime == null || "application/octet-stream".equals(mime)) mime = DownloadProvider.mime(name);
            mime = mime.toLowerCase(Locale.ROOT);
            if (!allowedMime(mime)) return null;
            String label = name.replaceAll("[\\p{Cc}\\p{Cf}]", "").trim();
            if (label.isEmpty()) label = "本地图片";
            label = label.substring(0, label.offsetByCodePoints(0, Math.min(160, label.codePointCount(0, label.length()))));
            return new SelectedImage(uri, label, mime, size);
        } catch (RuntimeException invalid) { return null; }
    }

    private static boolean allowedMime(String mime) {
        switch (mime) {
            case "image/jpeg": case "image/png": case "image/gif": case "image/webp":
            case "image/bmp": case "image/avif": return true;
            default: return false;
        }
    }

    WebResourceResponse serve(String token) {
        SelectedImage image;
        synchronized (this) {
            if (SystemClock.elapsedRealtime() > expires) images.clear();
            image = images.get(token);
        }
        if (image == null) return null;
        try {
            InputStream input = resolver.openInputStream(image.uri);
            if (input == null) return null;
            Map<String, String> headers = new LinkedHashMap<>();
            headers.put("Cache-Control", "no-store");
            headers.put("X-Content-Type-Options", "nosniff");
            headers.put("Content-Security-Policy", "default-src 'none'; sandbox");
            return new WebResourceResponse(image.mime, null, 200, "OK", headers, new ImageInputStream(input));
        } catch (IOException | RuntimeException unavailable) { return null; }
    }

    synchronized void release(JSONArray tokens) {
        if (tokens == null) return;
        for (int index = 0; index < Math.min(tokens.length(), MAX_ITEMS); index++) images.remove(tokens.optString(index));
    }

    synchronized void close() {
        closed = true;
        images.clear();
    }

    private static final class ImageInputStream extends FilterInputStream {
        private long remaining = MAX_IMAGE_BYTES;

        ImageInputStream(InputStream input) { super(input); }

        @Override public int read() throws IOException {
            if (remaining == 0) return checkEnd();
            int value = in.read();
            if (value >= 0) remaining--;
            return value;
        }

        @Override public int read(byte[] buffer, int offset, int length) throws IOException {
            if (length == 0) return 0;
            if (remaining == 0) return checkEnd();
            int count = in.read(buffer, offset, (int) Math.min(remaining, length));
            if (count > 0) remaining -= count;
            return count;
        }

        @Override public long skip(long amount) throws IOException {
            if (amount <= 0) return 0;
            long count = in.skip(Math.min(amount, remaining));
            remaining -= count;
            return count;
        }

        @Override public int available() throws IOException {
            return (int) Math.min(remaining, in.available());
        }

        private int checkEnd() throws IOException {
            if (in.read() < 0) return -1;
            throw new IOException("图片超过 32 MB 读取上限");
        }
    }
}
