package app.maobu.fetch.media;

import android.app.Activity;
import android.app.Instrumentation;
import android.os.Bundle;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.util.concurrent.atomic.AtomicInteger;

/** Only the embed host is refused. X's official response comes from the actual network. */
final class XFallbackCheck {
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
        if(requests.get()!=1 || !"X 官方".equals(result.source) || result.formats.isEmpty())
            throw new AssertionError("FxEmbed 连接失败后的来源="+result.source+"，查询次数="+requests.get());
        output.putString("result","FxEmbed offline -> X official, "+result.formats.get(0).label);
    }
}
