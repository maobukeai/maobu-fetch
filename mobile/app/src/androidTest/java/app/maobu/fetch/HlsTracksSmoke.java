package app.maobu.fetch;

import android.os.Bundle;
import android.util.Base64;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

final class HlsTracksSmoke {
    static void verify(LoopbackMedia server, Bundle options, File root) throws Exception {
        Map<String,byte[]> expected = new HashMap<>();
        for (String kind : new String[]{"video", "audio"}) {
            byte[] input = Base64.decode(options.getString(kind, ""), Base64.DEFAULT);
            File sample = new File(root, kind + ".bin");
            Files.write(sample.toPath(), input);
            expected.putAll(DashSmoke.fingerprints(sample));
            server.serve("/" + sample.getName(), input);
        }
        for (boolean live : new boolean[]{false,true}) {
            String end = live ? "" : "#EXT-X-ENDLIST\n";
            for (String kind : new String[]{"video", "audio"}) {
                serve(server, "/"+kind+".m3u8", "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n"+kind+".bin\n"+end);
            }
            serve(server, "/master.m3u8", "#EXTM3U\n"+
                    "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"g\",NAME=\"other\",URI=\"unavailable.m3u8\"\n"+
                    "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"g\",NAME=\"main\",DEFAULT=YES,AUTOSELECT=YES,URI=\"audio.m3u8\"\n"+
                    "#EXT-X-STREAM-INF:BANDWIDTH=9000,RESOLUTION=32x32,AUDIO=\"g\"\nvideo.m3u8\n");
            JSONObject task = (JSONObject) EngineSmokeRunner.call("task_add", "url",server.url("/master.m3u8"),
                    "kind","hls", "connections",1, "filename",live ? "live.ts":"vod.ts");
            String id = task.getString("id");
            if (live) finishWhenReady(id, options);
            File output = EngineSmokeRunner.awaitFile(id);
            EngineSmokeRunner.check(output.getName().endsWith(".mp4"),"HLS 输出后缀与容器不一致");
            Map<String,byte[]> actual = DashSmoke.fingerprints(output);
            EngineSmokeRunner.check(actual.keySet().equals(expected.keySet()) && actual.size()==2, "HLS 音视频轨道丢失");
            for (String type : expected.keySet()) {
                EngineSmokeRunner.check(Arrays.equals(actual.get(type),expected.get(type)),"HLS 合并后的样本发生变化 "+type);
            }
            if (options.getBoolean("keep",false)) Files.copy(output.toPath(), new File(root,live?"live.mp4":"vod.mp4").toPath());
            EngineSmokeRunner.call("task_remove","id",id,"deleteFiles",true);
        }
    }

    private static void finishWhenReady(String id, Bundle options) throws Exception {
        final long bytes = Base64.decode(options.getString("video"),Base64.DEFAULT).length
                + Base64.decode(options.getString("audio"),Base64.DEFAULT).length;
        long deadline = android.os.SystemClock.elapsedRealtime()+20_000;
        while (android.os.SystemClock.elapsedRealtime() < deadline) {
            JSONArray tasks = (JSONArray)EngineSmokeRunner.call("tasks_list");
            for (int i=0;i<tasks.length();i++) {
                JSONObject item=tasks.getJSONObject(i);
                if (id.equals(item.getString("id")) && item.optLong("downloaded_bytes") == bytes) {
                    EngineSmokeRunner.call("task_action","id",id,"action","finish");
                    return;
                }
                if ("failed".equals(item.getString("status"))) throw new AssertionError(item.optString("error"));
            }
            EngineSmokeRunner.call("events","timeoutMs",300);
        }
        throw new AssertionError("HLS 分轨直播初始窗口未保存完整");
    }
    private static void serve(LoopbackMedia server, String path, String text) {
        server.serve(path,text.getBytes(StandardCharsets.UTF_8));
    }
}
