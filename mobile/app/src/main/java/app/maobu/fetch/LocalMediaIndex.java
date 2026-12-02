package app.maobu.fetch;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaMetadataRetriever;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;

/** Safe sibling subtitle discovery and downsampled thumbnail extraction for LocalPage. */
final class LocalMediaIndex {
    static final long MAX_SUBTITLE_BYTES = 4L * 1024L * 1024L;

    private LocalMediaIndex() {}

    static JSONObject taskSubtitles(Context context, JSONObject args) throws Exception {
        JSONObject source = (JSONObject) NativeEngine.run("task_subtitle_paths", args);
        File media = new File(source.getString("media"));
        JSONArray attachments = source.optJSONArray("attachments");
        return attachments == null ? scanSubtitles(context, media) : ownedSubtitles(context, media, attachments);
    }

    private static JSONObject ownedSubtitles(Context context, File media, JSONArray attachments) throws Exception {
        DownloadProvider.uriFor(context, media);
        String mediaStem = stemOf(media.getName()).toLowerCase(Locale.ROOT);
        JSONArray items = new JSONArray();
        for (int i = 0; i < attachments.length(); i++) {
            JSONObject attachment = attachments.getJSONObject(i);
            File file = new File(attachment.getString("path"));
            long size = attachment.getLong("size");
            if (!media.getParentFile().equals(file.getParentFile()) || !isOwnedSubtitle(file, size)) continue;
            String name = file.getName();
            String token = LocalPage.putOwnedSubtitleToken(file, size);
            items.put(NativeEngine.args("name", name, "ext", LocalPage.extOf(name),
                    "language", guessLanguage(name, mediaStem), "token", token, "size", size));
        }
        return NativeEngine.args("items", items, "subtitles", items);
    }

    static boolean isOwnedSubtitle(File file, long size) throws IOException {
        return size > 0 && size <= MAX_SUBTITLE_BYTES && file.equals(file.getCanonicalFile())
                && Files.isRegularFile(file.toPath(), LinkOption.NOFOLLOW_LINKS) && file.length() == size;
    }

    static JSONObject scanSubtitles(Context context, File mediaFile) throws Exception {
        File canonical = mediaFile.getCanonicalFile();
        DownloadProvider.uriFor(context, canonical);
        File root = DownloadProvider.directory(context);
        String rootPrefix = root.getPath() + File.separator;
        File parent = canonical.getParentFile();
        JSONArray items = new JSONArray();
        if (parent != null && parent.isDirectory()) {
            File[] siblings = parent.listFiles();
            if (siblings != null) {
                String mediaStem = stemOf(canonical.getName()).toLowerCase(Locale.ROOT);
                List<File> matches = new ArrayList<>();
                for (File child : siblings) {
                    Path p = child.toPath();
                    if (!Files.isRegularFile(p, LinkOption.NOFOLLOW_LINKS)) continue;
                    String ext = LocalPage.extOf(child.getName());
                    if (!"srt".equals(ext) && !"vtt".equals(ext) && !"ass".equals(ext)) continue;
                    File canonChild = child.getCanonicalFile();
                    if (!canonChild.getPath().startsWith(rootPrefix)) continue;
                    long len = canonChild.length();
                    if (len <= 0 || len > MAX_SUBTITLE_BYTES) continue;
                    matches.add(canonChild);
                }
                matches.sort(Comparator.comparingInt((File f) ->
                        stemOf(f.getName()).toLowerCase(Locale.ROOT).startsWith(mediaStem) ? 0 : 1)
                        .thenComparing(File::getName, String.CASE_INSENSITIVE_ORDER));
                for (int i = 0; i < Math.min(20, matches.size()); i++) {
                    File sub = matches.get(i);
                    String ext = LocalPage.extOf(sub.getName());
                    String mime = "vtt".equals(ext) ? "text/vtt" : "text/plain";
                    String key = LocalPage.putToken(sub, mime, true);
                    items.put(NativeEngine.args("name", sub.getName(), "ext", ext,
                            "language", guessLanguage(sub.getName(), mediaStem),
                            "token", key, "url", LocalPage.previewUrl(key),
                            "size", sub.length()));
                }
            }
        }
        return NativeEngine.args("items", items, "subtitles", items);
    }

    static JSONObject registerThumbnail(Context context, File mediaFile, int maxSize) throws Exception {
        File canonical = mediaFile.getCanonicalFile();
        DownloadProvider.uriFor(context, canonical);
        String mime = LocalPage.allowedPreviewMime(canonical.getName());
        if (mime == null) {
            return NativeEngine.args("token", "", "url", "", "width", 0, "height", 0, "duration_ms", 0);
        }
        int bound = Math.max(64, Math.min(720, maxSize <= 0 ? 360 : maxSize));
        if (mime.startsWith("audio/")) {
            long dur = probeAudioDuration(canonical);
            return NativeEngine.args("token", "", "url", "", "width", 0, "height", 0, "duration_ms", dur);
        }
        File cacheDir = new File(context.getCacheDir(), "thumbs");
        if (!cacheDir.isDirectory()) cacheDir.mkdirs();
        File cached = new File(cacheDir, thumbKey(canonical, bound) + ".jpg").getCanonicalFile();
        int width = 0, height = 0;
        long durationMs = 0;
        if (mime.startsWith("image/")) {
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(canonical.getPath(), opts);
            width = Math.max(0, opts.outWidth);
            height = Math.max(0, opts.outHeight);
            if (!cached.isFile() || cached.length() <= 0) {
                writeImageThumb(canonical, cached, opts.outWidth, opts.outHeight, bound);
            }
        } else {
            long[] meta = writeVideoThumb(canonical, cached, bound, !cached.isFile() || cached.length() <= 0);
            width = (int) meta[0];
            height = (int) meta[1];
            durationMs = meta[2];
        }
        if (!cached.isFile() || cached.length() <= 0) {
            return NativeEngine.args("token", "", "url", "", "width", width, "height", height, "duration_ms", durationMs);
        }
        String key = LocalPage.putToken(cached, "image/jpeg", false);
        return NativeEngine.args("token", key, "url", LocalPage.previewUrl(key),
                "width", width, "height", height, "duration_ms", durationMs);
    }

    static long clearThumbnailCache(Context context) throws IOException {
        File root = new File(context.getCacheDir(), "thumbs").getCanonicalFile();
        String prefix = root.getPath() + File.separator;
        long cleared = 0;
        if (root.isDirectory()) {
            File[] files = root.listFiles();
            if (files != null) {
                for (File child : files) {
                    Path p = child.toPath();
                    if (!Files.isRegularFile(p, LinkOption.NOFOLLOW_LINKS)) continue;
                    File canon = child.getCanonicalFile();
                    if (!canon.getPath().startsWith(prefix)) continue;
                    long len = canon.length();
                    if (Files.deleteIfExists(p)) cleared += len;
                }
            }
        }
        return cleared;
    }

    private static long probeAudioDuration(File file) {
        MediaMetadataRetriever retriever = new MediaMetadataRetriever();
        try {
            retriever.setDataSource(file.getPath());
            return parseLong(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION));
        } catch (Exception ignored) {
            return 0L;
        } finally {
            try { retriever.release(); } catch (Exception ignored) { /* Best-effort release. */ }
        }
    }

    private static void writeImageThumb(File source, File target, int w, int h, int bound) {
        if (w <= 0 || h <= 0) return;
        int sample = 1;
        while ((w / (sample * 2)) >= bound && (h / (sample * 2)) >= bound) sample *= 2;
        BitmapFactory.Options decode = new BitmapFactory.Options();
        decode.inSampleSize = sample;
        Bitmap bmp = BitmapFactory.decodeFile(source.getPath(), decode);
        if (bmp != null) saveScaledBitmap(bmp, target, bound);
    }

    private static long[] writeVideoThumb(File source, File target, int bound, boolean needFrame) {
        long[] meta = new long[3];
        MediaMetadataRetriever retriever = new MediaMetadataRetriever();
        try {
            retriever.setDataSource(source.getPath());
            meta[0] = parseLong(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
            meta[1] = parseLong(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
            meta[2] = parseLong(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION));
            if (needFrame) {
                Bitmap frame = retriever.getFrameAtTime(-1, MediaMetadataRetriever.OPTION_CLOSEST_SYNC);
                if (frame != null) saveScaledBitmap(frame, target, bound);
            }
        } catch (Exception ignored) {
            // Unsupported codec or container falls back cleanly without crashing.
        } finally {
            try { retriever.release(); } catch (Exception ignored) { /* Best-effort release. */ }
        }
        return meta;
    }

    private static void saveScaledBitmap(Bitmap bmp, File target, int bound) {
        Bitmap scaled = bmp;
        try {
            int maxDim = Math.max(bmp.getWidth(), bmp.getHeight());
            if (maxDim > bound && maxDim > 0) {
                float ratio = (float) bound / (float) maxDim;
                int nw = Math.max(1, Math.round(bmp.getWidth() * ratio));
                int nh = Math.max(1, Math.round(bmp.getHeight() * ratio));
                scaled = Bitmap.createScaledBitmap(bmp, nw, nh, true);
            }
            try (FileOutputStream out = new FileOutputStream(target)) {
                scaled.compress(Bitmap.CompressFormat.JPEG, 80, out);
            }
        } catch (Exception ignored) {
            // Skip caching if storage is temporarily full.
        } finally {
            if (scaled != bmp) scaled.recycle();
            bmp.recycle();
        }
    }

    private static String thumbKey(File file, int bound) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        String sig = file.getPath() + "|" + file.length() + "|" + file.lastModified() + "|" + bound;
        byte[] hash = md.digest(sig.getBytes(StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder(32);
        for (int i = 0; i < 16; i++) sb.append(String.format(Locale.ROOT, "%02x", hash[i]));
        return sb.toString();
    }

    private static long parseLong(String value) {
        if (value == null || value.isEmpty()) return 0L;
        try { return Math.max(0L, Long.parseLong(value.trim())); }
        catch (NumberFormatException ignored) { return 0L; }
    }

    private static String stemOf(String name) {
        int dot = name.lastIndexOf('.');
        return dot <= 0 ? name : name.substring(0, dot);
    }

    private static String guessLanguage(String subName, String mediaStem) {
        String subStem = stemOf(subName);
        if (subStem.toLowerCase(Locale.ROOT).startsWith(mediaStem + ".")) {
            return subStem.substring(mediaStem.length() + 1);
        }
        int dot = subStem.lastIndexOf('.');
        return dot > 0 && subStem.length() - dot <= 8 ? subStem.substring(dot + 1) : "";
    }
}
