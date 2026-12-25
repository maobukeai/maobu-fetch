package app.maobu.fetch;

import android.app.Activity;
import android.content.Context;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.view.TextureView;
import android.view.View;
import android.view.Window;
import android.view.WindowInsetsController;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import org.json.JSONObject;
import java.io.File;
import java.io.FileInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.StandardOpenOption;
import java.security.SecureRandom;
import java.util.Collections;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

public final class LocalPage extends WebViewClient {
    private static final String HOST = "appassets.androidplatform.net";
    static final String HOME = "https://" + HOST + "/index.html";
    private static final String LOCAL_IMAGE_PREFIX = "/local-image/";
    private static final long PREVIEW_TTL_MS = 30L * 60L * 1000L;
    private static final int MAX_PREVIEWS = 48;
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Map<String, PreviewEntry> PREVIEWS = new ConcurrentHashMap<>();
    private final Context context;
    private final LocalImages localImages;

    private static final class PreviewEntry {
        final File file;
        final String mime;
        final boolean subtitle;
        final long ownedSubtitleSize;
        final long createdAt;

        PreviewEntry(File file, String mime, boolean subtitle, long ownedSubtitleSize, long createdAt) {
            this.file = file;
            this.mime = mime;
            this.subtitle = subtitle;
            this.ownedSubtitleSize = ownedSubtitleSize;
            this.createdAt = createdAt;
        }
    }

    LocalPage(Context context) { this(context, null); }

    LocalPage(Context context, LocalImages localImages) {
        this.context = context;
        this.localImages = localImages;
    }

    static WebView create(MainActivity activity, Object bridge) {
        WebView web = new WebView(activity);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        web.setWebViewClient(new LocalPage(activity.getApplicationContext(), activity.documents.localImages));
        web.setWebChromeClient(new WebChromeClient() {
            @Override public Bitmap getDefaultVideoPoster() {
                return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
            }
        });
        web.addJavascriptInterface(bridge, "Maobu");
        return web;
    }

    static final class SafeShell {
        final LinearLayout root;
        final FrameLayout contentStage;
        final TextureView videoSurface;
        final View statusSpacer, leftSpacer, rightSpacer, bottomSpacer;
        int topPx, bottomPx;

        SafeShell(LinearLayout root, FrameLayout contentStage, TextureView videoSurface,
                  View statusSpacer, View leftSpacer, View rightSpacer, View bottomSpacer, int topPx) {
            this.root = root;
            this.contentStage = contentStage;
            this.videoSurface = videoSurface;
            this.statusSpacer = statusSpacer;
            this.leftSpacer = leftSpacer;
            this.rightSpacer = rightSpacer;
            this.bottomSpacer = bottomSpacer;
            this.topPx = topPx;
        }
    }

    static SafeShell mountSafeRoot(Activity activity, WebView web, java.util.function.BooleanSupplier isImmersive) {
        return AppUpdater.mountSafeRoot(activity, web, isImmersive);
    }

    public static void applyDialogSafeInsets(Activity activity, View dialogRoot) {
        AppUpdater.applyDialogSafeInsets(activity, dialogRoot);
    }

    @SuppressWarnings("deprecation")
    static void applySystemBars(Activity activity, SafeShell shell, WebView web, String themeMode, boolean immersive, boolean nativePlayerActive) {
        boolean sysDark = (activity.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        boolean dark = "dark".equals(themeMode) || (!"light".equals(themeMode) && sysDark);
        boolean inPip = Build.VERSION.SDK_INT >= 26 && activity.isInPictureInPictureMode();
        boolean hideBars = immersive || inPip;
        int bg = Color.parseColor(hideBars ? "#0B0C0F" : (dark ? "#181A1D" : "#FAFAFB"));
        if (shell != null) {
            shell.root.setBackgroundColor(bg);
            shell.contentStage.setBackgroundColor(nativePlayerActive ? Color.parseColor("#0B0C0F") : bg);
            shell.statusSpacer.setBackgroundColor(bg);
            shell.bottomSpacer.setBackgroundColor(bg);
            shell.leftSpacer.setBackgroundColor(bg);
            shell.rightSpacer.setBackgroundColor(bg);
            if (hideBars) AppUpdater.setSpacers(shell, 0, 0, 0, 0);
            else if (shell.topPx == 0) AppUpdater.updateSize(shell.statusSpacer, -1, shell.topPx = AppUpdater.statusBarFloorPx(activity));
        }
        if (web != null) web.setBackgroundColor(nativePlayerActive ? Color.TRANSPARENT : bg);
        Window window = activity.getWindow();
        if (Build.VERSION.SDK_INT >= 30) {
            window.setStatusBarColor(Color.TRANSPARENT);
            window.setNavigationBarColor(Color.TRANSPARENT);
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                controller.setSystemBarsAppearance((!dark && !immersive) ? mask : 0, mask);
            }
        } else {
            window.setStatusBarColor(Color.TRANSPARENT);
            window.setNavigationBarColor((Build.VERSION.SDK_INT >= 27 || dark || immersive) ? Color.TRANSPARENT : Color.parseColor("#181A1D"));
            int flags = View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
            if (!dark && !immersive) {
                flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                if (Build.VERSION.SDK_INT >= 27) flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            }
            if (immersive) flags |= View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
            window.getDecorView().setSystemUiVisibility(flags);
        }
        if (web != null && Build.VERSION.SDK_INT >= 29) web.getSettings().setForceDark(WebSettings.FORCE_DARK_OFF);
    }

    static String previewUrl(String token) {
        return "https://" + HOST + "/preview/" + token;
    }

    static String localImageUrl(String token) {
        return "https://" + HOST + LOCAL_IMAGE_PREFIX + token;
    }

    static String putToken(File canonical, String mime, boolean subtitle) {
        return putToken(canonical, mime, subtitle, 0);
    }

    static String putOwnedSubtitleToken(File canonical, long size) {
        return putToken(canonical, "text/plain", true, size);
    }

    private static String putToken(File canonical, String mime, boolean subtitle, long ownedSubtitleSize) {
        prunePreviews();
        byte[] raw = new byte[16];
        RANDOM.nextBytes(raw);
        StringBuilder token = new StringBuilder(32);
        for (byte b : raw) token.append(String.format(Locale.ROOT, "%02x", b));
        String key = token.toString();
        PREVIEWS.put(key, new PreviewEntry(canonical, mime, subtitle, ownedSubtitleSize, System.currentTimeMillis()));
        return key;
    }

    static JSONObject registerPreview(Context context, File file) throws Exception {
        File canonical = file.getCanonicalFile();
        DownloadProvider.uriFor(context, canonical);
        String mime = allowedPreviewMime(canonical.getName());
        if (mime == null) throw new IOException("此文件类型暂不支持内置预览，请使用「打开文件」");
        String kind = mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "video" : "audio";
        String key = putToken(canonical, mime, false);
        return NativeEngine.args("token", key, "url", previewUrl(key),
                "mime", mime, "kind", kind, "size", canonical.length());
    }

    static JSONObject registerThumbnail(Context context, File mediaFile, int maxSize) throws Exception {
        return LocalMediaIndex.registerThumbnail(context, mediaFile, maxSize);
    }

    static long clearThumbnailCache(Context context) throws IOException {
        return LocalMediaIndex.clearThumbnailCache(context);
    }

    static String readSubtitle(String token) throws IOException {
        if (token == null || !token.matches("[0-9a-f]{32}")) throw new IOException("字幕令牌无效");
        PreviewEntry entry = PREVIEWS.get(token);
        if (entry == null || !entry.subtitle || !entry.file.isFile()
                || System.currentTimeMillis() - entry.createdAt > PREVIEW_TTL_MS) {
            throw new IOException("字幕令牌已失效，请重新加载");
        }
        if (entry.ownedSubtitleSize > 0) return readOwnedSubtitle(entry);
        long len = entry.file.length();
        if (len <= 0 || len > LocalMediaIndex.MAX_SUBTITLE_BYTES) throw new IOException("字幕文件体积无效");
        return new String(Files.readAllBytes(entry.file.toPath()), StandardCharsets.UTF_8);
    }

    private static String readOwnedSubtitle(PreviewEntry entry) throws IOException {
        if (!LocalMediaIndex.isOwnedSubtitle(entry.file, entry.ownedSubtitleSize)) {
            throw new IOException("字幕文件已移动、修改或不完整，请重新打开视频");
        }
        try (FileChannel channel = FileChannel.open(entry.file.toPath(), StandardOpenOption.READ, LinkOption.NOFOLLOW_LINKS)) {
            ByteBuffer data = ByteBuffer.allocate((int) entry.ownedSubtitleSize);
            while (data.hasRemaining() && channel.read(data) > 0) { /* Read only the verified length. */ }
            if (data.hasRemaining() || channel.size() != entry.ownedSubtitleSize) {
                throw new IOException("字幕文件长度已变化，请重新打开视频");
            }
            return new String(data.array(), StandardCharsets.UTF_8);
        }
    }

    static void releasePreview(String token) {
        if (token != null && !token.isEmpty()) PREVIEWS.remove(token);
    }

    static void clearPreviews() { PREVIEWS.clear(); }

    private static void prunePreviews() {
        long now = System.currentTimeMillis();
        PREVIEWS.entrySet().removeIf(e -> now - e.getValue().createdAt > PREVIEW_TTL_MS || !e.getValue().file.isFile());
        while (PREVIEWS.size() >= MAX_PREVIEWS) {
            String oldestKey = null;
            long oldest = Long.MAX_VALUE;
            for (Map.Entry<String, PreviewEntry> entry : PREVIEWS.entrySet()) {
                if (entry.getValue().createdAt < oldest) {
                    oldest = entry.getValue().createdAt;
                    oldestKey = entry.getKey();
                }
            }
            if (oldestKey == null) break;
            PREVIEWS.remove(oldestKey);
        }
    }

    static String extOf(String name) {
        int dot = name.lastIndexOf('.');
        return dot < 0 ? "" : name.substring(dot + 1).toLowerCase(Locale.ROOT);
    }

    static String allowedPreviewMime(String name) {
        switch (extOf(name)) {
            case "jpg": case "jpeg": return "image/jpeg";
            case "png": return "image/png";
            case "webp": return "image/webp";
            case "gif": return "image/gif";
            case "bmp": return "image/bmp";
            case "avif": return "image/avif";
            case "mp4": case "m4v": return "video/mp4";
            case "webm": return "video/webm";
            case "mkv": return "video/x-matroska";
            case "mov": return "video/quicktime";
            case "ts": return "video/mp2t";
            case "flv": return "video/x-flv";
            case "mp3": return "audio/mpeg";
            case "m4a": return "audio/mp4";
            case "ogg": case "opus": return "audio/ogg";
            case "wav": return "audio/wav";
            case "aac": return "audio/aac";
            case "flac": return "audio/flac";
            default: return null;
        }
    }

    @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) { return true; }

    @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        Uri uri = request.getUrl();
        String path = uri.getPath();
        if ("https".equals(uri.getScheme()) && HOST.equals(uri.getHost()) && path != null) {
            if (path.equals("/index.html") || path.matches("/assets/[a-zA-Z0-9_.-]+")) {
                String type = path.endsWith(".js") ? "application/javascript" :
                        path.endsWith(".css") ? "text/css" : path.endsWith(".svg") ? "image/svg+xml" :
                        path.endsWith(".png") ? "image/png" : "text/html";
                try {
                    return new WebResourceResponse(type, "UTF-8", context.getAssets().open(path.substring(1)));
                } catch (IOException ignored) { /* Explicit 404 below. */ }
            } else if (path.matches("/preview/[0-9a-f]{32}")) {
                return servePreview(path.substring("/preview/".length()), request.getRequestHeaders());
            } else if (localImages != null && !request.isForMainFrame() && "GET".equals(request.getMethod())
                    && path.matches(LOCAL_IMAGE_PREFIX + "[0-9a-f-]{36}")) {
                WebResourceResponse response = localImages.serve(path.substring(LOCAL_IMAGE_PREFIX.length()));
                if (response != null) return response;
            }
        }
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", Collections.emptyMap(), null);
    }

    private WebResourceResponse servePreview(String token, Map<String, String> requestHeaders) {
        PreviewEntry entry = PREVIEWS.get(token);
        if (entry == null || System.currentTimeMillis() - entry.createdAt > PREVIEW_TTL_MS || !entry.file.isFile()) {
            PREVIEWS.remove(token);
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", Collections.emptyMap(), null);
        }
        if (entry.ownedSubtitleSize > 0) {
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", Collections.emptyMap(), null);
        }
        long total = entry.file.length();
        if (total <= 0) return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", Collections.emptyMap(), null);
        String rangeHeader = null;
        if (requestHeaders != null) {
            for (Map.Entry<String, String> h : requestHeaders.entrySet()) {
                if ("range".equalsIgnoreCase(h.getKey())) { rangeHeader = h.getValue(); break; }
            }
        }
        Map<String, String> headers = new HashMap<>();
        headers.put("Accept-Ranges", "bytes");
        headers.put("Cache-Control", "no-store");
        headers.put("X-Content-Type-Options", "nosniff");
        if (!entry.mime.startsWith("video/") && !entry.mime.startsWith("audio/")) {
            headers.put("Content-Security-Policy", "default-src 'none'; sandbox");
        }
        try {
            long start = 0, end = total - 1;
            boolean partial = false;
            if (rangeHeader != null && rangeHeader.toLowerCase(Locale.ROOT).startsWith("bytes=")) {
                String spec = rangeHeader.substring(6).split(",")[0].trim();
                int dash = spec.indexOf('-');
                if (dash < 0) return rangeError(total, headers);
                String first = spec.substring(0, dash).trim(), second = spec.substring(dash + 1).trim();
                if (first.isEmpty()) {
                    long suffix = Long.parseLong(second);
                    if (suffix <= 0) return rangeError(total, headers);
                    start = Math.max(0, total - suffix);
                } else {
                    start = Long.parseLong(first);
                    if (!second.isEmpty()) end = Math.min(total - 1, Long.parseLong(second));
                }
                if (start < 0 || start > end || start >= total) return rangeError(total, headers);
                partial = true;
            }
            long length = end - start + 1;
            FileInputStream raw = new FileInputStream(entry.file);
            if (start > 0) {
                try { raw.getChannel().position(start); }
                catch (IOException seekFailure) {
                    try { raw.close(); } catch (IOException ignoredClose) { /* Best-effort close. */ }
                    throw seekFailure;
                }
            }
            InputStream stream = new BoundedInputStream(raw, length);
            headers.put("Content-Length", String.valueOf(length));
            String encoding = entry.subtitle ? "UTF-8" : null;
            if (partial) {
                headers.put("Content-Range", "bytes " + start + "-" + end + "/" + total);
                return new WebResourceResponse(entry.mime, encoding, 206, "Partial Content", headers, stream);
            }
            return new WebResourceResponse(entry.mime, encoding, 200, "OK", headers, stream);
        } catch (IOException | NumberFormatException ignored) {
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", Collections.emptyMap(), null);
        }
    }

    private static WebResourceResponse rangeError(long total, Map<String, String> headers) {
        headers.put("Content-Range", "bytes */" + total);
        return new WebResourceResponse("text/plain", "UTF-8", 416, "Range Not Satisfiable", headers, null);
    }

    private static final class BoundedInputStream extends FilterInputStream {
        private long remaining;
        BoundedInputStream(InputStream in, long length) { super(in); this.remaining = length; }
        @Override public int read() throws IOException {
            if (remaining <= 0) return -1;
            int value = super.read();
            if (value >= 0) remaining--;
            return value;
        }
        @Override public int read(byte[] b, int off, int len) throws IOException {
            if (remaining <= 0) return -1;
            int n = super.read(b, off, (int) Math.min(len, remaining));
            if (n > 0) remaining -= n;
            return n;
        }
    }
}
