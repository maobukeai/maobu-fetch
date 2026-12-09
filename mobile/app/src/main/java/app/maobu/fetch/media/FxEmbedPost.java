package app.maobu.fetch.media;

import org.json.JSONArray;
import org.json.JSONObject;
import java.net.URI;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

/** Reads only the requested post's own attachment list from FxEmbed's status response. */
final class FxEmbedPost {
    static final class Drm extends IllegalArgumentException {
        Drm() { super("该媒体受 DRM 保护，请使用平台授权的离线功能"); }
    }
    static PlatformMedia.Result parse(JSONObject body,String id,String page) {
        if(body.optInt("code")!=200) throw new IllegalArgumentException(status(body.optInt("code")));
        JSONObject tweet=body.optJSONObject("tweet");
        if(tweet==null || !id.equals(tweet.optString("id","")))
            throw new IllegalArgumentException("FxEmbed 返回的帖子编号不匹配，请重试或打开 X 原帖");
        JSONObject author=tweet.optJSONObject("author");
        if(author!=null && Boolean.TRUE.equals(author.opt("protected")) || tweet.optJSONObject("tombstone")!=null)
            throw new IllegalArgumentException("FxEmbed 无权读取这条帖子，请打开 X 原帖核对访问权限");
        checkDrm(tweet);
        String title=TweetMedia.title(tweet.optString("text",""),id);
        List<PlatformMedia.Format> formats=new ArrayList<>();
        JSONObject media=tweet.optJSONObject("media");
        if(media!=null) {
            JSONArray all=media.optJSONArray("all");
            if(all!=null) append(formats,all,title,0);
            else {
                int count=append(formats,media.optJSONArray("photos"),title,0);
                append(formats,media.optJSONArray("videos"),title,count);
            }
        }
        if(formats.isEmpty()) throw new IllegalArgumentException("FxEmbed 未返回这条帖子的可下载媒体，请重试或打开 X 原帖");
        PlatformMedia.Result result=new PlatformMedia.Result(page,title,formats,Collections.emptyList()).withoutAccountHeaders();
        result.source="FxEmbed";
        return result;
    }

    static String status(int code) {
        if(code>=300 && code<400) return "FxEmbed 返回了重定向，请稍后重试或打开 X 原帖";
        switch(code) {
            case 401: case 403: case 451: return "FxEmbed 无权读取这条帖子，请打开 X 原帖核对访问权限";
            case 404: case 410: return "FxEmbed 未找到这条帖子，请重试或打开 X 原帖";
            case 429: return "FxEmbed 请求过多，请稍后重试或打开 X 原帖";
            default: return "FxEmbed 暂时无法读取这条帖子，请重试或打开 X 原帖";
        }
    }

    private static int append(List<PlatformMedia.Format> formats,JSONArray list,String title,int offset) {
        if(list==null) return offset;
        int count=Math.min(list.length(),16-offset);
        for(int i=0;i<count;i++) {
            JSONObject item=list.optJSONObject(i);
            if(item==null) continue;
            checkDrm(item);
            int group=offset+i+1;
            String type=item.optString("type","");
            String primary=item.optString("url","");
            if("photo".equals(type)) {
                if(FxEmbedLinks.photo(primary)) TweetMedia.addPhoto(formats,primary,title,group);
            } else if("video".equals(type) || "gif".equals(type) || "animated_gif".equals(type)) {
                renditions(formats,item,item.optJSONArray("formats"),title,group);
                renditions(formats,item,item.optJSONArray("variants"),title,group);
                video(formats,item,item,title,group);
            }
        }
        return offset+count;
    }

    private static void renditions(List<PlatformMedia.Format> formats,JSONObject item,JSONArray list,String title,int group) {
        if(list==null) return;
        for(int i=0;i<list.length() && i<128;i++) {
            JSONObject variant=list.optJSONObject(i);
            if(variant!=null) {
                checkDrm(variant);
                video(formats,item,variant,title,group);
            }
        }
    }

    private static void video(List<PlatformMedia.Format> formats,JSONObject item,JSONObject variant,String title,int group) {
        String url=variant.optString("url","");
        URI uri=FxEmbedLinks.video(item,url);
        if(uri==null) return;
        String path=uri.getPath().toLowerCase(Locale.ROOT);
        String mime=variant.optString("content_type",variant.optString("container","")).toLowerCase(Locale.ROOT);
        boolean hls=path.endsWith(".m3u8") && (mime.isEmpty() || "m3u8".equals(mime) || mime.contains("mpegurl"));
        boolean mp4=path.endsWith(".mp4") && (mime.isEmpty() || "mp4".equals(mime) || "video/mp4".equals(mime));
        if(!hls && !mp4) return;
        JSONObject size=mp4 && url.equals(item.optString("url")) ? item : variant;
        // A master playlist's dimensions are unknown until a rendition is selected.
        int width=hls?0:dimension(size,"width"),height=hls?0:dimension(size,"height");
        TweetMedia.addVideo(formats,url,title,group,variant.optLong("bitrate",0),hls?"hls":"http",width,height);
    }

    private static int dimension(JSONObject obj,String key) {
        int value=obj.optInt(key,0);
        return value>0 && value<=32768 ? value : 0;
    }

    private static void checkDrm(JSONObject item) {
        for(String field:DRM_FIELDS) {
            Object value=item.opt(field);
            if(Boolean.TRUE.equals(value) || value instanceof JSONObject)
                throw new Drm();
        }
    }
    private static final String[] DRM_FIELDS={"has_drm","_has_drm","is_drm","drm"};
}
