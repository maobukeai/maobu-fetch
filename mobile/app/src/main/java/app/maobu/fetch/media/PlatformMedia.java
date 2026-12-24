package app.maobu.fetch.media;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONObject;

/** Signed playback URLs stay in the native session. The UI receives only labels and selection IDs. */
public final class PlatformMedia {
    private PlatformMedia() {}

    private static JSONObject namingFields(JSONObject source) {
        if (source == null) return null;
        Map<String, String> fields = new HashMap<>();
        for (String key : new String[]{"title", "author", "uploader", "uploader_id", "date", "upload_date", "id", "channel", "bvid", "display_id"}) {
            String value = source.optString(key);
            if (!value.isEmpty()) fields.put(key, value.substring(0, value.offsetByCodePoints(0, Math.min(240, value.codePointCount(0, value.length())))));
        }
        return new JSONObject(fields);
    }

    public interface Cancel { void cancel(); }
    public interface Callback {
        void success(Result result);
        void failure(String message);
        void access(String officialUrl, String message);
        void cancelled();
        default void resolvedSpace(String page) { failure("请粘贴 X Spaces 的完整链接"); }
    }

    public static final class Format {
        public final String label, filename, url, audioUrl, kind;
        public final int height;
        public final long bitrate;
        public boolean live;
        public int rank;
        public int width;
        public String referer = "", group = "", userAgent = "";
        public JSONObject namingMetadata;
        private List<String> videoAlternates = Collections.emptyList(), audioAlternates = Collections.emptyList();
        public Format(String label, String filename, String url, String audioUrl, String kind, int height, long bitrate) {
            this.label = label;
            this.filename = filename;
            this.url = url;
            this.audioUrl = audioUrl == null ? "" : audioUrl;
            this.kind = kind;
            this.height = Math.max(0, height);
            this.bitrate = Math.max(0L, bitrate);
        }
        public Format withQuality(int quality) { rank = quality; return this; }
        public Format withWidth(int value) { width = Math.max(0, value); return this; }
        public Format asLive() { live = true; return this; }
        public Format withReferer(String page) { referer = page; return this; }
        public Format withGroup(String value) { group = value; return this; }
        public Format withUserAgent(String value) { userAgent = value; return this; }
        public Format withNamingMetadata(JSONObject value) { namingMetadata = namingFields(value); return this; }
        public Format withAlternates(List<String> alternates) {
            if (alternates == null || alternates.isEmpty()) return this;
            List<String> copy = new ArrayList<>();
            for (String candidate : alternates) {
                if (candidate != null && !candidate.isEmpty() && !candidate.equals(url) && !copy.contains(candidate) && copy.size() < 7) {
                    copy.add(candidate);
                }
            }
            if (!copy.isEmpty()) videoAlternates = Collections.unmodifiableList(copy);
            return this;
        }
        Format withTrackAlternates(List<String> video, List<String> audio) {
            videoAlternates = Collections.unmodifiableList(new ArrayList<>(video));
            audioAlternates = Collections.unmodifiableList(new ArrayList<>(audio));
            return this;
        }
        public List<String> videoAlternates() { return videoAlternates; }
        public List<String> audioAlternates() { return audioAlternates; }
    }

    public static final class Episode {
        public final String id, label;
        public final boolean current;
        public Episode(String id, String label, boolean current) {
            this.id = id; this.label = label; this.current = current;
        }
    }

    public static final class Result {
        public final String page, title;
        public String accessUrl = "", notice = "", source = "";
        public JSONObject namingMetadata;
        public boolean omitAccountHeaders;
        public boolean anonymous;
        Result asAnonymous() { anonymous=true;return this; }
        Result withoutAccountHeaders() { omitAccountHeaders=true;return this; }
        public Result withNamingMetadata(JSONObject value) { namingMetadata = namingFields(value); return this; }
        public Result withAccess(String officialUrl, String message) {
            accessUrl = officialUrl;
            notice = message;
            return this;
        }
        public final List<Format> formats;
        public final List<Episode> episodes;
        public Result(String page, String title, List<Format> formats, List<Episode> episodes) {
            this(page, title, formats, episodes, true);
        }
        Result(String page, String title, List<Format> formats, List<Episode> episodes, boolean sortByQuality) {
            this.page = page;
            this.title = title;
            List<Format> sorted = new ArrayList<>(formats);
            if (sortByQuality) sorted.sort(Comparator.comparingInt((Format f) -> f.height)
                    .thenComparingInt(f -> f.rank)
                    .thenComparingLong(f -> f.bitrate)
                    .thenComparingInt(f -> "http".equals(f.kind) ? 1 : 0).reversed());
            this.formats = Collections.unmodifiableList(sorted);
            this.episodes = Collections.unmodifiableList(new ArrayList<>(episodes));
        }
    }
}
