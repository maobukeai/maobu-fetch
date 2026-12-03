package app.maobu.fetch.media;

import java.io.IOException;
import java.net.URI;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Catalog entries retain their real cid/episode IDs so switching never downloads another part. */
final class BiliCatalog {
    private static final Pattern VIDEO=Pattern.compile("/video/(BV[0-9A-Za-z]{10}|av[0-9]+)(?:/|$)",Pattern.CASE_INSENSITIVE);
    private static final Pattern SEASON=Pattern.compile("/bangumi/play/(ep|ss)([0-9]+)(?:/|$)",Pattern.CASE_INSENSITIVE);
    private static final Pattern PART=Pattern.compile("(?:^|&)p=([0-9]+)(?:&|$)");
    static final class Item {
        final String key, label, page, video;
        final long cid, episode;
        final boolean restricted;
        Item(String key,String label,String page,String video,long cid,long episode,boolean restricted) {
            this.key=key; this.label=label; this.page=page; this.video=video;
            this.cid=cid; this.episode=episode; this.restricted=restricted;
        }
    }
    final String title;
    final LinkedHashMap<String,Item> items=new LinkedHashMap<>();
    String current;
    BiliCatalog(String title) { this.title=title; }

    static BiliCatalog load(BiliHttp http,URI uri) throws IOException,JSONException {
        uri = BiliDirect.normalize(uri);
        String path = uri == null || uri.getPath() == null ? "" : uri.getPath();
        Matcher season=SEASON.matcher(path);
        if (season.find()) {
            boolean ep="ep".equalsIgnoreCase(season.group(1));
            String id=season.group(2);
            String canonical="https://www.bilibili.com/bangumi/play/"+(ep?"ep":"ss")+id;
            JSONObject info=http.data(BiliHttp.API+"/pgc/view/web/season?"+(ep?"ep_id=":"season_id=")+id,canonical);
            return season(info,ep?id:"");
        }
        Matcher video=VIDEO.matcher(path);
        if (!video.find()) throw new IOException("请使用 B 站视频、多 P、番剧、影视或直播间链接");
        String id=video.group(1);
        String page="https://www.bilibili.com/video/"+id;
        JSONObject data=http.data(BiliHttp.API+"/x/web-interface/view?"+videoQuery(id),page);
        URI redirect=MediaLinks.web(data.optString("redirect_url"));
        if (BiliHttp.official(redirect) && SEASON.matcher(redirect.getPath()).find()) return load(http,redirect);
        Matcher part=PART.matcher(uri.getRawQuery()==null?"":uri.getRawQuery());
        int number=1;
        if (part.find()) {
            try { number=Integer.parseInt(part.group(1)); }
            catch (NumberFormatException e) { throw new IOException("链接中的分 P 编号无效"); }
        }
        return video(data,number);
    }
    static String videoQuery(String id) {
        return id.regionMatches(true,0,"av",0,2)?"aid="+id.substring(2):"bvid="+id;
    }
    static BiliCatalog video(JSONObject data,int number) throws IOException {
        String title=data.optString("title","B站视频");
        String bvid=data.optString("bvid");
        if (bvid.isEmpty() && data.optLong("aid")>0) bvid="av"+data.optLong("aid");
        BiliCatalog own=new BiliCatalog(title);
        own.addPages(data.optJSONArray("pages"),bvid,title,number,false);
        if (own.current==null) throw new IOException("链接指定的分 P 不存在，请在官方页面确认集数");
        JSONObject collection=data.optJSONObject("ugc_season");
        if (collection==null) return own;
        BiliCatalog catalog=new BiliCatalog(collection.optString("title",title));
        catalog.current=own.current;
        for (JSONObject section:objects(collection,"sections")) {
            for (JSONObject entry:objects(section,"episodes")) {
                String video=entry.optString("bvid");
                if (video.isEmpty() && entry.optLong("aid")>0) video="av"+entry.optLong("aid");
                if (video.isEmpty()) continue;
                String name=entry.optString("title",title);
                JSONArray pages=entry.optJSONArray("pages");
                if (pages!=null && pages.length()>0) catalog.addPages(pages,video,name,0,true);
                else {
                    JSONObject p=entry.optJSONObject("page");
                    long cid=p==null?entry.optLong("cid"):p.optLong("cid");
                    catalog.addPart(video,cid,p==null?1:p.optInt("page",1),name);
                }
            }
        }
        for(Item part:own.items.values()) catalog.items.putIfAbsent(part.key,part);
        return catalog;
    }
    private void addPages(JSONArray pages,String bvid,String name,int currentPart,boolean collection) {
        if (pages==null) return;
        for (int i=0;i<pages.length();i++) {
            JSONObject p=pages.optJSONObject(i);
            if (p==null) continue;
            int n=p.optInt("page",i+1); long cid=p.optLong("cid");
            String part="P"+n+" · "+p.optString("part",name);
            String label=pages.length()==1?name:(collection?name+" · ":"")+part;
            addPart(bvid,cid,n,label);
            if (n==currentPart && cid>0) current="p"+cid;
        }
    }
    private void addPart(String video,long cid,int n,String label) {
        if (cid<=0 || !video.matches("(?:BV[0-9A-Za-z]{10}|av[1-9][0-9]*)")) return;
        String key="p"+cid;
        items.putIfAbsent(key,new Item(key,label,"https://www.bilibili.com/video/"+video+"/?p="+n,video,cid,0,false));
    }
    static BiliCatalog season(JSONObject data,String episodeId) throws IOException {
        BiliCatalog catalog=new BiliCatalog(data.optString("season_title",data.optString("title","B站剧集")));
        catalog.addEpisodes(data,"");
        for (JSONObject section:objects(data,"section")) catalog.addEpisodes(section,section.optString("title"));
        if (catalog.items.isEmpty()) throw new IOException("这部剧集尚未提供可选择的正片或花絮");
        catalog.current=episodeId.isEmpty()?catalog.items.keySet().iterator().next():"ep"+episodeId;
        if (!catalog.items.containsKey(catalog.current)) throw new IOException("官方剧集列表中没有此集，请确认链接");
        return catalog;
    }
    private void addEpisodes(JSONObject container,String section) {
        for (JSONObject e:objects(container,"episodes")) {
            long id=e.optLong("id",e.optLong("ep_id")),cid=e.optLong("cid");
            if (id<=0) continue;
            String key="ep"+id,ordinal=e.optString("title"),subtitle=e.optString("long_title");
            if (ordinal.matches("[0-9]+")) ordinal="第"+ordinal+"集";
            String name=(section.isEmpty()?"":section+" · ")+ordinal;
            if (!subtitle.isEmpty()) name+=" · "+subtitle;
            JSONObject rights=e.optJSONObject("rights");
            boolean restricted=rights!=null && (rights.optInt("area_limit")==1 || rights.optInt("allow_download",1)==0);
            items.putIfAbsent(key,new Item(key,name,"https://www.bilibili.com/bangumi/play/"+key,"",cid,id,restricted));
        }
    }
    Item select(String key) throws IOException {
        Item item=items.get(key==null||key.isEmpty()?current:key);
        if (item==null) throw new IOException("该选集不在当前作品中，请刷新后重试");
        return item;
    }
    List<PlatformMedia.Episode> choices(Item selected) {
        List<PlatformMedia.Episode> choices=new ArrayList<>();
        if (items.size()>1) for (Item e:items.values()) choices.add(new PlatformMedia.Episode(e.key,e.label,e.key.equals(selected.key)));
        return choices;
    }
    static List<JSONObject> objects(JSONObject container,String key) {
        List<JSONObject> list=new ArrayList<>();
        JSONArray array=container==null?null:container.optJSONArray(key);
        if (array!=null) for (int i=0;i<array.length();i++) if(array.optJSONObject(i)!=null) list.add(array.optJSONObject(i));
        return list;
    }
}
