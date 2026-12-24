package app.maobu.fetch.media;

import org.json.JSONArray;
import org.json.JSONObject;
import java.util.List;

final class TweetSyndicationChecks {
    private static final String ID = "1349794411333394432";
    private static final String PAGE = "https://x.com/i/status/" + ID;
    private static final String MP4 = "https://video.twimg.com/vid/480x270/clip.mp4";
    private static final String HLS = "https://video.twimg.com/movie.m3u8";
    private static final String PHOTO = "https://pbs.twimg.com/media/fixture.png";

    static void verify() throws Exception {
        cardUsesOnlyReferencedMedia();
        mixedPostKeepsAttachmentGroups();
        restrictedMediaRequiresOfficialConfirmation();
        drmIsTerminal();
    }

    private static void cardUsesOnlyReferencedMedia() throws Exception {
        JSONObject extra = new JSONObject().put("type", "photo")
            .put("media_url_https", "https://pbs.twimg.com/media/other.png").put("has_drm", true);
        JSONObject mixed = card(new JSONObject().put("video", video()).put("detached", extra).put("image", photo()));
        checkMixed(formats(post().put("card", mixed)));

        JSONObject detached = new JSONObject().put("media_entities", new JSONObject().put("video", video()));
        List<PlatformMedia.Format> fallback = formats(post()
            .put("card", wrapCard(detached)).put("video", videoInfo()));
        check(fallback.size() == 2 && "video-1".equals(fallback.get(0).group),
            "卡片缺少引用时应只采用同帖视频");
    }

    private static void mixedPostKeepsAttachmentGroups() throws Exception {
        checkMixed(formats(post().put("mediaDetails", new JSONArray().put(photo()).put(video()))
            .put("quoted_tweet", post().put("mediaDetails", new JSONArray().put(photo())))));
    }

    private static void restrictedMediaRequiresOfficialConfirmation() throws Exception {
        for (String key : new String[]{"ext_media_availability", "mediaAvailability"}) {
            JSONObject restricted = video().put(key, new JSONObject().put("status", "Unavailable"));
            List<PlatformMedia.Format> result = formats(post().put("mediaDetails", new JSONArray().put(photo()).put(restricted))
                .put("video", videoInfo()));
            check(result.isEmpty(), "媒体不可用时不能返回已解析的部分内容或改用候补直链");
        }
        JSONObject restricted = video().put("sensitive_media_warning", new JSONObject().put("adult_content", true));
        check(formats(post().put("card", card(new JSONObject().put("image", photo()).put("video", restricted)))).isEmpty(),
            "卡片敏感内容应由用户在 X 原帖确认");
    }

    private static void drmIsTerminal() throws Exception {
        requireDrm(post().put("has_drm", true));
        requireDrm(post().put("video", videoInfo().put("drm", new JSONObject())));
        JSONObject variant = new JSONObject().put("content_type", "video/mp4").put("url", MP4).put("is_drm", true);
        JSONObject restricted = video().put("video_info", new JSONObject().put("variants", new JSONArray().put(variant)));
        requireDrm(post().put("card", card(new JSONObject().put("video", restricted))));
    }

    private static JSONObject post() throws Exception {
        return new JSONObject().put("id_str", ID).put("text", "X fixture");
    }

    private static JSONObject photo() throws Exception {
        return new JSONObject().put("type", "photo").put("media_url_https", PHOTO);
    }

    private static JSONObject video() throws Exception {
        return new JSONObject().put("type", "video").put("video_info", videoInfo());
    }

    private static JSONObject videoInfo() throws Exception {
        return new JSONObject().put("variants", new JSONArray()
            .put(new JSONObject().put("content_type", "video/mp4").put("bitrate", 900).put("url", MP4))
            .put(new JSONObject().put("content_type", "application/x-mpegURL").put("url", HLS)));
    }

    private static JSONObject card(JSONObject entities) throws Exception {
        JSONObject objects = new JSONObject().put("details", component("details", "detached"))
            .put("image_component", component("media", "image")).put("video_component", component("media", "video"));
        return wrapCard(new JSONObject().put("components", new JSONArray().put("image_component").put("details").put("video_component"))
            .put("component_objects", objects).put("media_entities", entities));
    }

    private static JSONObject component(String type, String reference) throws Exception {
        return new JSONObject().put("type", type).put("data", new JSONObject().put("id", reference));
    }

    private static JSONObject wrapCard(JSONObject data) throws Exception {
        return new JSONObject().put("binding_values", new JSONObject()
            .put("unified_card", new JSONObject().put("string_value", data.toString())));
    }

    private static List<PlatformMedia.Format> formats(JSONObject tweet) {
        return TweetMedia.publicPost(tweet, ID, PAGE).formats;
    }

    private static void requireDrm(JSONObject tweet) {
        try {
            formats(tweet);
        } catch (XMediaAccess.Drm expected) {
            return;
        }
        throw new AssertionError("DRM 媒体未明确拒绝");
    }

    private static void checkMixed(List<PlatformMedia.Format> formats) {
        check(formats.size() == 3 && MP4.equals(formats.get(0).url) && formats.get(0).label.contains("480×270"),
            "X 混合媒体未保留原视频或读入了无关媒体");
        check(formats.stream().filter(f -> "video-2".equals(f.group)).count() == 2
                && formats.stream().anyMatch(f -> HLS.equals(f.url) && "hls".equals(f.kind))
                && formats.stream().anyMatch(f -> (PHOTO + "?name=orig").equals(f.url) && "image-1".equals(f.group)),
            "卡片或帖子的分组与媒体顺序不正确");
    }

    private static void check(boolean condition, String error) {
        if (!condition) throw new AssertionError(error);
    }
}
