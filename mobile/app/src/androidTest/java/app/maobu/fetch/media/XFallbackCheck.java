package app.maobu.fetch.media;

import android.app.Activity;
import android.app.Instrumentation;
import android.os.Bundle;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONObject;

/** Only the embed host is refused. X's official response comes from the actual network. */
final class XFallbackCheck {
    private static final String FIXTURE_PAGE="https://x.com/i/status/123";
    private static final String OFFICIAL_POST="{\"id_str\":\"123\",\"text\":\"Fixture\",\"video\":{\"variants\":["
            +"{\"type\":\"video/mp4\",\"src\":\"https://video.twimg.com/ext_tw_video/42/vid/640x360/test.mp4\"}]}}";

    static void verifyRetries(Instrumentation test,Activity activity) throws Exception {
        verifyFallback(test,activity,403,null,1);
        for(int code:new int[]{429,503}) {
            verifyFallback(test,activity,code,null,2);
            verifyFallback(test,activity,code,"120",1);
        }
        verifyDrmStopsBeforeWebView(test, activity);
    }

    private static void verifyFallback(Instrumentation test,Activity activity,int code,String retryAfter,int expected) throws Exception {
        AtomicInteger thirdParty=new AtomicInteger(), official=new AtomicInteger();
        PlatformMedia.Result result=FxEmbedChecks.resolve(test,activity,FIXTURE_PAGE,url->{
            if("api.fxtwitter.com".equals(url.getHost())) {
                thirdParty.incrementAndGet();
                return reply(url,code,"",retryAfter);
            }
            if(!"cdn.syndication.twimg.com".equals(url.getHost())) throw new IOException("Unexpected host");
            official.incrementAndGet();
            return reply(url,200,OFFICIAL_POST,null);
        });
        if(thirdParty.get()!=expected || official.get()!=1 || !"X 官方".equals(result.source)
                || result.formats.size()!=1 || result.formats.get(0).height!=360) {
            throw new AssertionError("FxEmbed HTTP "+code+" 回退请求次数或格式错误");
        }
    }

    private static HttpURLConnection reply(URL url,int code,String body,String retryAfter) {
        return new HttpURLConnection(url) {
            @Override public void connect() {}
            @Override public void disconnect() {}
            @Override public boolean usingProxy() {return false;}
            @Override public int getResponseCode() {return code;}
            @Override public String getHeaderField(String name) {
                return "Retry-After".equalsIgnoreCase(name) ? retryAfter : null;
            }
            @Override public InputStream getInputStream() {
                return new ByteArrayInputStream(body.getBytes(StandardCharsets.UTF_8));
            }
        };
    }

    private static void verifyDrmStopsBeforeWebView(Instrumentation test, Activity activity) throws Exception {
        CompletableFuture<String> failure = new CompletableFuture<>();
        String protectedPost = new JSONObject(OFFICIAL_POST).put("has_drm", true).toString();
        XDirect.Connections network = url -> {
            if ("api.fxtwitter.com".equals(url.getHost())) return reply(url, 403, "", null);
            if ("cdn.syndication.twimg.com".equals(url.getHost())) return reply(url, 200, protectedPost, null);
            throw new IOException("Unexpected host");
        };
        test.runOnMainSync(() -> XDirect.resolve(activity, FIXTURE_PAGE, new PlatformMedia.Callback() {
            public void success(PlatformMedia.Result result) {
                failure.completeExceptionally(new AssertionError("DRM 结果进入下载选择"));
            }
            public void failure(String reason) { failure.complete(reason); }
            public void access(String url, String reason) {
                failure.completeExceptionally(new AssertionError("DRM 结果进入网页会话"));
            }
            public void cancelled() { failure.completeExceptionally(new AssertionError("查询取消")); }
        }, network));
        if (!failure.get(3, TimeUnit.SECONDS).contains("DRM"))
            throw new AssertionError("X 官方接口需要明确返回 DRM 错误");
    }

    static void verify(Instrumentation test,Activity activity,String page,Bundle output) throws Exception {
        AtomicInteger requests=new AtomicInteger();
        Proxy refused=new Proxy(Proxy.Type.HTTP,new InetSocketAddress("127.0.0.1",1));
        PlatformMedia.Result result=FxEmbedChecks.resolve(test,activity,page,url->{
            if("api.fxtwitter.com".equals(url.getHost())) {
                requests.incrementAndGet();
                return (HttpURLConnection)url.openConnection(refused);
            }
            return (HttpURLConnection)url.openConnection();
        });
        if(requests.get()!=2 || !"X 官方".equals(result.source) || result.formats.isEmpty())
            throw new AssertionError("FxEmbed 连接失败后的来源="+result.source+"，查询次数="+requests.get());
        output.putString("result","FxEmbed offline -> X official, "+result.formats.get(0).label);
    }
}
