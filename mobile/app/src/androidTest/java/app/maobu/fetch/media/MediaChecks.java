package app.maobu.fetch.media;

import java.nio.charset.StandardCharsets;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

/** Exercises the same parser used by the Android sharing flow with Android's own JSON implementation. */
public final class MediaChecks {
    private MediaChecks() {}

    public static void verify() throws Exception {
        String postId = "1349794411333394432";
        StringBuilder title = new StringBuilder();
        for (int i = 0; i < 80; i++) title.append("猫🐾");
        JSONObject tweet = new JSONObject().put("id_str", postId).put("text", title.toString());
        JSONArray images = new JSONArray();
        images.put(photo("https://pbs.twimg.com/first.jpg"));
        images.put(photo("https://pbs.twimg.com/second?format=png&name=small"));
        images.put(photo("https://twimg.com.example.com/other.jpg"));
        tweet.put("mediaDetails", images);
        List<MediaChoice> choices = TweetMedia.parse(tweet.toString(), postId);
        check(choices.size() == 2, "图集的数量或来源域不正确");
        check(choices.get(0).name.endsWith("-1.jpg") && choices.get(1).name.endsWith("-2.png"), "长标题丢失图集序号或格式");
        check(choices.get(1).url.endsWith("?format=png&name=orig"), "未选择推文原图");
        check(choices.get(1).name.getBytes(StandardCharsets.UTF_8).length <= 255, "文件名过长");
        check(TweetMedia.parse(tweet.toString(), "123").isEmpty(), "不能返回另一条推文的资源");

        JSONObject variants = new JSONObject().put("variants", new JSONArray()
            .put(new JSONObject().put("content_type", "video/mp4").put("bitrate", 900)
                .put("url", "https://video.twimg.com/vid/480x270/clip.mp4"))
            .put(new JSONObject().put("content_type", "application/x-mpegURL")
                .put("url", "https://video.twimg.com/movie.m3u8")));
        JSONObject unified = new JSONObject().put("media_entities",
            new JSONObject().put("media-1", new JSONObject().put("type", "video").put("video_info", variants)));
        tweet.remove("mediaDetails");
        tweet.put("card", new JSONObject().put("binding_values", new JSONObject()
            .put("unified_card", new JSONObject().put("string_value", unified.toString()))));
        choices = TweetMedia.parse(tweet.toString(), postId);
        check(choices.size() == 2 && choices.get(0).label.contains("480×270") && choices.get(1).kind.equals("hls"),
            "推文卡片的文件与清单类型不正确");
        check("https://x.com/".equals(MediaLinks.referer("https://x.com/post?code=private", choices.get(0).url)),
            "不应跨域传递完整来源链接");
        check("7345678901234567890".equals(MediaLinks.id(MediaLinks.web("https://www.douyin.com/note/7345678901234567890"))),
            "未提取抖音 note 作品编号");
        check("7345678901234567890".equals(MediaLinks.id(MediaLinks.web("https://www.douyin.com/slides/7345678901234567890"))),
            "未提取抖音 slides 作品编号");
        check("7345678901234567890".equals(MediaLinks.id(MediaLinks.web("https://www.douyin.com/discover?modal_id=7345678901234567890"))),
            "未提取抖音 modal_id 参数");
        check("7345678901234567890".equals(MediaLinks.id(MediaLinks.web("https://open.douyin.com/player/video?vid=7345678901234567890"))),
            "未提取抖音 vid 参数");
        check(DouyinDirect.official(MediaLinks.web("https://live.douyinliving.com/123456"))
                && DouyinLive.isLive("https://live.douyinliving.com/123456"),
            "douyinliving.com 未被抖音直播白名单识别");
        check(KuaishouPage.allowed(MediaLinks.web("https://www.kwai.com/short-video/3xwwuqndapzs6nu"), true),
            "kwai.com 未被快手白名单识别");
        check(MediaLinks.page("https://www.redbook.com/explore/abc123")
                && MediaLinks.page("https://fxtwitter.com/Sample/status/123")
                && MediaLinks.page("https://www.123685.com/s/test")
                && MediaLinks.page("https://www.ilanzou.com/s/test"),
            "扩展平台域名未被 MediaLinks.page 识别");
    }

    private static JSONObject photo(String url) throws Exception {
        return new JSONObject().put("type", "photo").put("media_url_https", url);
    }

    private static void check(boolean predicate, String error) {
        if (!predicate) throw new AssertionError(error);
    }
}
