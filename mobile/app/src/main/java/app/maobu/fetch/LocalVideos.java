package app.maobu.fetch;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.media.MediaMetadataRetriever;
import android.media.MediaPlayer;
import android.net.Uri;
import android.provider.OpenableColumns;
import java.io.FileDescriptor;
import java.io.IOException;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

/** Activity-local handles for videos selected with read-only system grants. */
final class LocalVideos {
    private static final int MAX_ITEMS = 64;
    private final ContentResolver resolver;
    private final String privateAuthority;
    private final Map<String, Uri> handles = new HashMap<>();
    private boolean closed;

    LocalVideos(ContentResolver resolver, String packageName) {
        this.resolver = resolver;
        privateAuthority = packageName + ".files";
    }

    static Intent picker() {
        return new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("video/*")
                .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true).putExtra(Intent.EXTRA_LOCAL_ONLY, true)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    }

    JSONObject register(Intent selection) throws Exception {
        Set<Uri> candidates = new LinkedHashSet<>();
        if (selection.getData() != null) candidates.add(selection.getData());
        ClipData clip = selection.getClipData();
        if (clip != null) for (int index = 0; index < Math.min(clip.getItemCount(), MAX_ITEMS); index++) {
            Uri uri = clip.getItemAt(index).getUri();
            if (uri != null) candidates.add(uri);
        }
        int skipped = clip == null ? 0 : Math.max(0, clip.getItemCount() - MAX_ITEMS);
        JSONArray items = new JSONArray();
        for (Uri uri : candidates) {
            JSONObject item = registerOne(uri);
            if (item == null) skipped++;
            else items.put(item);
        }
        return NativeEngine.args("items", items, "skipped", skipped);
    }

    private JSONObject registerOne(Uri uri) throws Exception {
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
            String type = resolver.getType(uri);
            boolean videoType = type != null && type.toLowerCase(Locale.ROOT).startsWith("video/");
            if (!videoType && !(type == null || "application/octet-stream".equals(type))) return null;
            if (!videoType && !DownloadProvider.mime(name).startsWith("video/")) return null;
        } catch (RuntimeException invalid) { return null; }
        String label = name.replaceAll("[\\p{Cc}\\p{Cf}]", "").trim();
        if (label.isEmpty()) label = "本地视频";
        label = label.substring(0, label.offsetByCodePoints(0, Math.min(160, label.codePointCount(0, label.length()))));
        synchronized (this) {
            if (closed || handles.size() >= MAX_ITEMS) return null;
            String handle = UUID.randomUUID().toString();
            JSONObject item = NativeEngine.args("token", handle, "name", label, "size", size);
            handles.put(handle, uri);
            return item;
        }
    }

    void setDataSource(MediaPlayer player, String token) throws IOException {
        openAsset(token, (fd, offset, length) -> {
            if (length >= 0) player.setDataSource(fd, offset, length);
            else player.setDataSource(fd);
        });
    }

    void setDataSource(MediaMetadataRetriever retriever, String token) throws IOException {
        openAsset(token, (fd, offset, length) -> {
            if (length >= 0) retriever.setDataSource(fd, offset, length);
            else retriever.setDataSource(fd);
        });
    }

    private interface AssetReader { void open(FileDescriptor fd, long offset, long length) throws IOException; }

    private void openAsset(String token, AssetReader reader) throws IOException {
        Uri uri;
        synchronized (this) { uri = handles.get(token); }
        if (uri == null) throw new IOException("本地视频选择已失效，请重新选择文件");
        try (AssetFileDescriptor file = resolver.openAssetFileDescriptor(uri, "r")) {
            if (file == null) throw new IOException("无法读取所选文件");
            if (file.getDeclaredLength() < 0 && file.getStartOffset() != 0)
                throw new IOException("文件提供方不支持直接播放");
            reader.open(file.getFileDescriptor(), file.getStartOffset(), file.getDeclaredLength());
        }
    }

    synchronized void release(JSONArray tokens) {
        if (tokens == null) return;
        for (int index = 0; index < Math.min(tokens.length(), MAX_ITEMS); index++) handles.remove(tokens.optString(index));
    }

    synchronized void close() {
        closed = true;
        handles.clear();
    }
}
