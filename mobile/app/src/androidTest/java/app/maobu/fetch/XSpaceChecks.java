package app.maobu.fetch;

import android.app.Instrumentation;
import android.content.Context;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.os.Bundle;
import android.webkit.WebSettings;
import app.maobu.fetch.media.PlatformMedia;
import org.json.JSONObject;
import java.io.File;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.Collections;
import java.util.Locale;
import java.util.UUID;

final class XSpaceChecks {
    private static final String REPLAY = "https://x.com/i/spaces/1OwxWwQOPlNxQ";
    private static final String CLOSED = "https://x.com/i/spaces/1qVAPYrXazooyR";

    static void run(Instrumentation test,Bundle output) throws Exception {
        Context context=test.getTargetContext().getApplicationContext();
        String agent=WebSettings.getDefaultUserAgent(context);
        JSONObject opened=MobileExtrasChecks.probe(context,REPLAY,agent);
        EngineSmokeRunner.check("guest".equals(opened.optString("source")),"公开回放没有使用游客解析");
        JSONObject audio=opened.getJSONArray("items").getJSONObject(0);
        EngineSmokeRunner.check(!audio.optBoolean("live") && "hls".equals(audio.getString("kind")) &&
                "m4a".equals(audio.getString("ext")),"没有返回该场回放的预期音频格式");
        PlatformMedia.Format format=new PlatformMedia.Format(audio.getString("label"),"replay.m4a",audio.getString("url"),"","hls",0,0)
            .withReferer(audio.optString("referer")).withUserAgent(audio.optString("ua"));
        PlatformMedia.Result result=new PlatformMedia.Result(REPLAY,"X Spaces",Collections.singletonList(format),Collections.emptyList());
        result.anonymous=true;
        TransferRuntime.init(context);
        JSONObject request=PlatformDownloads.buildTask(result,format,NativeEngine.args("filename","x-space-"+UUID.randomUUID()+".m4a"),agent);
        EngineSmokeRunner.check(!request.getJSONObject("headers").has("Cookie"),"公开回放任务不能带账号 Cookie");
        String id=MobileCommands.add(context,request).getString("id");
        MediaExtractor reader=new MediaExtractor();
        try {
            File file=EngineSmokeRunner.awaitFile(id);
            EngineSmokeRunner.check(file.length()==6_729_764 && file.getName().endsWith(".aac"),"回放成品类型或长度不正确");
            byte[] digest=MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(file.toPath()));
            StringBuilder hash=new StringBuilder();
            for(byte value:digest) hash.append(String.format(Locale.ROOT,"%02x",value & 255));
            EngineSmokeRunner.check(hash.toString().equals("0b229b570b89a505762a5740cde7c15b53e0a7fc71c55a652a884602cad700f9"),"回放音频帧与公开源不一致");
            reader.setDataSource(file.getPath());
            EngineSmokeRunner.check(reader.getTrackCount()==1,"回放应只有一条音轨");
            MediaFormat track=reader.getTrackFormat(0);
            EngineSmokeRunner.check("audio/mp4a-latm".equals(track.getString(MediaFormat.KEY_MIME)),"回放音轨不是 AAC");
            output.putLong("bytes",file.length());
            output.putString("sha256",hash.toString());
            if(track.containsKey(MediaFormat.KEY_DURATION)) output.putLong("durationUs",track.getLong(MediaFormat.KEY_DURATION));
            output.putString("replay","guest HLS replay completed, AAC verified");
        } finally {
            reader.release();
            NativeEngine.run("task_remove",NativeEngine.args("id",id,"deleteFiles",true));
        }
        JSONObject denied=MobileExtrasChecks.probe(context,CLOSED,agent);
        EngineSmokeRunner.check("unavailable".equals(denied.optString("state")) &&
                denied.optString("error").contains("未开放回放"),"无回放场次不能提示去登录");
        output.putString("closed",denied.getString("error"));
    }
}
