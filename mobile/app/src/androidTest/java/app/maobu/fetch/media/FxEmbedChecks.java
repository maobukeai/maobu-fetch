package app.maobu.fetch.media;

import android.app.Activity;
import android.app.Instrumentation;
import android.os.Bundle;
import app.maobu.fetch.XTaskCheck;
import org.json.JSONArray;
import org.json.JSONObject;
import java.net.URI;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

final class FxEmbedChecks {
    private static final String ID="123";
    private static final String PAGE="https://x.com/i/status/123";
    private static final String CDN="https://video.twimg.com/ext_tw_video/333/pu/vid/";

    static void verify() throws Exception {
        URI share=URI.create("https://twitter.com/Sample/status/123/video/1?s=20&t=tracking#test");
        check(XDirect.fxEndpoint(share).toString().equals("https://api.fxtwitter.com/status/123"),"查询地址含分享参数或账号信息");
        check(!XDirect.isStatus("https://x.com.fake.invalid/Sample/status/123"),"接受了非 X 帖子来源");
        for(String mirror:new String[]{
                "https://fxtwitter.com/Sample/status/123/en?s=20",
                "https://d.fxtwitter.com/Sample/status/123",
                "https://vxtwitter.com/Sample/statuses/123",
                "https://g.vxtwitter.com/Sample/status/123",
                "https://fixupx.com/Sample/status/123/photo/1",
                "https://fixvx.com/Sample/status/123",
                "https://www.twittpr.com/Sample/status/123"}) {
            URI normalized=XDirect.canonical(URI.create(mirror));
            check(normalized!=null && "https://x.com/Sample/status/123".equals(normalized.toString()),
                    "X 镜像链接未归一化为标准 x.com 帖子: "+mirror);
            check("https://api.fxtwitter.com/status/123".equals(XDirect.fxEndpoint(URI.create(mirror)).toString()),
                    "X 镜像链接未直通 FxEmbed: "+mirror);
        }
        check(!XDirect.isStatus("https://fxtwitter.com.fake.invalid/Sample/status/123"),"接受了仿冒 X 镜像域");
        String shortHtml="<noscript><META content=\"0;URL=https://twitter.com/example/status/123?s=20&amp;t=test\" http-equiv='Refresh'></noscript>";
        check(XDirect.fxEndpoint(URI.create(XDirect.shortRefresh(shortHtml))).toString().endsWith("/status/123"),"未处理短链页面的零延迟跳转");
        String quotedShortHtml="<meta http-equiv=\"refresh\" content=\"0;URL='https://x.com/example/status/123?s=20'\">";
        check(XDirect.fxEndpoint(URI.create(XDirect.shortRefresh(quotedShortHtml))).toString().endsWith("/status/123"),"未剥离短链 refresh 内层引号");
        check(XDirect.shortRefresh("<a href='https://x.com/i/status/9'>x</a>")==null,"短链页面中的无关链接被当作跳转");
        String space="https://x.com/i/spaces/1WXKPoAdYjngJK";
        check(XDirect.canonicalSpace(URI.create("https://mobile.twitter.com/i/spaces/1WXKPoAdYjngJK/peek?s=20")).toString().equals(space),"X Spaces 分享地址没有规范化");
        check(XDirect.canonicalSpace(URI.create("https://x.com.fake.invalid/i/spaces/1WXKPoAdYjngJK"))==null,"X Spaces 接受了仿冒域名");
        JSONArray variants=new JSONArray()
            .put(format(CDN+"640x360/test.mp4","video/mp4",832000))
            .put(format(CDN+"high.mp4","video/mp4",10368000))
            .put(format(CDN+"1280x720/test.mp4","video/mp4",2176000))
            .put(format(CDN+"480x270/test.mp4","video/mp4",256000))
            .put(format(CDN+"playlist.m3u8","application/x-mpegURL",0))
            .put(format(CDN.replace("/333/","/777/")+"1280x720/foreign.mp4","video/mp4",999999))
            .put(format("https://video.twimg.com.other.invalid/fake.mp4","video/mp4",999999))
            .put(format("https://private@video.twimg.com/fake.mp4","video/mp4",999999))
            .put(format("https://video.twimg.com:444/fake.mp4","video/mp4",999999))
            .put(format("http://video.twimg.com/fake.mp4","video/mp4",999999));
        JSONObject video=new JSONObject().put("type","video").put("id","333").put("url",CDN+"high.mp4")
            .put("width",1922).put("height",1080).put("variants",variants)
            .put("formats",new JSONArray().put(new JSONObject().put("container","mp4")
                    .put("bitrate",2176000).put("url",CDN+"1280x720/test.mp4")));
        JSONObject image=new JSONObject().put("type","photo").put("url","https://pbs.twimg.com/media/photo.jpg");
        JSONObject otherImage=new JSONObject().put("type","photo").put("url","https://pbs.twimg.com/media/quote.jpg");
        JSONObject video2=new JSONObject().put("type","video").put("id","334").put("url",CDN.replace("/333/","/334/")+"240x180/other.mp4");
        JSONObject media=new JSONObject().put("all",new JSONArray().put(image).put(video).put(video2))
            .put("videos",new JSONArray().put(video)).put("external",otherImage);
        JSONObject other=new JSONObject().put("media",new JSONObject().put("all",new JSONArray().put(otherImage)));
        JSONObject tweet=new JSONObject().put("id",ID).put("media",media).put("quote",other).put("reply",other);
        JSONObject body=new JSONObject().put("code",200).put("tweet",tweet);
        PlatformMedia.Result result=FxEmbedPost.parse(body,ID,PAGE);
        check(result.formats.size()==7 && result.omitAccountHeaders,"重复或非当前附件混入结果");
        int[] heights={1080,720,360,270};
        for(int i=0;i<heights.length;i++) {
            PlatformMedia.Format f=result.formats.get(i);
            check(f.group.equals("video-2") && f.height==heights[i],"真实清晰度或视频分组错误");
        }
        check(result.formats.get(0).label.contains("1922×1080"),"独立变体缺少实际宽高");
        check(result.formats.stream().anyMatch(f->f.kind.equals("hls") && f.height==0 && f.group.equals("video-2")),"HLS 被伪造为某个分辨率");
        check(result.formats.stream().anyMatch(f->f.group.equals("video-3")),"多视频分组错误");
        check(result.formats.stream().anyMatch(f->f.group.equals("image-1") && f.url.endsWith("name=orig")),"漏掉图集原图");
        rejected(body.put("tweet",new JSONObject().put("id","124").put("media",media)));
        rejected(body.put("tweet",new JSONObject().put("id",ID).put("quote",other)));
        rejected(body.put("code",403).put("tweet",tweet));
        body.put("code",200);
        rejected(body.put("tweet",new JSONObject(tweet.toString()).put("author",new JSONObject().put("protected",true))));
        rejected(body.put("tweet",new JSONObject(tweet.toString()).put("tombstone",new JSONObject())));
        rejected(body.put("tweet",new JSONObject(tweet.toString()).put("is_drm",true)));
        body.put("tweet",tweet);
        video.put("has_drm",new JSONObject());
        rejected(body);
        video.remove("has_drm");
        variants.getJSONObject(0).put("_has_drm",true);
        rejected(body);
        variants.getJSONObject(0).put("_has_drm",false);
        check(FxEmbedPost.parse(body,ID,PAGE).formats.size()==7,"未声明保护的清晰度被丢弃");
        String dynTok=XDirect.syndicationToken("1349794411333394432");
        check(!dynTok.isEmpty() && !"5".equals(dynTok) && dynTok.matches("[1-9a-z]+"),"X 动态 syndication token 计算异常");
        JSONObject vxBody=new JSONObject().put("tweetID",ID).put("text","Vx clip").put("possibly_sensitive",false)
                .put("media_extended",new JSONArray()
                        .put(new JSONObject().put("id_str","13_333").put("type","video")
                                .put("url",CDN+"1280x720/test.mp4")
                                .put("size",new JSONObject().put("width",1280).put("height",720)))
                        .put(new JSONObject().put("type","image").put("url","https://pbs.twimg.com/media/vx.jpg")));
        PlatformMedia.Result vx=VxTwitterPost.parse(vxBody,ID,PAGE);
        check("VxTwitter".equals(vx.source) && vx.omitAccountHeaders && vx.formats.size()==2
                && vx.formats.get(0).height==720 && vx.formats.get(1).url.endsWith("name=orig"),
                "VxTwitter 兜底解析结果异常");
        PlatformMedia.Result vxSensitive=VxTwitterPost.parse(new JSONObject(vxBody.toString()).put("possibly_sensitive",true),ID,PAGE);
        check("VxTwitter".equals(vxSensitive.source) && vxSensitive.formats.size()==2,
                "VxTwitter 公开非 DRM 敏感媒体不应误弹年龄限制");
        check(!TweetMedia.blocksPublicFallback(new JSONObject().put("possibly_sensitive",true)),
                "possibly_sensitive 不应阻断 VxTwitter 公开兜底");
        check(!TweetMedia.blocksPublicFallback(new JSONObject()
                        .put("__typename","TweetTombstone")
                        .put("tombstone",new JSONObject().put("text",new JSONObject().put("text","Age-restricted adult content")))),
                "年龄限制提示不应阻断 VxTwitter 公开非 DRM 兜底");
        check(TweetMedia.blocksPublicFallback(new JSONObject()
                        .put("__typename","TweetTombstone")
                        .put("tombstone",new JSONObject().put("text",new JSONObject().put("text","This Post was deleted by the Post author.")))),
                "已删除帖子必须阻断公开兜底");
        check(TweetMedia.blocksPublicFallback(new JSONObject().put("isProtected",true)),
                "受保护账号必须阻断公开兜底");
        boolean rejectedTombstone=false;
        try { VxTwitterPost.parse(new JSONObject(vxBody.toString()).put("tombstone",new JSONObject()),ID,PAGE); }
        catch(XMediaAccess.NeedsAccount expected) { rejectedTombstone=true; }
        check(rejectedTombstone,"VxTwitter 未拦截 tombstone 帖子进入官方会话");
        boolean rejectedProtected=false;
        try { VxTwitterPost.parse(new JSONObject(vxBody.toString()).put("isProtected",true),ID,PAGE); }
        catch(XMediaAccess.NeedsAccount expected) { rejectedProtected=true; }
        check(rejectedProtected,"VxTwitter 未拦截受保护账号帖子");
    }

    static PlatformMedia.Result resolve(Instrumentation test,Activity activity,String page,XDirect.Connections network) throws Exception {
        CompletableFuture<PlatformMedia.Result> resolved=new CompletableFuture<>();
        PlatformMedia.Callback callbacks=new PlatformMedia.Callback() {
            public void success(PlatformMedia.Result result) { resolved.complete(result); }
            public void access(String url,String reason) { resolved.completeExceptionally(new AssertionError(reason)); }
            public void failure(String reason) { resolved.completeExceptionally(new AssertionError(reason)); }
            public void cancelled() { resolved.completeExceptionally(new AssertionError("查询取消")); }
        };
        test.runOnMainSync(()->{
            if(network==null) XDirect.resolve(activity,page,"",callbacks);
            else XDirect.resolve(activity,page,callbacks,network);
        });
        return resolved.get(50,TimeUnit.SECONDS);
    }

    static void network(Instrumentation test,Activity activity,String page,Bundle args,Bundle output) throws Exception {
        if("yes".equals(args.getString("fxUnavailable"))) {
            XFallbackCheck.verify(test,activity,page,output);
            return;
        }
        PlatformMedia.Result result=resolve(test,activity,page,null);
        check("FxEmbed".equals(result.source) && XDirect.isStatus(result.accessUrl),"默认来源或官方原帖入口错误");
        StringBuilder options=new StringBuilder();
        for(PlatformMedia.Format format:result.formats) {
            if(options.length()>0) options.append(", ");
            options.append(format.label);
        }
        output.putString("result","FxEmbed "+options);
        if("yes".equals(args.getString("fxDownload"))) {
            int requestedHeight=Integer.parseInt(args.getString("fxHeight","0"));
            PlatformMedia.Format format=requestedHeight==0 ? result.formats.get(0) :
                    result.formats.stream().filter(f->f.height==requestedHeight && "http".equals(f.kind)).findFirst()
                            .orElseThrow(()->new AssertionError("公开视频未提供所选画质"));
            XTaskCheck.verify(activity,result,format,output);
        }
    }

    private static JSONObject format(String url,String mime,int rate) throws Exception {
        return new JSONObject().put("url",url).put("content_type",mime).put("bitrate",rate);
    }

    private static void rejected(JSONObject body) {
        try { FxEmbedPost.parse(body,ID,PAGE); }
        catch(IllegalArgumentException expected) { return; }
        throw new AssertionError("错误帖子或状态被接受");
    }

    private static void check(boolean value,String message) { if(!value) throw new AssertionError(message); }
}
