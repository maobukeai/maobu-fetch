package app.maobu.fetch;

import android.graphics.BitmapFactory;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.os.Bundle;
import app.maobu.fetch.media.PlatformMedia;
import app.maobu.fetch.media.PublicPostFormats;
import java.io.File;
import java.io.FileInputStream;
import java.security.MessageDigest;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

/** Explicit network smoke test. The chosen public sample and test transfer run in scoped test storage. */
final class PublicPostChecks {
    static void run(Bundle options, Bundle result) throws Exception {
        String sample=options.getString("sample","video");
        if ("weibo".equals(sample)) { weibo(options, result); return; }
        boolean gallery="gallery".equals(sample), kuaishou="kuaishou".equals(sample);
        String page=gallery ? "https://www.tiktok.com/@addisonre/photo/7338943586698054958" :
                kuaishou ? "https://m.gifshow.com/fw/photo/3xwwuqndapzs6nu" : "https://www.tiktok.com/@hankgreen1/video/7047596209028074758";
        JSONObject raw=(JSONObject)EngineSmokeRunner.call(kuaishou?"kuaishou_inspect":"tiktok_inspect","url",page);
        if(kuaishou && raw.optBoolean("requiresAccess")) {
            result.putString("observed","官方原帖未向游客返回作品");return;
        }
        PlatformMedia.Result media=PublicPostFormats.result(raw);
        EngineSmokeRunner.check(media.anonymous && !media.formats.isEmpty(),"没有经验证的原帖文件");
        if(gallery) EngineSmokeRunner.check(media.formats.size()==2,"双图集条目数不符");
        PlatformMedia.Format choice=media.formats.get(gallery?1:0);
        String filename="public-sample-"+sample+(gallery?".jpg":".mp4");
        JSONObject task=PlatformDownloads.buildTask(media,choice,NativeEngine.args("filename",filename),"");
        JSONObject headers=task.getJSONObject("headers");
        EngineSmokeRunner.check(!headers.has("Cookie") && !headers.has("Authorization") && headers.has("Referer"),"公开传输头错误");
        String id=((JSONObject)NativeEngine.run("task_add",task)).getString("id");
        try {
            File file=EngineSmokeRunner.awaitFile(id);
            result.putString("selection",choice.label);
            result.putInt("formats",media.formats.size());
            result.putLong("bytes",file.length());
            result.putString("sha256",digest(file));
            if(gallery) {
                BitmapFactory.Options bounds=new BitmapFactory.Options();bounds.inJustDecodeBounds=true;
                BitmapFactory.decodeFile(file.getAbsolutePath(),bounds);
                EngineSmokeRunner.check(bounds.outWidth>0 && bounds.outHeight>0 && "image/jpeg".equals(bounds.outMimeType),"JPEG 图像不完整");
                result.putString("dimensions",bounds.outWidth+"x"+bounds.outHeight);
            } else inspectTracks(file,result);
        } finally {EngineSmokeRunner.call("task_remove","id",id,"deleteFiles",true);}
    }

    private static void weibo(Bundle options,Bundle result) throws Exception {
        String page=options.getString("page","https://m.weibo.cn/status/4189191225395228");
        Object parsed=EngineSmokeRunner.call("weibo_inspect","url",page);
        EngineSmokeRunner.check(parsed instanceof JSONObject,"微博游客入口没有返回公开格式");
        JSONObject raw=(JSONObject)parsed;
        EngineSmokeRunner.check(!raw.optBoolean("requiresAccess"),"微博要求官方权限，游客样本未通过");
        PlatformMedia.Result media=PublicPostFormats.result(raw);
        EngineSmokeRunner.check(media.anonymous && media.formats.size() >= 2,"未返回已确认的微博画质");
        JSONArray formats=raw.getJSONArray("formats");
        result.putInt("formats",media.formats.size());
        weiboFormat(result,formats,media,"weibo-sd",360,1126415,
                "e69ecdaef96d71dcc8b8bee467a432088090da906a310502e62f0e442d5f7d02");
        weiboFormat(result,formats,media,"weibo-hd",480,1810094,
                "17f407a0e005d2ab73b276e5d5e1d8345f89fecab7f9e521648f252738575aca");
    }

    private static void weiboFormat(Bundle result,JSONArray formats,PlatformMedia.Result media,
                                    String quality,int height,long bytes,String expected) throws Exception {
        String address="";
        for(int i=0;i<formats.length();i++) {
            JSONObject entry=formats.getJSONObject(i);
            if (quality.equals(entry.optString("format_id"))) { address=entry.getString("url"); break; }
        }
        PlatformMedia.Format selected=null;
        for(PlatformMedia.Format format:media.formats) {
            if (format.url.equals(address)) { selected=format; break; }
        }
        EngineSmokeRunner.check(selected != null && selected.height == height,"未选到微博画质 "+quality);
        JSONObject task=PlatformDownloads.buildTask(media,selected,
                NativeEngine.args("filename",quality+".mp4","expected_checksum",expected),"");
        JSONObject headers=task.getJSONObject("headers");
        EngineSmokeRunner.check(!headers.has("Cookie") && !headers.has("Authorization"),"公开任务带入了凭证");
        String id=((JSONObject)NativeEngine.run("task_add",task)).getString("id");
        try {
            File file=EngineSmokeRunner.awaitFile(id);
            String actual=digest(file);
            EngineSmokeRunner.check(file.length()==bytes && expected.equals(actual),"微博画质文件指纹不符 "+quality);
            Bundle tracks=new Bundle();
            inspectTracks(file,tracks);
            EngineSmokeRunner.check("audio/mp4a-latm".equals(tracks.getString("audio"))
                    && "video/avc".equals(tracks.getString("video"))
                    && (height+"x"+height).equals(tracks.getString("dimensions")), "微博画质音视频轨道不符 "+quality);
            result.putString(quality,tracks.getString("dimensions")+", "+file.length()+" bytes, SHA-256 "+actual);
        } finally {EngineSmokeRunner.call("task_remove","id",id,"deleteFiles",true);}
    }

    private static void inspectTracks(File file,Bundle result) throws Exception {
        MediaExtractor extractor=new MediaExtractor();
        try {
            extractor.setDataSource(file.getAbsolutePath());
            for(int i=0;i<extractor.getTrackCount();i++) {
                MediaFormat format=extractor.getTrackFormat(i);
                String mime=format.getString(MediaFormat.KEY_MIME);
                if(mime!=null && mime.startsWith("video/")) {
                    result.putString("video",mime);
                    result.putString("dimensions",format.getInteger(MediaFormat.KEY_WIDTH)+"x"+format.getInteger(MediaFormat.KEY_HEIGHT));
                } else if(mime!=null && mime.startsWith("audio/")) result.putString("audio",mime);
            }
            EngineSmokeRunner.check(result.containsKey("video"),"未识别视频轨");
        } finally {extractor.release();}
    }

    static String digest(File file)throws Exception {
        MessageDigest hash=MessageDigest.getInstance("SHA-256");
        try(FileInputStream stream=new FileInputStream(file)){
            byte[] buffer=new byte[65536];int n;
            while((n=stream.read(buffer))!=-1)hash.update(buffer,0,n);
        }
        StringBuilder out=new StringBuilder();
        for(byte b:hash.digest())out.append(String.format(Locale.ROOT,"%02x",b&255));
        return out.toString();
    }
}
