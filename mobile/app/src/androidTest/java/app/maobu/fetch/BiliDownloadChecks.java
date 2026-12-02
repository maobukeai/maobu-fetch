package app.maobu.fetch;

import android.app.Instrumentation;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMetadataRetriever;
import android.media.MediaPlayer;
import android.os.Bundle;
import android.os.SystemClock;
import android.webkit.WebSettings;
import app.maobu.fetch.media.BiliChecks;
import app.maobu.fetch.media.PlatformMedia;
import java.io.File;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

/** Verify the actual Android resolver, task builder, JNI download and exported media together. */
final class BiliDownloadChecks {
    static void run(Instrumentation test,Bundle args,Bundle report) throws Exception {
        BiliChecks.fixtures();
        String page=args.getString("page","");
        if(args.containsKey("saved")) {
            File saved=new File(test.getTargetContext().getCacheDir(),args.getString("saved")).getCanonicalFile();
            if(!saved.toPath().startsWith(test.getTargetContext().getCacheDir().getCanonicalFile().toPath())) throw new AssertionError("样本路径无效");
            report.putString("result",inspect(saved)); return;
        }
        if (page.isEmpty()) {
            mirrorTask();
            report.putString("result","Bili catalog, DRM, preview, formats and scoped track alternates verified"); return;
        }
        String ua=WebSettings.getDefaultUserAgent(test.getTargetContext());
        PlatformMedia.Result first=BiliChecks.resolve(page,"",ua);
        String chosen=args.getString("episode","");
        PlatformMedia.Result parsed=chosen.isEmpty()?first:BiliChecks.resolve(page,chosen,ua);
        if (!chosen.isEmpty()) {
            boolean selected=false;
            for (PlatformMedia.Episode e:parsed.episodes) selected|=chosen.equals(e.id) && e.current;
            EngineSmokeRunner.check(selected && !first.page.equals(parsed.page),"选集没有切换作品");
        }
        int index="lowest".equals(args.getString("quality"))?parsed.formats.size()-1:0;
        EngineSmokeRunner.check(!parsed.formats.isEmpty(),"平台未提供画质："+parsed.notice);
        PlatformMedia.Format format=parsed.formats.get(index);
        String measurement=args.getString("audioRanges","");
        if ("yes".equals(measurement) || "paired".equals(measurement)) {
            BiliAudioRangeChecks.run(parsed,format,report);
            if("yes".equals(measurement)) return;
        }
        File root=new File(test.getTargetContext().getCacheDir(),"bili-check-"+UUID.randomUUID());
        NativeEngine.initTrust(test.getTargetContext().getApplicationContext());
        EngineSmokeRunner.call("init","dataDir",new File(root,"data").getPath(),"downloadDir",new File(root,"files").getPath());
        try {
            JSONObject task=PlatformDownloads.buildTask(parsed,format,new JSONObject(),ua);
            JSONObject row=(JSONObject)NativeEngine.run("task_add",task);
            String id=row.getString("id");
            boolean live=parsed.page.startsWith("https://live.bilibili.com/");
            File saved=awaitFile(id,live);
            String media=inspect(saved);
            report.putString("result","choices="+parsed.episodes.size()+" formats="+parsed.formats.size()+" selected="+format.label+
                    " kind="+format.kind+" bytes="+saved.length()+" "+media);
            report.putString("fixturePath",saved.getPath());
        } finally { EngineSmokeRunner.call("shutdown"); }
    }
    private static File awaitFile(String id,boolean live) throws Exception {
        long end=SystemClock.elapsedRealtime()+150_000;
        boolean finished=false;
        String status="";
        while(SystemClock.elapsedRealtime()<end) {
            JSONArray rows=(JSONArray)EngineSmokeRunner.call("tasks_list");
            for(int i=0;i<rows.length();i++) {
                JSONObject row=rows.getJSONObject(i);
                if(!id.equals(row.optString("id"))) continue;
                status=row.optString("status");
                if("failed".equals(status) || "remote-changed".equals(status)) throw new AssertionError("下载失败："+row.optString("error").replaceAll("https?://\\S+","[地址]"));
                if("completed".equals(status)) return new File((String)EngineSmokeRunner.call("task_file_path","id",id));
                if(live && !finished && row.optLong("downloaded_bytes")>128_000 && row.optJSONObject("media")!=null && row.getJSONObject("media").optBoolean("is_live")) {
                    EngineSmokeRunner.call("task_action","id",id,"action","finish");finished=true;
                }
            }
            EngineSmokeRunner.call("events","timeoutMs",350);
        }
        throw new AssertionError("未在时限完成下载："+status);
    }
    private static void mirrorTask() throws Exception {
        PlatformMedia.Result media=BiliChecks.mirrorFixture();
        PlatformMedia.Format f=media.formats.get(0);
        android.webkit.CookieManager cookies=android.webkit.CookieManager.getInstance();
        String name="maobu_test_"+UUID.randomUUID().toString().replace("-","");
        String mirror=f.videoAlternates().get(0);
        cookies.setCookie(f.url,name+"=main; Path=/video/main; Secure; Max-Age=60");
        cookies.setCookie(mirror,name+"=mirror; Path=/video/mirror; Secure; Max-Age=60");
        try {
            JSONObject task=PlatformDownloads.buildTask(media,f,new JSONObject(),"Test");
            JSONObject tracks=task.getJSONObject("tracks"),video=tracks.getJSONObject("video"),audio=tracks.getJSONObject("audio");
            JSONArray alternates=video.getJSONArray("alternates");
            EngineSmokeRunner.check(media.page.equals(task.getString("url")) && !task.has("headers") &&
                    !task.has("alternates") && alternates.length()==3,"双轨任务地址封装错误");
            EngineSmokeRunner.check(video.getString("url").equals(f.url) && audio.getString("url").equals(f.audioUrl) &&
                    video.getJSONObject("headers").optString("Cookie").contains(name+"=main"),"主轨道请求信息不正确");
            for(int i=0;i<alternates.length();i++) {
                JSONObject item=alternates.getJSONObject(i),headers=item.getJSONObject("headers");
                EngineSmokeRunner.check(item.getString("url").equals(f.videoAlternates().get(i)) &&
                        headers.getString("Referer").equals("https://www.bilibili.com/") &&
                        headers.getString("User-Agent").equals(f.userAgent),"备源请求地址或请求头不一致");
                String cookie=headers.optString("Cookie");
                EngineSmokeRunner.check(i==0 ? cookie.contains(name+"=mirror") && !cookie.contains(name+"=main") :
                    !cookie.contains(name+"="),"备源继承了其他地址的 Cookie");
            }
            JSONObject audioMirror=audio.getJSONArray("alternates").getJSONObject(0);
            EngineSmokeRunner.check(audioMirror.getString("url").equals(f.audioAlternates().get(0)) &&
                    !audioMirror.getJSONObject("headers").optString("Cookie").contains(name+"="),"音频备源的请求信息不独立");
        } finally {
            cookies.setCookie(f.url,name+"=; Path=/video/main; Secure; Max-Age=0");
            cookies.setCookie(mirror,name+"=; Path=/video/mirror; Secure; Max-Age=0");
        }
    }

    private static String inspect(File file) throws Exception {
        EngineSmokeRunner.check(file.length()>1024,"媒体为空");
        MediaExtractor reader=new MediaExtractor();
        try {
            reader.setDataSource(file.getPath());
            String video="",audio="";
            long duration=0;
            int videoId=-1;
            for(int i=0;i<reader.getTrackCount();i++) {
                MediaFormat track=reader.getTrackFormat(i);
                String mime=track.getString(MediaFormat.KEY_MIME);
                if(mime.startsWith("video/")) {
                    videoId=i;
                    video=mime+" "+track.getInteger(MediaFormat.KEY_WIDTH)+"x"+track.getInteger(MediaFormat.KEY_HEIGHT);
                    if(track.containsKey(MediaFormat.KEY_DURATION)) duration=track.getLong(MediaFormat.KEY_DURATION);
                }
                if(mime.startsWith("audio/")) audio=mime;
            }
            EngineSmokeRunner.check(!video.isEmpty() && !audio.isEmpty(),"保存文件缺少视频或音频");
            reader.selectTrack(videoId);
            reader.seekTo(20_000_000L,MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
            MediaMetadataRetriever metadata=new MediaMetadataRetriever();
            try {
                metadata.setDataSource(file.getPath());
                String metadataMs=metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
                MediaPlayer player=new MediaPlayer();
                try {
                    player.setDataSource(file.getPath());player.prepare();
                    int ms=player.getDuration();
                    player.start();player.seekTo(20_000);SystemClock.sleep(450);
                    int actual=player.getCurrentPosition();
                    if (file.getName().endsWith(".mp4")) {
                        EngineSmokeRunner.check(ms>0 && duration>0,"Android 系统播放器无法读取 MP4 时长");
                        if (ms>=25_000) EngineSmokeRunner.check(reader.getSampleTime()>0 && actual>2000,"MP4 未能拖动播放位置");
                    }
                    return video+" "+audio+" duration_us="+duration+" metadata_ms="+metadataMs+" seek20_us="+reader.getSampleTime()
                            +" player_ms="+ms+" player_seek20="+actual;
                } finally { player.release(); }
            } finally { metadata.release(); }
        } finally { reader.release(); }
    }
}
