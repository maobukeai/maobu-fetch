package app.maobu.fetch.media;

import java.net.URI;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;
import org.json.JSONTokener;

/** The legacy provider can still read ordinary, fully populated official share snapshots. */
final class DouyinGuestSession {
    private static final String[] MEDIA_DOMAINS={"douyin.com","iesdouyin.com","douyinvod.com","idouyinvod.com","douyincdn.com",
            "douyinliving.com","douyinpic.com","byteimg.com","bytecdn.cn","bytecdn.com","byteplusvod.com","ibytedtos.com",
            "zjcdn.com","snssdk.com","amemv.com","pstatp.com"};
    private static final java.util.regex.Pattern IMAGE_EXT=java.util.regex.Pattern.compile(
            "\\.(avif|webp|png|jpeg|jpg)(?:$|[~?!])",java.util.regex.Pattern.CASE_INSENSITIVE);
    private DouyinGuestSession() {}

    static PlatformMedia.Result share(String page,String id,String html) throws Exception {
        String marker="window._ROUTER_DATA"; int start=html.indexOf(marker);
        if(start<0) return null;
        String tail=html.substring(start+marker.length()).trim();
        if(!tail.startsWith("=")) return null;
        Object parsed=new JSONTokener(tail.substring(1)).nextValue();
        JSONObject loader=parsed instanceof JSONObject?((JSONObject)parsed).optJSONObject("loaderData"):null;
        if(loader==null) return null;
        for(Iterator<String> it=loader.keys();it.hasNext();) {
            JSONObject node=loader.optJSONObject(it.next());
            JSONObject res=node==null?null:node.optJSONObject("videoInfoRes");
            JSONArray items=res==null?null:res.optJSONArray("item_list");
            for(int i=0;items!=null && i<items.length();i++) {
                JSONObject item=items.optJSONObject(i);
                if(item!=null && id.equals(item.optString("aweme_id"))) return formats(page,item);
            }
        }
        return null;
    }

    private static PlatformMedia.Result formats(String page,JSONObject item) {
        JSONObject control=item.optJSONObject("aweme_control");
        if(item.optBoolean("prevent_download") || (control!=null && !control.optBoolean("can_download",true)))
            throw new SecurityException("作者已关闭这部抖音作品的下载权限");
        String title=item.optString("desc","抖音作品");
        JSONArray images=item.optJSONArray("images");
        if((images==null || images.length()==0) && item.optJSONObject("image_post_info")!=null)
            images=item.optJSONObject("image_post_info").optJSONArray("images");
        List<PlatformMedia.Format> formats=new ArrayList<>();
        if(images!=null && images.length()>0) {
            if(images.length()>300) return null;
            for(int i=0;i<images.length();i++) {
                JSONObject image=images.optJSONObject(i);
                JSONObject display=image==null?null:image.optJSONObject("display_image");
                String url=mediaUrl(display!=null?display:image);
                if(url==null) return null;
                String path=URI.create(url).getPath();
                java.util.regex.Matcher match=IMAGE_EXT.matcher(path==null?"":path);
                String ext=match.find()?match.group(1).toLowerCase(Locale.ROOT):"jpg";
                formats.add(new PlatformMedia.Format("图片 "+(i+1),MediaLinks.filename(title,i+1,ext),url,"","image",0,0)
                        .withReferer(MediaLinks.referer(page,url)).withGroup("image-"+(i+1)));
            }
        } else {
            JSONObject video=item.optJSONObject("video");
            if(video==null) return null;
            if(protectedFormat(video)) throw new SecurityException("这部抖音作品受 DRM 保护，无法下载");
            JSONArray rates=video.optJSONArray("bit_rate");
            for(int i=0;rates!=null && i<Math.min(60,rates.length());i++) {
                JSONObject rate=rates.optJSONObject(i);
                if(rate!=null && !protectedFormat(rate)) addVideo(formats,page,title,rate,rate.optLong("bit_rate"));
            }
            addVideo(formats,page,title,video,0);
        }
        return formats.isEmpty()?null:new PlatformMedia.Result(page,title,formats,Collections.emptyList()).asAnonymous();
    }
    private static boolean protectedFormat(JSONObject v) {
        return v.optBoolean("is_drm") || v.optInt("is_drm")==1 || !v.isNull("drm_info")
                || v.optBoolean("isDrm") || v.optInt("isDrm")==1 || !v.isNull("drmInfo");
    }
    private static void addVideo(List<PlatformMedia.Format> formats,String page,String title,JSONObject data,long rate) {
        JSONObject addr=data.optJSONObject("play_addr");
        List<String> urls=mediaUrls(addr);
        if(urls.isEmpty()) return;
        String url=urls.get(0);
        for(PlatformMedia.Format f:formats) if(f.url.equals(url)) return;
        int w=addr.optInt("width",data.optInt("width")),h=addr.optInt("height",data.optInt("height"));
        String label=w>0 && h>0?w+"×"+h:"官方画质";
        if(rate>0) label+=" · "+(rate/1000)+" kbps";
        PlatformMedia.Format format=new PlatformMedia.Format(label,MediaLinks.filename(title,0,"mp4"),url,"","http",w>0 && h>0?Math.min(w,h):h,rate)
                .withReferer(MediaLinks.referer(page,url));
        if(urls.size()>1) format.withAlternates(urls.subList(1,urls.size()));
        formats.add(format);
    }
    private static String mediaUrl(JSONObject addr) {
        List<String> urls=mediaUrls(addr);
        return urls.isEmpty()?null:urls.get(0);
    }
    static List<String> mediaUrls(JSONObject addr) {
        List<String> result=new ArrayList<>();
        List<String> upgraded=new ArrayList<>();
        JSONArray urls=addr==null?null:addr.optJSONArray("url_list");
        for(int i=0;urls!=null && i<urls.length() && result.size()+upgraded.size()<16;i++) {
            String value=urls.optString(i);
            if(publicMedia(value)) {
                addDouyinCandidate(result, value);
            } else {
                String https=upgradePublicMedia(value);
                if(https!=null) addDouyinCandidate(upgraded, https);
            }
        }
        for(String candidate:upgraded) {
            if(result.size()>=8) break;
            if(!result.contains(candidate)) result.add(candidate);
        }
        return result.size()>8?new ArrayList<>(result.subList(0,8)):result;
    }

    private static void addDouyinCandidate(List<String> target, String url) {
        // 抖音官方分享页常返回 aweme.snssdk.com/aweme/v1/playwm/，将同源同参数的 /play/ 作为首选，保留原 playwm 为备用。
        if(url.contains("://aweme.snssdk.com/aweme/v1/playwm/")) {
            String clean=url.replace("/aweme/v1/playwm/","/aweme/v1/play/");
            if(publicMedia(clean) && !target.contains(clean)) target.add(clean);
        }
        if(!target.contains(url)) target.add(url);
    }

    private static String upgradePublicMedia(String value) {
        if(value==null || value.length()>16384 || !value.regionMatches(true,0,"http://",0,7)) return null;
        URI u=MediaLinks.web(value);
        if(u==null || u.getRawFragment()!=null || (u.getPort()!=-1 && u.getPort()!=80)) return null;
        String https="https://"+value.substring(7);
        return publicMedia(https)?https:null;
    }

    static boolean publicMedia(String value) {
        URI u=MediaLinks.web(value);
        if(u==null || !"https".equalsIgnoreCase(u.getScheme()) || u.getRawFragment()!=null
                || (u.getPort()!=-1 && u.getPort()!=443) || value.length()>16384)return false;
        for(String domain:MEDIA_DOMAINS)if(MediaLinks.domain(u,domain))return true;
        return false;
    }
}
