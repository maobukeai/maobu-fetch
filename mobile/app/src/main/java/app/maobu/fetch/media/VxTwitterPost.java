package app.maobu.fetch.media;

import org.json.JSONArray;
import org.json.JSONObject;
import java.net.URI;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

/** Independent public fallback parser for VxTwitter status payloads. Only reads own media_extended. */
final class VxTwitterPost {
    private VxTwitterPost() {}

    static PlatformMedia.Result parse(JSONObject body, String id, String page) {
        if (!id.equals(body.optString("tweetID", ""))) {
            throw new IllegalArgumentException("VxTwitter 返回的帖子编号不匹配，请重试或打开 X 原帖");
        }
        if (Boolean.TRUE.equals(body.opt("possibly_sensitive")) || body.optJSONObject("tombstone") != null) {
            throw new XMediaAccess.NeedsAccount();
        }
        XMediaAccess.requireNoDrm(body);
        String title = TweetMedia.title(body.optString("text", ""), id);
        JSONArray list = body.optJSONArray("media_extended");
        List<PlatformMedia.Format> formats = new ArrayList<>();
        if (list != null) {
            int count = Math.min(list.length(), 16);
            for (int i = 0; i < count; i++) {
                JSONObject item = list.optJSONObject(i);
                if (item == null) continue;
                XMediaAccess.requireNoDrm(item);
                int group = i + 1;
                String type = item.optString("type", "").toLowerCase(Locale.ROOT);
                String primary = item.optString("url", "");
                if ("image".equals(type) || "photo".equals(type)) {
                    if (FxEmbedLinks.photo(primary)) TweetMedia.addPhoto(formats, primary, title, group);
                } else if ("video".equals(type) || "gif".equals(type) || "animated_gif".equals(type)) {
                    URI uri = FxEmbedLinks.video(item, primary);
                    if (uri == null) continue;
                    String path = uri.getPath().toLowerCase(Locale.ROOT);
                    boolean hls = path.endsWith(".m3u8");
                    boolean mp4 = path.endsWith(".mp4");
                    if (!hls && !mp4) continue;
                    JSONObject size = item.optJSONObject("size");
                    int width = hls ? 0 : dimension(size != null ? size : item, "width");
                    int height = hls ? 0 : dimension(size != null ? size : item, "height");
                    TweetMedia.addVideo(formats, primary, title, group, item.optLong("bitrate", 0),
                            hls ? "hls" : "http", width, height);
                }
            }
        }
        if (formats.isEmpty()) {
            throw new IllegalArgumentException("VxTwitter 未返回这条帖子的可下载媒体，请重试或打开 X 原帖");
        }
        PlatformMedia.Result result = new PlatformMedia.Result(page, title, formats, Collections.emptyList())
                .withoutAccountHeaders();
        result.source = "VxTwitter";
        return result;
    }

    static String status(int code) {
        if (code >= 300 && code < 400) return "VxTwitter 返回了重定向，请稍后重试或打开 X 原帖";
        switch (code) {
            case 401: case 403: case 451: return "VxTwitter 无权读取这条帖子，请打开 X 原帖核对访问权限";
            case 404: case 410: return "VxTwitter 未找到这条帖子，请重试或打开 X 原帖";
            case 429: return "VxTwitter 请求过多，请稍后重试或打开 X 原帖";
            default: return "VxTwitter 暂时无法读取这条帖子，请重试或打开 X 原帖";
        }
    }

    private static int dimension(JSONObject obj, String key) {
        if (obj == null) return 0;
        int value = obj.optInt(key, 0);
        return value > 0 && value <= 32768 ? value : 0;
    }
}
