package app.maobu.fetch.media;

import java.util.List;

public final class MediaChoice {
    public final String url;
    public final String name;
    final String label;
    public final String kind;
    final String audioUrl;

    MediaChoice(String url, String name, String label, String kind) {
        this(url,name,label,kind,"");
    }

    private MediaChoice(String url, String name, String label, String kind, String audioUrl) {
        this.url = url;
        this.name = name;
        this.label = label;
        this.kind = "hls".equals(kind) || "dash".equals(kind) || "tracks".equals(kind) ? kind : "http";
        this.audioUrl = audioUrl;
    }

    public String referer(String sourcePage) { return MediaLinks.referer(sourcePage, url); }

    boolean isImage() {
        return name.matches("(?i).*\\.(?:jpe?g|png|webp|avif|gif)$");
    }

    static void add(List<MediaChoice> target, String url, String name, String label, String kind) {
        add(target,url,name,label,kind,"");
    }

    static void add(List<MediaChoice> target, String url, String name, String label, String kind, String audioUrl) {
        if (MediaLinks.web(url) == null || target.size() >= 128) return;
        if ("tracks".equals(kind) && (MediaLinks.web(audioUrl) == null || audioUrl.equals(url))) return;
        for (MediaChoice choice : target) if (choice.url.equals(url)) return;
        target.add(new MediaChoice(url, name, label, kind, audioUrl));
    }

    void select(MediaResolver.Listener listener, String page, String ua) {
        if ("tracks".equals(kind)) listener.onTracks(url,audioUrl,name,page,ua);
        else listener.onMedia(url,name,MediaLinks.referer(page,url),ua,kind);
    }
}
