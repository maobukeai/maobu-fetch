package app.maobu.fetch.media;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.net.URI;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class TweetMedia {
    private static final Pattern SIZE = Pattern.compile("/([1-9][0-9]{1,4})x([1-9][0-9]{1,4})/");

    static List<MediaChoice> parse(String body, String statusId) throws JSONException {
        List<MediaChoice> choices = new ArrayList<>();
        for (PlatformMedia.Format f : publicPost(new JSONObject(body), statusId, "https://x.com/i/status/" + statusId).formats)
            MediaChoice.add(choices, f.url, f.filename, f.label, "image".equals(f.kind) ? "http" : f.kind);
        return choices;
    }

    static PlatformMedia.Result publicPost(JSONObject tweet, String id, String page) {
        List<PlatformMedia.Format> formats = new ArrayList<>();
        String title = "X 帖子 " + id;
        if (id.equals(tweet.optString("id_str")) && !requiresAccount(tweet)) {
            title = title(tweet.optString("text"), id);
            JSONArray media = tweet.optJSONArray("mediaDetails");
            if (media != null) for (int i=0; i<media.length(); i++) item(formats, media.optJSONObject(i), title, i+1);
            if (formats.isEmpty()) {
                JSONObject card = tweet.optJSONObject("card");
                JSONObject values = card == null ? null : card.optJSONObject("binding_values");
                JSONObject unified = values == null ? null : values.optJSONObject("unified_card");
                if (unified != null) {
                    try {
                        JSONObject entities = new JSONObject(unified.optString("string_value")).optJSONObject("media_entities");
                        if (entities != null) {
                            Iterator<String> keys = entities.keys();
                            int index=0;
                            while (keys.hasNext()) item(formats, entities.optJSONObject(keys.next()), title, ++index);
                        }
                    } catch (JSONException ignored) { /* An unrecognized card can still be read on the official post. */ }
                }
                if (formats.isEmpty()) {
                    JSONObject video=tweet.optJSONObject("video");
                    if(video!=null && !unavailable(video)) variants(formats,video.optJSONArray("variants"),title,1);
                }
                if (formats.isEmpty()) {
                    JSONArray photos = tweet.optJSONArray("photos");
                    if (photos != null) for (int i=0; i<photos.length(); i++) {
                        JSONObject photo = photos.optJSONObject(i);
                        if (photo != null) addPhoto(formats, photo.optString("url"), title, i+1);
                    }
                }
            }
        }
        return new PlatformMedia.Result(page,title,formats,Collections.emptyList());
    }

    static boolean requiresAccount(JSONObject tweet) {
        JSONArray regions=tweet.optJSONArray("withheld_in_countries");
        JSONObject user=tweet.optJSONObject("user");
        if (tweet.optBoolean("possibly_sensitive") || tweet.optBoolean("isProtected")
                || user!=null && user.optBoolean("protected")
                || tweet.has("tombstone") || regions!=null && regions.length()>0
                || tweet.optString("__typename").matches("(?i).*Tombstone.*|.*Unavailable.*")) return true;
        JSONArray media = tweet.optJSONArray("mediaDetails");
        if (media != null) for (int i=0; i<media.length(); i++) {
            JSONObject m = media.optJSONObject(i);
            if (m == null) continue;
            JSONObject warning=m.optJSONObject("sensitive_media_warning");
            if (warning != null) {
                Iterator<String> keys=warning.keys();
                while (keys.hasNext()) if (warning.optBoolean(keys.next())) return true;
            }
        }
        return false;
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
        if (item == null || unavailable(item)) return;
        if ("photo".equals(item.optString("type"))) {
            addPhoto(formats,item.optString("media_url_https"),title,index); return;
        }
        JSONObject video=item.optJSONObject("video_info");
        if(video!=null) variants(formats,video.optJSONArray("variants"),title,index);
    }

    private static boolean unavailable(JSONObject entry) {
        JSONObject availability=entry.optJSONObject("mediaAvailability");
        if(availability==null) return false;
        String state=availability.optString("status","");
        return !state.isEmpty() && !state.equalsIgnoreCase("available");
    }

    private static void variants(List<PlatformMedia.Format> formats,JSONArray variants,String title,int index) {
        if (variants!=null) for(int i=0;i<variants.length();i++) {
            JSONObject v=variants.optJSONObject(i);
            if(v==null) continue;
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
