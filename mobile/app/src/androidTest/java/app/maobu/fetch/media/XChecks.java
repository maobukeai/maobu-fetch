package app.maobu.fetch.media;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.Intent;
import android.os.Bundle;
import android.view.ViewGroup;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import org.json.JSONObject;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import app.maobu.fetch.XTaskCheck;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/** Exercises the actual packaged X reader in Android System WebView. Network posts are opt-in. */
public final class XChecks {
    private static final String POST="https://x.com/example/status/123";

    public static void run(Instrumentation test,Bundle args,Bundle output) throws Exception {
        MediaChecks.verify();
        FxEmbedChecks.verify();
        check(TweetMedia.requiresAccount(new JSONObject().put("possibly_sensitive",true)),"匿名敏感内容未进入官方会话");
        check(TweetMedia.requiresAccount(new JSONObject().put("__typename","TweetTombstone")),"空帖没有进入官方会话");
        Intent launch=test.getTargetContext().getPackageManager().getLaunchIntentForPackage(test.getTargetContext().getPackageName());
        Activity activity=test.startActivitySync(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        try {
            if("yes".equals(args.getString("watchdogOnly"))) {
                output.putString("phase","X script watchdog");
                XWatchdogChecks.verify(test,activity);
                output.putString("result","Missing X script callback hits the 18-second budget, then ignores late results");
                return;
            }
            output.putString("phase","public API fallback");
            XFallbackCheck.verifyRetries(test,activity);
            if("yes".equals(args.getString("fallbackOnly"))) {
                output.putString("result","X official fallback, bounded retries, and server cooldown verified");
                return;
            }
            if(args.containsKey("fxPage")) {
                output.putString("phase","public FxEmbed post");
                FxEmbedChecks.network(test,activity,args.getString("fxPage"),args,output);
                return;
            }
            if("yes".equals(args.getString("officialOnly"))) {
                output.putString("phase","official X page");
                XPublicPageCheck.run(test,activity,args.getString("page",""),output);
                return;
            }
            output.putString("phase","local X WebView document");
            verifyDocument(test,activity);
            String page=args.getString("page");
            if(page==null) output.putString("result","Official warning, user confirmation, mixed album and target isolation verified");
            else {
                output.putString("phase","public X download");
                verifyNetwork(test,activity,page,args.getString("expect","either"),output);
                if("yes".equals(args.getString("authControls")) && output.containsKey("access"))
                    XAccessChecks.run(test,activity,page,output);
            }
        } finally { test.runOnMainSync(activity::finish); }
    }

    private static void verifyDocument(Instrumentation test,Activity activity) throws Exception {
        String script;
        try(InputStream in=activity.getAssets().open("x-post.js")) { script=MediaResolver.text(in,65536); }
        String content="<meta name='viewport' content='width=device-width'><style>img,video{width:60px;height:40px}button{min-width:44px}</style>"+
                "<article><a href='/example/status/123'><time>now</time></a><div data-testid='tweetText'>Fixture</div>"+
                "<button id='warning' onclick='this.remove()'>Show</button>"+
                "<div data-testid='tweetPhoto'><a href='/example/status/123/photo/1'><img src='https://pbs.twimg.com/media/one?format=png'></a></div>"+
                "<video id='player' poster='https://pbs.twimg.com/ext_tw_video_thumb/22/img/thumb.jpg'></video>"+
                "<div data-testid='tweetPhoto' style='filter:blur(10px)'><img src='https://pbs.twimg.com/media/hidden.jpg'></div>"+
                "<div data-testid='quoteTweet'><div data-testid='tweetPhoto'><img src='https://pbs.twimg.com/media/quote.jpg'></div></div>"+
                "</article><article><a href='/example/status/999'><time>today</time></a><div data-testid='tweetPhoto'>"+
                "<img src='https://pbs.twimg.com/media/reply.jpg'></div></article>"+
                "<script>document.querySelector('video').__reactProps$sample={videoConfig:{variants:["+
                "{url:'https://video.twimg.com/ext_tw_video/22/pu/vid/1280x720/test.mp4',bitrate:1600000},"+
                "{url:'https://video.twimg.com/ext_tw_video/22/pu/vid/640x360/test.mp4',bitrate:800000},"+
                "{url:'https://video.twimg.com/ext_tw_video/33/pu/vid/1920x1080/other.mp4'}]}}</script>";
        WebView[] browser=new WebView[1];
        CompletableFuture<Boolean> loaded=new CompletableFuture<>();
        byte[] document=content.getBytes(StandardCharsets.UTF_8);
        ViewGroup parent=activity.findViewById(android.R.id.content);
        test.runOnMainSync(()->{
            WebView web=browser[0]=new WebView(activity);
            web.getSettings().setJavaScriptEnabled(true);
            web.setWebViewClient(new WebViewClient(){
                @Override public WebResourceResponse shouldInterceptRequest(WebView view,WebResourceRequest request) {
                    if(request.isForMainFrame() && POST.equals(request.getUrl().toString()))
                        return new WebResourceResponse("text/html","UTF-8",new ByteArrayInputStream(document));
                    return new WebResourceResponse("text/plain","UTF-8",204,"No Content",
                            java.util.Collections.emptyMap(),new ByteArrayInputStream(new byte[0]));
                }
                @Override public void onPageFinished(WebView view,String url){
                    if(POST.equals(url)) loaded.complete(true);
                }
                @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                    if(request.isForMainFrame())
                        loaded.completeExceptionally(new AssertionError("X 本地测试页面加载失败："+error.getErrorCode()));
                }
            });
            parent.addView(web,new ViewGroup.LayoutParams(-1,-1));
            web.loadUrl(POST);
        });
        try {
            await(loaded,15,"等待 X 本地测试页面加载超时");
            String probe=script+"('123')";
            check("confirm".equals(eval(test,browser[0],probe).getString("state")),"未尊重网页的显示确认");
            JSONObject result=eval(test,browser[0],"document.querySelector('#warning').click();"+probe);
            PlatformMedia.Result parsed=TweetMedia.visiblePost(result,"123",POST);
            check(parsed.formats.size()==3,"目标帖子图集、视频档位或隐藏过滤错误");
            check(parsed.formats.get(0).height==720 && parsed.formats.get(1).height==360,"默认清晰度或档位排序错误");
            check(parsed.formats.get(2).url.endsWith("name=orig") && parsed.formats.get(2).group.equals("image-1"),"未保留原图或图集分组");
            check(parsed.formats.get(0).group.equals("video-2"),"不同视频的画质没有独立分组");
            check("navigation".equals(eval(test,browser[0],script+"('999')").getString("state")),"采集了其他帖子");
            check("age".equals(eval(test,browser[0],"document.body.innerHTML='<main>此媒体受年龄限制</main>';"+probe).getString("state")),
                    "中文年龄提示未识别");
            check("login".equals(eval(test,browser[0],"document.body.innerHTML='<main>请登录后才能查看帖子</main>';"+probe).getString("state")),
                    "中文登录提示未识别");
        } finally { test.runOnMainSync(()->{parent.removeView(browser[0]);browser[0].destroy();}); }
    }

    private static JSONObject eval(Instrumentation test,WebView web,String script) throws Exception {
        CompletableFuture<String> value=new CompletableFuture<>();
        test.runOnMainSync(()->web.evaluateJavascript(script,value::complete));
        return new JSONObject(await(value,8,"等待 X 本地页面脚本超时"));
    }

    private static <T> T await(CompletableFuture<T> result,long seconds,String message) throws Exception {
        try { return result.get(seconds,TimeUnit.SECONDS); }
        catch(TimeoutException error) { throw new AssertionError(message,error); }
    }

    private static void verifyNetwork(Instrumentation test,Activity activity,String page,String expect,Bundle output) throws Exception {
        CompletableFuture<PlatformMedia.Result> resolved=new CompletableFuture<>();
        test.runOnMainSync(()->XDirect.resolve(activity,page,"",new PlatformMedia.Callback() {
            public void success(PlatformMedia.Result result){resolved.complete(result);}
            public void failure(String reason){resolved.completeExceptionally(new AssertionError(reason));}
            public void cancelled(){resolved.completeExceptionally(new AssertionError("解析意外取消"));}
            public void access(String url,String reason){
                if(!url.equals(XDirect.canonical(MediaLinks.web(page)).toString()) || reason.isEmpty())
                    resolved.completeExceptionally(new AssertionError("缺少官方确认入口"));
                else {output.putString("access",reason);resolved.complete(null);}
            }
        }));
        PlatformMedia.Result result=resolved.get(40,TimeUnit.SECONDS);
        if(result==null) {
            check(!"media".equals(expect),"公开样例未取得下载地址");
            output.putString("result","Official account or network action requested");return;
        }
        check(!result.formats.isEmpty(),"空播放列表");
        PlatformMedia.Format best=result.formats.get(0);
        output.putString("result","formats="+result.formats.size()+" best="+best.height+"p");
        if("media".equals(expect)) {
            check(best.height>0 && "http".equals(best.kind),"公开视频最高档位缺失");
            XTaskCheck.verify(activity,result,best,output);
        }
    }

    private static void check(boolean value,String why){if(!value) throw new AssertionError(why);}
}
