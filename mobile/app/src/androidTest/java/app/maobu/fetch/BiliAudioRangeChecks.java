package app.maobu.fetch;

import android.os.Bundle;
import app.maobu.fetch.media.MediaResolver;
import app.maobu.fetch.media.PlatformMedia;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.json.JSONObject;

/** Opt-in transport measurements for the public P23 audio track. Never prints playback URLs or request headers. */
final class BiliAudioRangeChecks {
    private static final long AUDIO_BYTES=2_402_426L;

    static void run(PlatformMedia.Result parsed,PlatformMedia.Format choice,Bundle result) throws Exception {
        if(!parsed.page.contains("BV1X7411F744") || !parsed.title.contains("P23"))
            throw new AssertionError("本项测量仅适用于 GAMES101 第 23 集");
        List<String> sources=new ArrayList<>();sources.add(choice.audioUrl);sources.addAll(choice.audioAlternates());
        ExecutorService workers=Executors.newFixedThreadPool(Math.min(3,sources.size()));
        try {
            List<Future<String>> jobs=new ArrayList<>();
            for(String source:sources) jobs.add(workers.submit(()->measure(source,parsed,choice)));
            for(int i=0;i<jobs.size();i++) result.putString("audio"+i,jobs.get(i).get());
        } finally {workers.shutdownNow();}
    }

    private static String measure(String source,PlatformMedia.Result parsed,PlatformMedia.Format choice) throws Exception {
        URL url=new URL(source);
        JSONObject headers=MobileCommands.mediaHeaders(source,MediaResolver.refererFor(parsed.page,source),choice.userAgent);
        StringBuilder report=new StringBuilder(url.getHost());
        for(long n:new long[]{128*1024,512*1024,1024*1024,AUDIO_BYTES,0}) {
            HttpURLConnection http=(HttpURLConnection)url.openConnection();
            http.setInstanceFollowRedirects(false);http.setConnectTimeout(5000);http.setReadTimeout(8000);
            for(Iterator<String> i=headers.keys();i.hasNext();) {
                String key=i.next();http.setRequestProperty(key,headers.getString(key));
            }
            http.setRequestProperty("Accept-Encoding","identity");
            if(n!=0) http.setRequestProperty("Range","bytes=0-"+(n-1));
            long count=0;int status=0;String error="";
            MessageDigest sha=MessageDigest.getInstance("SHA-256");
            try {
                status=http.getResponseCode();
                if(status==200 || status==206) {
                    try(InputStream data=http.getInputStream()) {
                        byte[] block=new byte[32*1024];int size;
                        while((size=data.read(block))!=-1 && count<=AUDIO_BYTES) {count+=size;sha.update(block,0,size);}
                    }
                }
            } catch(Exception network) {error=network.getClass().getSimpleName();}
            finally {http.disconnect();}
            StringBuilder hash=new StringBuilder();
            for(byte v:sha.digest()) hash.append(String.format(Locale.ROOT,"%02x",v&255));
            report.append(' ').append(n==0?"GET":String.valueOf(n)).append('=').append(status).append('/')
                .append(count).append('/').append(hash.substring(0,12));
            if(!error.isEmpty()) report.append('/').append(error);
        }
        return report.toString();
    }
}
