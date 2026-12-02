package app.maobu.fetch;

import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Context;
import android.net.Uri;
import java.io.File;
import java.io.IOException;
import org.json.JSONObject;

/** Reads and copies only a completed image resolved by the shared download engine. */
final class ImageFileActions {
    private ImageFileActions() {}

    static JSONObject info(MainActivity activity, File file) throws Exception {
        DownloadProvider.uriFor(activity, file);
        String mime = imageMime(file);
        return NativeEngine.args("ext", LocalPage.extOf(file.getName()), "mime", mime,
                "modified_ms", file.lastModified(), "size_bytes", file.length());
    }

    static void copy(MainActivity activity, int requestId, File file) throws IOException {
        Uri uri = DownloadProvider.uriFor(activity, file);
        String mime = imageMime(file);
        String name = file.getName();
        activity.runOnUiThread(() -> {
            try {
                putClipboardImage(activity, uri, name, mime);
                activity.done(requestId, true);
            } catch (RuntimeException error) {
                activity.fail(requestId, "无法复制图片，请保持应用打开后重试");
            }
        });
    }

    static void putClipboardImage(Context context, Uri uri, String name, String mime) {
        ClipboardManager clipboard = context.getSystemService(ClipboardManager.class);
        if (clipboard == null) throw new IllegalStateException("Clipboard unavailable");
        ClipData clip = new ClipData(new ClipDescription(name, new String[]{mime}), new ClipData.Item(uri));
        clipboard.setPrimaryClip(clip);
    }

    private static String imageMime(File file) throws IOException {
        String mime = LocalPage.allowedPreviewMime(file.getName());
        if (mime == null) mime = DownloadProvider.mime(file.getName());
        if (!mime.startsWith("image/")) throw new IOException("此文件不是支持的图片格式");
        return mime;
    }
}
