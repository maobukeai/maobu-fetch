package app.maobu.fetch.media;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.net.URI;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class TweetMedia {
    private static final Pattern SIZE = Pattern.compile("/([1-9][0-9]{1,4})x([1-9][0-9]{1,4})/");
    private static final int MEDIA_LIMIT = 16;

    static List<MediaChoice> parse(String body, String statusId) throws JSONException {
        List<MediaChoice> choices = new ArrayList<>();
        for (PlatformMedia.Format f : publicPost(new JSONObject(body), statusId, "https://x.com/i/status/" + statusId).formats)
            MediaChoice.add(choices, f.url, f.filename, f.label, "image".equals(f.kind) ? "http" : f.kind);
        return choices;
    }

    static PlatformMedia.Result publicPost(JSONObject tweet, String id, String page) {
        List<PlatformMedia.Format> formats = new ArrayList<>();
        String title = "X 帖子 " + id;
        if (id.equals(tweet.optString("id_str"))) {
            XMediaAccess.requireNoDrm(tweet);
            title = title(tweet.optString("text"), id);
            if (!requiresAccount(tweet)) {
                try {
                    appendPublicMedia(formats, tweet, title);
                } catch (XMediaAccess.NeedsAccount restricted) {
                    formats.clear();
                }
            }
        }
        return new PlatformMedia.Result(page,title,formats,Collections.emptyList());
    }

    private static void appendPublicMedia(List<PlatformMedia.Format> formats, JSONObject tweet, String title) {
        JSONArray media = tweet.optJSONArray("mediaDetails");
        if (media != null) for (int i = 0; i < Math.min(media.length(), MEDIA_LIMIT); i++)
            item(formats, media.optJSONObject(i), title, i + 1);
        if (formats.isEmpty()) appendCard(formats, tweet.optJSONObject("card"), title);
        JSONObject video = tweet.optJSONObject("video");
        if (formats.isEmpty() && video != null) {
            XMediaAccess.requirePublicMedia(video);
            variants(formats, video.optJSONArray("variants"), title, 1);
        }
        JSONArray photos = tweet.optJSONArray("photos");
        if (formats.isEmpty() && photos != null) for (int i = 0; i < Math.min(photos.length(), MEDIA_LIMIT); i++) {
            JSONObject photo = photos.optJSONObject(i);
            if (photo == null) continue;
            XMediaAccess.requirePublicMedia(photo);
            addPhoto(formats, photo.optString("url"), title, i + 1);
        }
    }

    private static void appendCard(List<PlatformMedia.Format> formats, JSONObject card, String title) {
        JSONObject values = card == null ? null : card.optJSONObject("binding_values");
        JSONObject unified = values == null ? null : values.optJSONObject("unified_card");
        if (unified == null) return;
        JSONObject data;
        try {
            data = new JSONObject(unified.optString("string_value"));
        } catch (JSONException unrecognizedCard) {
            return;
        }
        XMediaAccess.requireNoDrm(data);
        JSONArray components = data.optJSONArray("components");
        JSONObject objects = data.optJSONObject("component_objects");
        JSONObject entities = data.optJSONObject("media_entities");
        if (components == null || objects == null || entities == null) return;
        int group = 0;
        for (int i = 0; i < Math.min(components.length(), MEDIA_LIMIT); i++) {
            JSONObject component = objects.optJSONObject(components.optString(i));
            if (component == null || !"media".equals(component.optString("type"))) continue;
            JSONObject reference = component.optJSONObject("data");
            if (reference == null) continue;
            JSONObject entry = entities.optJSONObject(reference.optString("id"));
            if (entry != null) item(formats, entry, title, ++group);
        }
    }

    static boolean requiresAccount(JSONObject tweet) {
        return tweet.optBoolean("possibly_sensitive") || blocksPublicFallback(tweet);
    }

    /** True only when the official post is protected, deleted, withheld, or unavailable (not merely sensitive/age-gated). */
    static boolean blocksPublicFallback(JSONObject tweet) {
        JSONArray regions=tweet.optJSONArray("withheld_in_countries");
        JSONObject user=tweet.optJSONObject("user");
        if (tweet.optBoolean("isProtected")
                || user!=null && user.optBoolean("protected")
                || regions!=null && regions.length()>0) {
            return true;
        }
        boolean hasTombstone = !tweet.isNull("tombstone")
                || tweet.optString("__typename").matches("(?i).*Tombstone.*|.*Unavailable.*");
        if (!hasTombstone) return false;
        JSONObject tomb = tweet.optJSONObject("tombstone");
        String tombText = tomb == null ? "" : tomb.toString().toLowerCase(Locale.ROOT);
        // Age-restriction tombstones on anonymous syndication may still have public non-DRM media via VxTwitter.
        return !(tombText.contains("age-restricted") || tombText.contains("age restricted")
                || tombText.contains("adult content") || tombText.contains("18 years old"));
    }

    static PlatformMedia.Result visiblePost(JSONObject data, String id, String page) {
        String title = title(data.optString("title"), id);
        List<PlatformMedia.Format> result = new ArrayList<>();
        JSONArray options = data.optJSONArray("items");
        if ("ready".equals(data.optString("state")) && id.equals(data.optString("id")) && options != null) {
            for (int i=0; i<options.length() && i<128; i++) {
                JSONObject entry = options.optJSONObject(i);
                if (entry == null) continue;
                int group=entry.optInt("group",0);
                if (group<1 || group>16) continue;
                String url=entry.optString("url");
                if ("image".equals(entry.optString("kind"))) addPhoto(result,url,title,group);
                else addVideo(result,url,title,group,entry.optLong("bitrate",0),entry.optString("kind"));
            }
        }
        return new PlatformMedia.Result(page,title,result,Collections.emptyList());
    }

    static String title(String text, String id) {
        String value=text.replaceAll("https?://\\S+", "").trim();
        return value.isEmpty() ? "X 帖子 " + id : value;
    }

    private static void item(List<PlatformMedia.Format> formats, JSONObject item, String title, int index) {
        if (item == null) return;
        XMediaAccess.requirePublicMedia(item);
        if ("photo".equals(item.optString("type"))) {
            addPhoto(formats,item.optString("media_url_https"),title,index); return;
        }
        JSONObject video=item.optJSONObject("video_info");
        if (video != null) {
            XMediaAccess.requirePublicMedia(video);
            variants(formats, video.optJSONArray("variants"), title, index);
        }
    }

    private static void variants(List<PlatformMedia.Format> formats,JSONArray variants,String title,int index) {
        if (variants!=null) for(int i=0;i<variants.length();i++) {
            JSONObject v=variants.optJSONObject(i);
            if(v==null) continue;
            XMediaAccess.requirePublicMedia(v);
            String mime=v.optString("content_type",v.optString("type")).toLowerCase(Locale.ROOT);
            if(mime.equals("video/mp4") || mime.contains("mpegurl"))
                addVideo(formats,v.optString("url",v.optString("src")),title,index,v.optLong("bitrate",0),mime.contains("mpegurl")?"hls":"http");
        }
    }

    private static URI cdn(String raw, String host) {
        URI uri=MediaLinks.web(raw);
        return uri != null && "https".equalsIgnoreCase(uri.getScheme()) && host.equalsIgnoreCase(uri.getHost()) &&
                (uri.getPort()==-1 || uri.getPort()==443) ? uri : null;
    }

    static void addPhoto(List<PlatformMedia.Format> formats, String raw, String title, int group) {
        URI img=cdn(raw,"pbs.twimg.com");
        if(img==null) return;
        String query=img.getRawQuery(), prefix=img.getRawPath().replaceFirst(":(?:small|large|medium|orig|thumb)$","");
        String preserved=query==null?"":java.util.Arrays.stream(query.split("&")).filter(q->!q.startsWith("name=")&&!q.isEmpty())
                .collect(java.util.stream.Collectors.joining("&"));
        String url="https://pbs.twimg.com"+prefix+"?"+(preserved.isEmpty()?"":preserved+"&")+"name=orig";
        String ext="jpg";
        Matcher declared=Pattern.compile("(?:^|&)format=(png|webp|gif|avif|jpe?g)(?:&|$)").matcher(preserved);
        Matcher suffix=Pattern.compile("\\.(png|webp|gif|avif|jpe?g)$").matcher(prefix.toLowerCase(Locale.ROOT));
        if(declared.find()) ext=declared.group(1);
        else if(suffix.find()) ext=suffix.group(1);
        add(formats,new PlatformMedia.Format("图片 "+group,MediaLinks.filename(title,group,ext),url,null,"image",0,0).withGroup("image-"+group));
    }

    private static void addVideo(List<PlatformMedia.Format> formats, String raw, String title, int group, long rate, String kind) {
        addVideo(formats,raw,title,group,rate,kind,0,0);
    }

    static void addVideo(List<PlatformMedia.Format> formats, String raw, String title, int group, long rate, String kind, int width, int height) {
        URI uri=cdn(raw,"video.twimg.com");
        if(uri==null || !("http".equals(kind)||"hls".equals(kind))) return;
        boolean hls="hls".equals(kind);
        Matcher size=SIZE.matcher(uri.getPath());
        if(size.find()) {
            width=Integer.parseInt(size.group(1));
            height=Integer.parseInt(size.group(2));
        }
        String label=hls?"HLS":"原始 MP4";
        if(width>0 && height>0) label=width+"×"+height+(hls?" · HLS":" · MP4");
        else if(!hls && rate>0) label=(rate/1000)+" kbps · MP4";
        add(formats,new PlatformMedia.Format("视频 "+group+" · "+label,MediaLinks.filename(title,group,hls?"ts":"mp4"),
                raw,null,kind,height,rate).withWidth(width).withQuality(width).withGroup("video-"+group));
    }

    private static void add(List<PlatformMedia.Format> formats, PlatformMedia.Format next) {
        if(formats.size()>=128) return;
        for(PlatformMedia.Format f:formats) if(f.url.equals(next.url)) return;
        formats.add(next);
    }
}
