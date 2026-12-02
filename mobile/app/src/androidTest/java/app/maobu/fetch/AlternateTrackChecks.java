package app.maobu.fetch;

import android.os.Bundle;
import android.os.SystemClock;
import android.util.Base64;
import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONArray;
import org.json.JSONObject;

/** Independent CDN origins advertise the same rendition. Their bytes and validators can differ. */
final class AlternateTrackChecks {
    private static final int WINDOW = 4 * 1024 * 1024;
    private static final int SMALL_WINDOW = 256 * 1024;
    private enum Behavior { OK, TRUNCATED, UNAVAILABLE, CHANGED, OFFSET_VALIDATORS, LARGE_TRUNCATED }

    private static final class Source implements LoopbackMedia.Response {
        final byte[] bytes;
        final String url, id;
        final Behavior behavior;
        final AtomicBoolean wrongHeaders = new AtomicBoolean();
        final AtomicInteger requests = new AtomicInteger(), first = new AtomicInteger(), tail = new AtomicInteger();
        final AtomicInteger full = new AtomicInteger(), otherValidator = new AtomicInteger();
        final AtomicInteger oversized = new AtomicInteger();
        final List<int[]> smallWindows = Collections.synchronizedList(new ArrayList<>());

        Source(LoopbackMedia server, String id, byte[] bytes, Behavior behavior) {
            this.id=id;
            this.bytes=bytes;
            this.behavior=behavior;
            String path="/"+id;
            this.url=server.url(path);
            server.serve(path,this);
        }

        JSONObject json() throws Exception {
            return NativeEngine.args("url",url,"headers",NativeEngine.args("Authorization","Bearer "+id,"Cookie","scope="+id));
        }

        @Override public void write(String range, String auth, String cookie, OutputStream out) throws IOException {
            requests.incrementAndGet();
            if (!("Bearer "+id).equals(auth) || !("scope="+id).equals(cookie)) {
                wrongHeaders.set(true);
                error(out,"403 Forbidden"); return;
            }
            if (behavior==Behavior.UNAVAILABLE) { error(out,"503 Unavailable"); return; }
            if (behavior==Behavior.OFFSET_VALIDATORS && range==null) {
                full.incrementAndGet();
                String head="HTTP/1.1 200 OK\r\nETag: \""+id+"\"\r\nContent-Length: "+bytes.length+"\r\nConnection: close\r\n\r\n";
                out.write(head.getBytes(StandardCharsets.US_ASCII));
                out.write(bytes);
                return;
            }
            if (range==null || !range.matches("bytes=[0-9]+-[0-9]+")) {
                error(out,"416 Range Not Satisfiable"); return;
            }
            String[] pair=range.substring(6).split("-");
            int start=Integer.parseInt(pair[0]), end=Integer.parseInt(pair[1]);
            if (end<start || end>=bytes.length) { error(out,"416 Range Not Satisfiable"); return; }
            int size=end-start+1;
            if (size>1) { if (start==0) first.incrementAndGet(); else tail.incrementAndGet(); }
            String etag=(behavior==Behavior.CHANGED && size>1)?id+"-replaced":id;
            if (behavior==Behavior.OFFSET_VALIDATORS && start>0) {
                otherValidator.incrementAndGet();
                etag=id+"-at-offset";
            }
            String head="HTTP/1.1 206 Partial Content\r\nContent-Range: bytes "+start+"-"+end+"/"+bytes.length+
                    "\r\nETag: \""+etag+"\"\r\nContent-Length: "+size+"\r\nConnection: close\r\n\r\n";
            out.write(head.getBytes(StandardCharsets.US_ASCII));
            int sent=(start>0 && behavior==Behavior.TRUNCATED)?size/2:size;
            if (behavior==Behavior.LARGE_TRUNCATED) {
                if (size>SMALL_WINDOW) { oversized.incrementAndGet(); sent=size/2; }
                else if (size>1) smallWindows.add(new int[]{start,end});
            }
            if (behavior==Behavior.OFFSET_VALIDATORS && size>1 && start==0) {
                // A range-cache artifact with different content must never enter the complete file.
                out.write(differentFirstWindow(bytes),start,sent);
            } else {
                out.write(bytes,start,sent);
            }
        }

        private static void error(OutputStream out,String status) throws IOException {
            out.write(("HTTP/1.1 "+status+"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
        }
    }

    static void run(EngineSmokeRunner runner,LoopbackMedia primary,Bundle options) throws Exception {
        File root=new File(runner.getTargetContext().getCacheDir(),"alternate-check-"+UUID.randomUUID());
        NativeEngine.initTrust(runner.getTargetContext().getApplicationContext());
        EngineSmokeRunner.call("init","dataDir",new File(root,"data").getPath(),"downloadDir",new File(root,"downloads").getPath());
        try (LoopbackMedia backup=new LoopbackMedia()) {
            byte[] video=Base64.decode(options.getString("video"),Base64.DEFAULT);
            byte[] audio=Base64.decode(options.getString("audio"),Base64.DEFAULT);
            Map<String,byte[]> expected=new HashMap<>();
            expected.putAll(fingerprints(root,"video",video));
            expected.putAll(fingerprints(root,"audio",audio));
            byte[] padded=Arrays.copyOf(video,video.length+WINDOW);
            ByteBuffer.wrap(padded,video.length,8).putInt(WINDOW).putInt(0x66726565);
            Source mainVideo=new Source(primary,"original-video",differentFirstWindow(padded),Behavior.TRUNCATED);
            Source nextVideo=new Source(backup,"backup-video",padded,Behavior.OK);
            Source mainAudio=new Source(primary,"original-audio",audio,Behavior.UNAVAILABLE);
            Source nextAudio=new Source(backup,"backup-audio",audio,Behavior.OK);
            String id=add(primary,mainVideo,nextVideo,mainAudio,nextAudio);
            checkSamples(id,expected);
            EngineSmokeRunner.check(mainVideo.first.get()>0 && mainVideo.tail.get()>0 && nextVideo.first.get()>0 && nextVideo.tail.get()>0,
                    "中途断开后未重新获取完整备用视频");
            EngineSmokeRunner.check(mainAudio.requests.get()>0 && nextAudio.first.get()>0,"音轨初始化失败后未使用备用音轨");
            for (Source s:new Source[]{mainVideo,nextVideo,mainAudio,nextAudio})
                EngineSmokeRunner.check(!s.wrongHeaders.get(),"请求凭证的来源错误");
            EngineSmokeRunner.call("task_remove","id",id,"deleteFiles",true);
            checkChanged(primary,backup,padded,mainAudio,nextAudio);
            checkOffsetValidators(primary,backup,padded,audio,expected);
            checkWindowRetry(primary,padded,audio,expected);
        } finally { EngineSmokeRunner.call("shutdown"); }
    }

    private static void checkWindowRetry(LoopbackMedia server,byte[] video,byte[] audio,Map<String,byte[]> expected) throws Exception {
        Source truncated=new Source(server,"small-windows-video",video,Behavior.LARGE_TRUNCATED);
        Source normal=new Source(server,"small-windows-audio",audio,Behavior.OK);
        JSONObject tracks=NativeEngine.args("video",truncated.json(),"audio",normal.json());
        JSONObject task=(JSONObject)EngineSmokeRunner.call("task_add","url",server.url("/long-video"),"kind","tracks",
                "filename","小范围重试.mp4","connections",1,"tracks",tracks);
        String id=task.getString("id");
        checkSamples(id,expected);
        EngineSmokeRunner.check(truncated.oversized.get()>0,"未实际测试长范围响应截断");
        int next=0;
        synchronized (truncated.smallWindows) {
            truncated.smallWindows.sort(Comparator.comparingInt(r->r[0]));
            for (int[] range:truncated.smallWindows) {
                EngineSmokeRunner.check(range[0]==next,"重试子范围存在重叠或缺口");
                next=range[1]+1;
            }
        }
        EngineSmokeRunner.check(next==video.length,"重试子范围未完整覆盖原轨");
        EngineSmokeRunner.call("task_remove","id",id,"deleteFiles",true);
    }

    private static void checkOffsetValidators(LoopbackMedia primary,LoopbackMedia backup,byte[] video,byte[] audio,
                                               Map<String,byte[]> expected) throws Exception {
        Source split=new Source(primary,"offset-video",video,Behavior.OFFSET_VALIDATORS);
        Source unused=new Source(backup,"offset-video-alternate",differentFirstWindow(video),Behavior.OK);
        Source selectedAudio=new Source(primary,"offset-audio",audio,Behavior.OK);
        Source audioBackup=new Source(backup,"offset-audio-alternate",audio,Behavior.OK);
        String id=add(primary,split,unused,selectedAudio,audioBackup);
        checkSamples(id,expected);
        EngineSmokeRunner.check(split.otherValidator.get()>0 && split.full.get()==1 && unused.requests.get()==0,
                "偏移验证器冲突时应使用当前来源的一次完整响应");
        EngineSmokeRunner.call("task_remove","id",id,"deleteFiles",true);
    }

    private static String add(LoopbackMedia server,Source video,Source videoBackup,Source audio,Source audioBackup) throws Exception {
        JSONObject tracks=NativeEngine.args("video",video.json().put("alternates",new JSONArray().put(videoBackup.json())),
                "audio",audio.json().put("alternates",new JSONArray().put(audioBackup.json())));
        JSONObject row=(JSONObject)EngineSmokeRunner.call("task_add","url",server.url("/selected-work"),"kind","tracks",
                "filename","备用线路.mp4","connections",1,"tracks",tracks);
        return row.getString("id");
    }

    private static void checkChanged(LoopbackMedia primary,LoopbackMedia backup,byte[] data,Source audio,Source audioBackup) throws Exception {
        Source changed=new Source(primary,"changed-video",data,Behavior.CHANGED);
        Source untouched=new Source(backup,"unused-video",data,Behavior.OK);
        String id=add(primary,changed,untouched,audio,audioBackup);
        long end=SystemClock.elapsedRealtime()+20_000;
        while (SystemClock.elapsedRealtime()<end) {
            JSONArray tasks=(JSONArray)EngineSmokeRunner.call("tasks_list");
            for (int i=0;i<tasks.length();i++) {
                JSONObject row=tasks.getJSONObject(i);
                if (!id.equals(row.getString("id"))) continue;
                String status=row.getString("status");
                EngineSmokeRunner.check(!status.equals("completed"),"远程文件改变后仍然发布了成品");
                if (status.equals("remote-changed")) {
                    EngineSmokeRunner.check(untouched.requests.get()==0,"资源变化被当成临时断流并切换了来源");
                    EngineSmokeRunner.call("task_remove","id",id,"deleteFiles",true);
                    return;
                }
            }
            EngineSmokeRunner.call("events","timeoutMs",250);
        }
        throw new AssertionError("等待来源验证器变化通知超时");
    }

    private static Map<String,byte[]> fingerprints(File root,String kind,byte[] bytes) throws Exception {
        File input=new File(root,kind+".mp4");
        Files.write(input.toPath(),bytes);
        return DashSmoke.fingerprints(input);
    }

    private static void checkSamples(String task,Map<String,byte[]> expected) throws Exception {
        Map<String,byte[]> actual=DashSmoke.fingerprints(EngineSmokeRunner.awaitFile(task));
        EngineSmokeRunner.check(actual.size()==2 && actual.keySet().equals(expected.keySet()),"成片缺少预期音视频轨道");
        for (String mime:expected.keySet())
            EngineSmokeRunner.check(Arrays.equals(actual.get(mime),expected.get(mime)),"成片编码样本不一致："+mime);
    }

    private static byte[] differentFirstWindow(byte[] track) {
        byte[] changed=track.clone();
        ByteBuffer boxes=ByteBuffer.wrap(changed);
        for (int pos=0;pos+8<=changed.length;) {
            int size=boxes.getInt(pos);
            if (size<8 || size>changed.length-pos) break;
            if (boxes.getInt(pos+4)==0x6d646174 && size>8) {
                changed[pos+size-1]^=1;
                return changed;
            }
            pos+=size;
        }
        throw new AssertionError("测试视频缺少 mdat");
    }
}
