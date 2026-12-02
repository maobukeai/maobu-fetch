package app.maobu.fetch.media;

import android.webkit.WebResourceRequest;
import java.net.URI;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

/** A bounded, in-memory list of manifests from the current page. No cookies or bodies are read. */
final class PlaybackRequests {
    private static final Pattern AD = Pattern.compile("(?:^|[/.\\-_])(?:ads?|advertising|preroll|vast)(?:[/.\\-_]|$)", Pattern.CASE_INSENSITIVE);
    private final LinkedHashMap<String,String> manifests = new LinkedHashMap<>();
    private URI page;

    synchronized void reset(String url) {
        page = MediaLinks.web(url);
        manifests.clear();
    }

    synchronized void observe(WebResourceRequest request) {
        if (page == null || request.isForMainFrame() || !"GET".equals(request.getMethod())) return;
        String url = request.getUrl().toString();
        URI uri = MediaLinks.web(url);
        if (uri == null || url.length() > 8192 || AD.matcher(uri.getHost() + uri.getPath()).find()) return;
        String path = uri.getPath().toLowerCase(Locale.ROOT);
        String kind = path.endsWith(".mpd") ? "dash" : path.endsWith(".m3u8") ? "hls" : "";
        if (kind.isEmpty()) return;
        // The cross-origin default can reduce Referer to the document's origin.
        // Require that origin, and when a path is provided, the particular document.
        String ref = "";
        for (Map.Entry<String,String> header : request.getRequestHeaders().entrySet()) {
            if ("Referer".equalsIgnoreCase(header.getKey())) { ref = header.getValue(); break; }
        }
        URI document = MediaLinks.web(ref);
        if (document == null || !document.getScheme().equalsIgnoreCase(page.getScheme())
            || !document.getRawAuthority().equalsIgnoreCase(page.getRawAuthority())
            || (!document.getPath().equals("/") && !document.getPath().equals(page.getPath()))) return;
        if (manifests.size() >= 32 && !manifests.containsKey(url)) manifests.remove(manifests.keySet().iterator().next());
        manifests.put(url,kind);
    }

    synchronized void append(List<MediaChoice> items, String title) {
        for (Map.Entry<String,String> entry : manifests.entrySet()) {
            URI candidate = MediaLinks.web(entry.getKey());
            if (candidate == null) continue;
            String kind = entry.getValue();
            String path = candidate.getPath();
            String name = path.substring(path.lastIndexOf('/') + 1);
            String label = kind.toUpperCase(Locale.ROOT) + " · " + candidate.getHost() + "/" + name.substring(0, Math.min(48, name.length()));
            MediaChoice.add(items, entry.getKey(), MediaLinks.filename(title, kind.equals("hls") ? "ts" : "mp4"), label, kind);
        }
    }
}
