package app.maobu.fetch;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.Locale;

/** Grants read-only access to an individually selected completed file or generated clipboard frame. */
public final class DownloadProvider extends ContentProvider {
    static File directory(Context context) throws IOException {
        File root = new File(context.getFilesDir(), "downloads");
        if (!root.isDirectory() && !root.mkdirs() && !root.isDirectory()) throw new IOException("下载存储不可用，请检查手机存储");
        return root.getCanonicalFile();
    }

    static Uri uriFor(Context context, File file) throws IOException {
        String root = directory(context).getPath() + File.separator;
        String path = file.getCanonicalPath();
        if (!path.startsWith(root) || !file.isFile()) throw new IOException("文件已移动或已删除");
        return new Uri.Builder().scheme("content").authority(context.getPackageName() + ".files")
                .path("/" + path.substring(root.length())).build();
    }

    private File resolve(Uri uri) throws FileNotFoundException {
        if (PlayerFrameClipboard.isFrameUri(uri)) return PlayerFrameClipboard.resolve(uri);
        try {
            File root = directory(getContext());
            String path = uri.getPath();
            if (path == null || path.length() < 2) throw new IOException();
            File file = new File(root, path.substring(1)).getCanonicalFile();
            if (!uriFor(getContext(), file).equals(uri)) throw new IOException();
            return file;
        } catch (IOException e) {
            throw new FileNotFoundException("找不到下载文件");
        }
    }

    static String mime(String name) {
        if (name == null) return "application/octet-stream";
        int dot = name.lastIndexOf('.');
        String extension = dot < 0 ? "" : name.substring(dot + 1).toLowerCase(Locale.ROOT);
        switch (extension) {
            case "apk": return "application/vnd.android.package-archive";
            case "flv": return "video/x-flv";
            case "ts": return "video/mp2t";
            case "mkv": return "video/x-matroska";
            default: break;
        }
        String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension);
        return mime == null ? "application/octet-stream" : mime;
    }

    @Override public boolean onCreate() {
        PlayerFrameClipboard.cleanAfterRestart(getContext());
        return true;
    }
    @Override public String getType(Uri uri) {
        return PlayerFrameClipboard.isFrameUri(uri) ? "image/png" : mime(uri.getLastPathSegment());
    }
    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!"r".equals(mode)) throw new SecurityException("只允许读取文件");
        return ParcelFileDescriptor.open(resolve(uri), ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) {
        String[] columns = projection == null ? new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE} : projection;
        MatrixCursor cursor = new MatrixCursor(columns);
        try {
            File file = resolve(uri);
            MatrixCursor.RowBuilder row = cursor.newRow();
            for (String column : columns) {
                if (OpenableColumns.DISPLAY_NAME.equals(column)) row.add(PlayerFrameClipboard.isFrameUri(uri) ? PlayerFrameClipboard.NAME : file.getName());
                else if (OpenableColumns.SIZE.equals(column)) row.add(file.length());
                else row.add(null);
            }
        } catch (FileNotFoundException ignored) { /* Absent rows mean the file has disappeared. */ }
        return cursor;
    }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String where, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String where, String[] args) { throw new UnsupportedOperationException(); }
}
