package app.maobu.fetch;

import android.app.Activity;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.os.Bundle;
import android.os.SystemClock;
import android.webkit.WebSettings;
import app.maobu.fetch.media.PlatformMedia;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.UUID;
import org.json.JSONObject;

/** Downloads the explicitly selected public video through the production Android task builder and native manager. */
public final class XTaskCheck {
    public static void verify(Activity activity,PlatformMedia.Result result,PlatformMedia.Format choice,Bundle output) throws Exception {
        EngineSmokeRunner.check(
                "https://video.twimg.com/".equals(
                        NativeEngine.proxyLookupUri("https://video.twimg.com/v.mp4?tag=29&extra=a|b{c}[d]").toString()),
                "代理查询 URI 未能容错清洗非法查询字符");
        TransferRuntime.init(activity);
        String filename="x-instrumentation-"+UUID.randomUUID()+".mp4";
        JSONObject request=PlatformDownloads.buildTask(result,choice,NativeEngine.args("filename",filename),WebSettings.getDefaultUserAgent(activity));
        if(result.omitAccountHeaders) {
            JSONObject headers=request.getJSONObject("headers");
            EngineSmokeRunner.check(headers.length()==1 && headers.has("User-Agent"),"第三方媒体任务携带了会话或来源信息");
        }
        long started=SystemClock.elapsedRealtime();
        String id=MobileCommands.add(activity,request).getString("id");
        MediaExtractor reader=new MediaExtractor();
        try {
            // This optional probe downloads from a public CDN on the device's network.
            File file=EngineSmokeRunner.awaitFile(id,180_000);
            output.putLong("downloadMillis",SystemClock.elapsedRealtime()-started);
            EngineSmokeRunner.check(file.isFile() && file.getName().equals(filename),"任务完成文件与预期不同");
            MessageDigest sha=MessageDigest.getInstance("SHA-256");
            try(InputStream in=new FileInputStream(file)) {
                byte[] buffer=new byte[32768];int n;
                while((n=in.read(buffer))!=-1) sha.update(buffer,0,n);
            }
            StringBuilder digest=new StringBuilder();
            for(byte b:sha.digest()) digest.append(String.format(Locale.ROOT,"%02x",b&255));
            reader.setDataSource(file.getPath());
            int videos=0,audios=0;
            for(int i=0;i<reader.getTrackCount();i++) {
                MediaFormat f=reader.getTrackFormat(i);
                String mime=f.getString(MediaFormat.KEY_MIME);
                if(mime!=null && mime.startsWith("video/")) {
                    videos++;output.putString("dimensions",f.getInteger(MediaFormat.KEY_WIDTH)+"x"+f.getInteger(MediaFormat.KEY_HEIGHT));
                    EngineSmokeRunner.check(choice.height==f.getInteger(MediaFormat.KEY_HEIGHT),"实际清晰度与解析值不符");
                }
                if(mime!=null && mime.startsWith("audio/")) audios++;
            }
            EngineSmokeRunner.check(videos>0 && audios>0,"公开视频缺少音视频轨道");
            output.putInt("videoTracks",videos);output.putInt("audioTracks",audios);
            output.putString("sha256",digest.toString());output.putLong("bytes",file.length());
            output.putString("task","native manager completed");
        } finally {reader.release();NativeEngine.run("task_remove",NativeEngine.args("id",id,"deleteFiles",true));}
    }
}
