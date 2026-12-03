package app.maobu.fetch.media;

import java.io.IOException;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import org.json.JSONObject;

/** Public samples are enabled explicitly by the instrumentation caller. Fixtures require no network. */
public final class BiliChecks {
    private BiliChecks() {}

    public static PlatformMedia.Result resolve(String page,String part,String ua) throws Exception {
        BiliHttp http=new BiliHttp(ua);
        return BiliDirect.inspect(http,http.expand(MediaLinks.web(page)),part);
    }
    public static void fixtures() throws Exception {
        BiliCatalog parts=BiliCatalog.video(new JSONObject("{bvid:'BV1Zt411T7zE',title:'示例',pages:[{cid:1,page:1,part:'前'},{cid:2,page:2,part:'后'}]}"),2);
        require(parts.select("").cid==2 && parts.select("p1").cid==1 && parts.choices(parts.select("")).size()==2,"分P选择错误");
        try { parts.select("p9");throw new AssertionError("不存在的分P被接受"); }
        catch (IOException expected) { /* out-of-catalog selection is rejected */ }
        BiliCatalog show=BiliCatalog.season(new JSONObject("{title:'剧集',episodes:[{id:10,title:'1',cid:10},{id:11,title:'2',cid:11,rights:{allow_download:0}}],section:[{title:'花絮',episodes:[{id:12,title:'幕后',cid:12}]}]}"),"11");
        require(show.select("").restricted && show.select("ep12").label.contains("花絮") && show.items.size()==3,"正片、权限或花絮丢失");
        try { BiliFormats.info(new JSONObject("{video_info:{is_preview:1}}"));throw new AssertionError("返回了试看部分"); }
        catch (BiliHttp.Access expected) { /* playback entitlement is required */ }
        try { BiliFormats.info(new JSONObject("{video_info:{drm_tech_type:1}}"));throw new AssertionError("接受了 DRM"); }
        catch (BiliHttp.Access wrong) { throw new AssertionError("DRM 不应提示登录"); }
        catch (IOException expected) { /* encrypted content must be rejected */ }
        JSONObject info=new JSONObject("{accept_quality:[112,32,16],dash:{audio:[{base_url:'https://media.example/a',bandwidth:96}],video:[{id:32,height:480,codecs:'hvc1',baseUrl:'https://media.example/v1'},{id:32,height:480,codecs:'avc1',baseUrl:'https://media.example/v2'},{id:16,height:360,codecs:'avc1',baseUrl:'https://media.example/v3'}]}}");
        Map<Integer,PlatformMedia.Format> formats=new LinkedHashMap<>();
        BiliFormats.append(formats,info,"示例","https://www.bilibili.com/");
        require(formats.size()==2 && formats.get(32).url.endsWith("/v2") && !formats.containsKey(112),"画质或视频音频选择错误");
        require(formats.get(32).audioUrl.endsWith("/a") && "tracks".equals(formats.get(32).kind),"音轨缺失");
        BiliFormats.append(formats,new JSONObject("{quality:64,durl:[{url:'https://media.example/x'},{url:'https://media.example/y'}]}"),"示例","https://www.bilibili.com/");
        require(!formats.containsKey(64),"将不完整的分段视频视为完整文件");
        mirrorFixture();
        normalizeFixture();
    }

    private static void normalizeFixture() {
        require("https://www.bilibili.com/video/BV1VeHQ6tEaS/?p=2#t=60".equals(
                BiliDirect.normalize(java.net.URI.create("https://www.bilibili.com/zh-Hans/video/BV1VeHQ6tEaS/?p=2#t=60")).toString()),
                "B 站 zh-Hans 路由未归一化");
        require("https://www.bilibili.com/video/BV1VeHQ6tEaS/?p=3".equals(
                BiliDirect.normalize(java.net.URI.create("https://www.bilibili.com/zh-Hant/video/BV1VeHQ6tEaS/?p=3")).toString()),
                "B 站 zh-Hant 路由未归一化");
        require("https://www.bilibili.com/video/BV1Zt411T7zE?p=2".equals(
                BiliDirect.normalize(java.net.URI.create("https://m.bilibili.com/video/BV1Zt411T7zE?p=2")).toString()),
                "B 站移动版路由未归一化");
        require("https://www.bilibili.com/video/BV1Zt411T7zE/".equals(
                BiliDirect.normalize(java.net.URI.create("https://m.bilibili.com/zh-Hant/video/BV1Zt411T7zE/")).toString()),
                "B 站移动版繁体路由未归一化");
        require("https://evil.bilibili.com/zh-Hans/video/BV1Zt411T7zE/".equals(
                BiliDirect.normalize(java.net.URI.create("https://evil.bilibili.com/zh-Hans/video/BV1Zt411T7zE/")).toString()),
                "非官方 B 站子域不应被归一化");
    }

    public static PlatformMedia.Result mirrorFixture() throws Exception {
        String video="https://bili-fixture.example.test/video/main", audio="https://bili-fixture.example.test/audio/main";
        String same="https://bili-fixture.example.test/video/mirror?sig=a%2Fb", cdn="https://mirror.bilivideo.com/v?sig=2";
        String third="https://dual.bilivideo.cn/v?sig=3", audioMirror="https://bili-fixture.example.test/audio/mirror";
        JSONObject v=new JSONObject().put("id",32).put("height",480).put("codecs","avc1").put("baseUrl",video)
                .put("backupUrl",new org.json.JSONArray(Arrays.asList(
                    "https://BILI-FIXTURE.EXAMPLE.TEST:443/video/main","http://mirror.bilivideo.com/v",
                    "https://mirror.bilivideo.com.other.example/v","https://bili-fixture.example.test:444/video",
                    "https://guest@mirror.bilivideo.com/v","https://mirror.bilivideo.com:444/v","https://mirror.bilivideo.com/v#f",same,cdn)))
                .put("backup_url",new org.json.JSONArray(Arrays.asList(same,third,"https://fourth.bilivideo.com/v")));
        JSONObject low=new JSONObject().put("id",16).put("height",360).put("base_url","https://bili-fixture.example.test/low")
                .put("backup_url",new org.json.JSONArray().put("https://mirror.bilivideo.com/low"));
        JSONObject a=new JSONObject().put("base_url",audio).put("bandwidth",1000)
                .put("backup_url",new org.json.JSONArray().put(audioMirror));
        JSONObject info=new JSONObject().put("dash",new JSONObject()
                .put("video",new org.json.JSONArray().put(low).put(v)).put("audio",new org.json.JSONArray().put(a)));
        Map<Integer,PlatformMedia.Format> formats=new LinkedHashMap<>();
        String page="https://www.bilibili.com/video/BV1Zt411T7zE";
        BiliFormats.append(formats,info,"测试",page);
        PlatformMedia.Format selected=formats.get(32);
        require(selected!=null && selected.url.equals(video) && selected.audioUrl.equals(audio),"首选轨道被替换");
        require(selected.videoAlternates().equals(Arrays.asList(same,cdn,third)) &&
                selected.audioAlternates().equals(Collections.singletonList(audioMirror)), "备源范围、顺序、数量或去重错误");
        require(formats.get(16).videoAlternates().equals(Collections.singletonList("https://mirror.bilivideo.com/low")),
                "不同画质的候选发生混合");
        BiliFormats.append(formats,new JSONObject().put("quality",64).put("format","mp4")
                .put("durl",new org.json.JSONArray().put(new JSONObject().put("url",video)
                        .put("backup_url",new org.json.JSONArray().put(same)))),"测试",page);
        require(formats.get(64).videoAlternates().isEmpty(),"渐进式视频混入 DASH 备源");
        return new PlatformMedia.Result(page,"测试",Collections.singletonList(selected),Collections.emptyList());
    }
    private static void require(boolean ok,String message) { if (!ok) throw new AssertionError(message); }
}
