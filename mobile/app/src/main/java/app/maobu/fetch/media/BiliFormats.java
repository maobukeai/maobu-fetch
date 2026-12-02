package app.maobu.fetch.media;

import java.io.IOException;
import java.net.URI;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Advertise only qualities with actual playable resources returned for this account and cid. */
final class BiliFormats {
    // The native transfer is a Maobu Fetch client, independent of the WebView used for sign-in.
    private static final String TRANSFER_AGENT="MaobuFetch";
    static PlatformMedia.Result get(BiliHttp http,BiliCatalog.Item item,String name,List<PlatformMedia.Episode> choices) throws IOException,JSONException {
        if (item.restricted) throw new BiliHttp.Access("该集的官方权限限制了当前地区播放或下载，请检查账号与作品权限");
        String source=item.episode>0 ? "/pgc/player/web/v2/playurl?ep_id="+item.episode : "/x/player/playurl?"+BiliCatalog.videoQuery(item.video);
        String url=BiliHttp.API+source+"&cid="+item.cid+"&fnver=0&fnval=4048&fourk=1&qn=";
        JSONObject first=info(http.data(url+127,item.page));
        Map<Integer,PlatformMedia.Format> formats=new TreeMap<>(java.util.Collections.reverseOrder());
        append(formats,first,name,item.page);
        // Progressive responses have exactly one real quality; query advertised lower qualities separately.
        if (first.optJSONObject("dash")==null) {
            for (int q:qualityIds(first.optJSONArray("accept_quality"))) {
                if (formats.containsKey(q)) continue;
                try { append(formats,info(http.data(url+q,item.page)),name,item.page); }
                catch (IOException | JSONException unavailable) {
                    if (formats.isEmpty() || http.cancelled()) throw unavailable;
                }
            }
        }
        if (formats.isEmpty()) {
            JSONObject dash=first.optJSONObject("dash");
            for (String kind:new String[]{"video","audio"}) {
                for (JSONObject track:BiliCatalog.objects(dash,kind)) {
                    if (protectedTrack(track)) throw new IOException("该作品含 DRM 保护，无法下载");
                }
            }
            throw new BiliHttp.Access("当前账号未取得可下载的完整音视频，请确认该集的账号、地区与观看权限");
        }
        PlatformMedia.Result result=new PlatformMedia.Result(item.page,name,new ArrayList<>(formats.values()),choices);
        return withQualityNotice(result,qualityIds(first.optJSONArray("accept_quality")));
    }
    static PlatformMedia.Result withQualityNotice(PlatformMedia.Result result,LinkedHashSet<Integer> advertised) {
        int best=0;
        for (PlatformMedia.Format f:result.formats) best=Math.max(best,f.rank);
        for (int q:advertised) if (q>best)
            return result.withAccess(result.page,"已列出当前可用画质。高画质可能需要登录或会员权限。");
        return result;
    }
    static JSONObject info(JSONObject response) throws IOException {
        JSONObject data=response.optJSONObject("video_info");
        checkRights(response);
        if (data==null) return response;
        checkRights(data);
        return data;
    }
    private static void checkRights(JSONObject data) throws IOException {
        if (data.optBoolean("is_drm") || data.optInt("is_drm")>0 || data.optInt("drm_tech_type")>0)
            throw new IOException("该作品含 DRM 保护，无法下载");
        if (data.optInt("is_preview")>0 || data.optBoolean("is_preview") || data.optInt("isPreview")>0)
            throw new BiliHttp.Access("B 站当前账号只能试看此集，请在官方页面确认完整观看权限");
    }
    static void append(Map<Integer,PlatformMedia.Format> formats,JSONObject data,String name,String page) {
        JSONObject dash=data.optJSONObject("dash");
        JSONObject audio=null;
        for (JSONObject candidate:BiliCatalog.objects(dash,"audio")) {
            if (!clearMp4(candidate) || source(candidate).isEmpty()) continue;
            if (audio==null || candidate.optLong("bandwidth")>audio.optLong("bandwidth")) audio=candidate;
        }
        if (audio!=null) {
            List<String> audioMirrors=alternates(audio);
            Map<Integer,JSONObject> selected=new TreeMap<>();
            for (JSONObject candidate:BiliCatalog.objects(dash,"video")) {
                int id=candidate.optInt("id");
                if (id<=0 || !clearMp4(candidate) || source(candidate).isEmpty()) continue;
                JSONObject prior=selected.get(id);
                if (prior==null || better(candidate,prior)) selected.put(id,candidate);
            }
            for (Map.Entry<Integer,JSONObject> e:selected.entrySet()) {
                JSONObject video=e.getValue();
                int q=e.getKey(),height=video.optInt("height");
                String quality=label(data,q,height)+" · "+codec(video);
                formats.putIfAbsent(q,new PlatformMedia.Format(quality,MediaLinks.filename(name,"mp4"),source(video),source(audio),
                        "tracks",height,video.optLong("bandwidth")).withQuality(q).withReferer(page).withUserAgent(TRANSFER_AGENT)
                        .withTrackAlternates(alternates(video),audioMirrors));
            }
        }
        List<JSONObject> durl=BiliCatalog.objects(data,"durl");
        // Multiple durl entries are consecutive fragments, never standalone full-length works.
        if (durl.size()==1) {
            String u=durl.get(0).optString("url");
            int q=data.optInt("quality");
            if (q>0 && MediaLinks.web(u)!=null) {
                String ext=data.optString("format").contains("flv")?"flv":"mp4";
                formats.putIfAbsent(q,new PlatformMedia.Format(label(data,q,0),MediaLinks.filename(name,ext),u,"","http",
                        heightFor(q),0).withQuality(q).withReferer(page).withUserAgent(TRANSFER_AGENT));
            }
        }
    }
    static LinkedHashSet<Integer> qualityIds(JSONArray array) {
        LinkedHashSet<Integer> ids=new LinkedHashSet<>();
        if (array!=null) for (int i=0;i<array.length() && ids.size()<16;i++) {
            int q=array.optInt(i); if(q>0) ids.add(q);
        }
        return ids;
    }
    private static boolean clearMp4(JSONObject t) {
        return !protectedTrack(t) && t.optString("mimeType",t.optString("mime_type","mp4")).contains("mp4");
    }
    private static boolean protectedTrack(JSONObject t) {
        return t.optBoolean("is_drm") || t.optInt("is_drm")>0 || t.optInt("drm_tech_type")>0
                || !t.isNull("drm_resource") || !t.isNull("ContentProtection");
    }
    private static String source(JSONObject track) {
        String u=track.optString("baseUrl",track.optString("base_url"));
        return MediaLinks.web(u)==null?"":u;
    }
    /** Mirrors are offered by the same DASH representation, so switching preserves the exact track. */
    private static List<String> alternates(JSONObject track) {
        URI primary=MediaLinks.web(source(track));
        List<String> urls=new ArrayList<>();
        if(primary==null) return urls;
        LinkedHashSet<String> seen=new LinkedHashSet<>();
        seen.add(identity(primary));
        for(String field:new String[]{"backupUrl","backup_url"}) {
            JSONArray items=track.optJSONArray(field);
            for(int i=0;items!=null && i<items.length() && urls.size()<3;i++) {
                Object raw=items.opt(i);
                if(!(raw instanceof String) || ((String)raw).length()>16384) continue;
                URI uri=MediaLinks.web((String)raw);
                if(uri==null || !"https".equalsIgnoreCase(uri.getScheme()) || uri.getRawFragment()!=null) continue;
                boolean same="https".equalsIgnoreCase(primary.getScheme()) && uri.getHost().equalsIgnoreCase(primary.getHost())
                    && port(uri)==port(primary);
                boolean cdn=port(uri)==443 && (MediaLinks.domain(uri,"bilivideo.com") || MediaLinks.domain(uri,"bilivideo.cn"));
                if((same || cdn) && seen.add(identity(uri))) urls.add((String)raw);
            }
        }
        return urls;
    }
    private static int port(URI uri) {
        return uri.getPort()<0 ? ("https".equalsIgnoreCase(uri.getScheme()) ? 443 : 80) : uri.getPort();
    }
    private static String identity(URI uri) {
        return uri.getScheme().toLowerCase(java.util.Locale.ROOT)+"://"+uri.getHost().toLowerCase(java.util.Locale.ROOT)
            +":"+port(uri)+uri.getRawPath()+(uri.getRawQuery()==null?"":"?"+uri.getRawQuery());
    }
    private static boolean better(JSONObject a,JSONObject b) {
        boolean avc="H.264".equals(codec(a)),previous="H.264".equals(codec(b));
        return avc!=previous?avc:a.optLong("bandwidth")>b.optLong("bandwidth");
    }
    private static String codec(JSONObject v) {
        String c=v.optString("codecs");
        if (c.startsWith("avc") || v.optInt("codecid")==7) return "H.264";
        if (c.startsWith("hev") || c.startsWith("hvc") || v.optInt("codecid")==12) return "H.265";
        if (c.startsWith("av01") || v.optInt("codecid")==13) return "AV1";
        return "MP4";
    }
    private static int heightFor(int q) {
        if(q==127) return 4320;
        if(q==120) return 2160;
        if(q>=80) return 1080;
        if(q>=64) return 720;
        return q>=32?480:360;
    }
    private static String label(JSONObject data,int q,int height) {
        for (JSONObject fmt:BiliCatalog.objects(data,"support_formats")) {
            if(fmt.optInt("quality")==q) {
                String label=fmt.optString("new_description",fmt.optString("display_desc"));
                if(!label.isEmpty()) return label;
            }
        }
        return (height>0?height:heightFor(q))+"P";
    }
}
