package app.maobu.fetch.media;

import android.app.Activity;
import android.app.Instrumentation;
import android.webkit.CookieManager;
import android.webkit.WebView;
import androidx.webkit.WebViewCompat;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

public final class DouyinGuestSessionChecks {
    public static void verify(Instrumentation runner,Activity activity) throws Exception {
        String page="https://www.douyin.com/note/1234567890123";
        String html="window._ROUTER_DATA = {\"loaderData\":{\"a\":{\"videoInfoRes\":{\"item_list\":["
                +"{\"aweme_id\":\"wrong\",\"images\":[]},"
                +"{\"aweme_id\":\"1234567890123\",\"images\":[{\"url_list\":[\"https://p.douyinpic.com/1.jpg\"]}]}"
                +"]}}}};</script>";
        PlatformMedia.Result r=DouyinGuestSession.share(page,"1234567890123",html);
        if(r==null || !r.anonymous || r.formats.size()!=1 || !r.formats.get(0).url.endsWith("/1.jpg"))
            throw new AssertionError("旧版 WebView 游客分享页回退不正确");
        if(DouyinGuestSession.share(page,"missing",html)!=null) throw new AssertionError("不能使用推荐作品");
        verifyIsolatedReader();
        verifyBackupCdnAndSorting();
        runner.runOnMainSync(DouyinGuestSessionChecks::verifyAccountRoute);
        // Both cookie jars are read directly on a reserved, non-routable test domain.
        runner.runOnMainSync(()->{
            if(!DouyinPlayer.supportsGuest()) return;
            String origin="https://maobu-guest.invalid/";
            CookieManager main=CookieManager.getInstance();
            main.setCookie(origin,"profile_check=account");
            WebView web=new WebView(activity);
            try {
                WebViewCompat.setProfile(web,"maobu_douyin_guest");
                CookieManager guest=WebViewCompat.getProfile(web).getCookieManager();
                if(guest.getCookie(origin)!=null) throw new AssertionError("游客播放器读取了默认会话");
                if(!String.valueOf(main.getCookie(origin)).contains("profile_check=account"))
                    throw new AssertionError("未设置测试会话");
            } finally {web.destroy();main.setCookie(origin,"profile_check=; Max-Age=0");}
        });
    }

    private static void verifyIsolatedReader() throws Exception {
        String id="1234567890123";
        String gallery=DouyinPlayer.isolatedPage(id,true),video=DouyinPlayer.isolatedPage(id,false);
        if(!PublicReaderDisplay.startAllowed("douyin",gallery,id) || !PublicReaderDisplay.startAllowed("douyin",video,id)
                || !PublicReaderDisplay.startAllowed("douyin",video+"&autoplay=1",id)
                || !PublicReaderDisplay.startAllowed("douyin","https://m.douyin.com/share/video/"+id+"/",id)
                || !PublicReaderDisplay.startAllowed("douyin","https://iesdouyin.com/share/slides/"+id+"/",id)
                || PublicReaderDisplay.startAllowed("douyin",gallery,id+"9")
                || PublicReaderDisplay.startAllowed("douyin",video+"&vid=9",id)
                || PublicReaderDisplay.startAllowed("douyin","https://www.douyin.com.invalid/note/"+id,id)
                || PublicReaderDisplay.startAllowed("douyin","https://account@www.douyin.com/note/"+id,id)) {
            throw new AssertionError("旧版 WebView 独立游客播放器必须绑定抖音官方目标作品");
        }
        JSONObject original=new JSONObject().put("kind","image").put("ext","jpg")
                .put("url","https://p.douyinpic.com/image.jpg").put("index",1);
        JSONArray items=new JSONArray().put(original);
        JSONObject result=new JSONObject().put("items",items);
        if(DouyinPlayer.isolatedComplete(result,true,7000) || !DouyinPlayer.isolatedComplete(result,false,7000)
                || !DouyinPlayer.isolatedComplete(new JSONObject().put("access",true),true,0)) {
            throw new AssertionError("独立游客图集、限权和播放器结果判定错误");
        }
        result.put("structured",true);
        if(!DouyinPlayer.isolatedComplete(result,true,0) || DouyinPlayer.formats(gallery,id,result,gallery,true).formats.size()!=1) {
            throw new AssertionError("独立游客图集未保留官方图片");
        }
        items.put(new JSONObject().put("kind","image").put("ext","jpg").put("url","https://p.douyinpic.com.invalid/not-original.jpg"));
        if(!DouyinPlayer.formats(gallery,id,result,gallery,true).formats.isEmpty()) {
            throw new AssertionError("独立游客图集不能返回来源无效的部分结果");
        }
    }

    private static void verifyBackupCdnAndSorting() throws Exception {
        String id="1234567890123";
        String page="https://www.douyin.com/video/"+id;
        String html="window._ROUTER_DATA = {\"loaderData\":{\"a\":{\"videoInfoRes\":{\"item_list\":[{"
                +"\"aweme_id\":\""+id+"\",\"video\":{\"play_addr\":{\"width\":720,\"height\":1280,"
                +"\"url_list\":[\"https://v1.douyinvod.com/a.mp4\",\"https://v3-dy-o.zjcdn.com/a.mp4\","
                +"\"https://v1.byteplusvod.com/a.mp4\",\"https://evil.example/a.mp4\"]}}}"
                +"]}}}};</script>";
        PlatformMedia.Result share=DouyinGuestSession.share(page,id,html);
        if(share==null || share.formats.size()!=1
                || share.formats.get(0).videoAlternates().size()!=2
                || !share.formats.get(0).videoAlternates().get(0).contains("zjcdn.com")
                || !share.formats.get(0).videoAlternates().get(1).contains("byteplusvod.com")) {
            throw new AssertionError("抖音分享页未保留有效的备用 CDN 地址");
        }
        String snssdkHtml="window._ROUTER_DATA = {\"loaderData\":{\"a\":{\"videoInfoRes\":{\"item_list\":[{"
                +"\"aweme_id\":\""+id+"\",\"video\":{\"play_addr\":{\"width\":720,\"height\":1280,"
                +"\"url_list\":[\"https://aweme.snssdk.com/aweme/v1/playwm/?video_id=abc\",\"http://v3-dy-o.zjcdn.com/b.mp4\"]}}}"
                +"]}}}};</script>";
        PlatformMedia.Result snssdkShare=DouyinGuestSession.share(page,id,snssdkHtml);
        if(snssdkShare==null || snssdkShare.formats.size()!=1
                || !snssdkShare.formats.get(0).url.equals("https://aweme.snssdk.com/aweme/v1/play/?video_id=abc")
                || snssdkShare.formats.get(0).videoAlternates().size()!=2
                || !snssdkShare.formats.get(0).videoAlternates().get(0).contains("/playwm/")
                || !snssdkShare.formats.get(0).videoAlternates().get(1).equals("https://v3-dy-o.zjcdn.com/b.mp4")) {
            throw new AssertionError("抖音分享页未正确识别 aweme.snssdk.com 或升级 http 抖音 CDN");
        }
        JSONObject item=new JSONObject().put("kind","http").put("ext","mp4").put("label","720p")
                .put("url","https://v1.douyinvod.com/a.mp4").put("height",720).put("bitrate",0)
                .put("alternates",new JSONArray()
                        .put("https://v3-dy-o.zjcdn.com/a.mp4")
                        .put("https://evil.example/bad.mp4"));
        PlatformMedia.Result isolated=DouyinPlayer.formats(page,id,new JSONObject().put("items",new JSONArray().put(item)),page,true);
        if(isolated.formats.size()!=1 || isolated.formats.get(0).videoAlternates().size()!=1
                || !isolated.formats.get(0).videoAlternates().get(0).contains("zjcdn.com")) {
            throw new AssertionError("抖音独立播放器未过滤或未保留备用 CDN 地址");
        }
        PlatformMedia.Format hls=new PlatformMedia.Format("720 HLS","a.ts","https://video.twimg.com/a.m3u8","","hls",720,0).withQuality(720);
        PlatformMedia.Format mp4=new PlatformMedia.Format("720 MP4","a.mp4","https://video.twimg.com/a.mp4","","http",720,0).withQuality(720);
        PlatformMedia.Result sorted=new PlatformMedia.Result("https://x.com/i/status/1","t",
                java.util.Arrays.asList(hls,mp4),java.util.Collections.emptyList());
        if(!"http".equals(sorted.formats.get(0).kind)) {
            throw new AssertionError("同分辨率与码率下应优先选择直链 MP4 而非 HLS");
        }
    }

    private static void verifyAccountRoute() {
        String id = "1234567890123";
        String video = DouyinPlayer.firstPage(id, false, true);
        String image = DouyinPlayer.firstPage(id, true, true);
        String guest = DouyinPlayer.firstPage(id, false, false);
        if (!video.equals("https://www.douyin.com/video/" + id)
                || !image.equals("https://www.douyin.com/note/" + id)
                || !guest.equals("https://open.douyin.com/player/video?vid=" + id)
                || !guest.equals(DouyinPlayer.firstPage(id, true, false))) {
            throw new AssertionError("抖音游客与已授权作品导航地址错误");
        }
        CookieManager jar = CookieManager.getInstance();
        String name = "maobu_test_" + UUID.randomUUID().toString().replace("-", "");
        String scope = "; Path=/video/; Secure";
        try {
            jar.setCookie(video, name + "=fixture" + scope);
            if (!String.valueOf(jar.getCookie(video)).contains(name + "=fixture")
                    || String.valueOf(jar.getCookie(guest)).contains(name + "=")
                    || String.valueOf(jar.getCookie(image)).contains(name + "=")) {
                throw new AssertionError("抖音已授权作品登录态的域名或路径作用域错误");
            }
        } finally {
            jar.setCookie(video, name + "=; Max-Age=0" + scope);
        }
    }
}
