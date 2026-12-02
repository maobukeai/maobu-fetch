package app.maobu.fetch;

import android.content.SharedPreferences;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.os.Bundle;
import android.util.Base64;
import java.io.File;
import java.nio.ByteBuffer;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

final class DirectTracksSmoke {
    static void verify(EngineSmokeRunner runner, LoopbackMedia http, Bundle options, SharedPreferences state) throws Exception {
        if ("tracks_alternates".equals(options.getString("mode"))) {
            AlternateTrackChecks.run(runner,http,options);
            return;
        }
        boolean resume = "tracks_resume".equals(options.getString("mode"));
        boolean publicSample = "tracks_public".equals(options.getString("mode"));
        boolean boundedEdit = "tracks_edit".equals(options.getString("mode"));
        boolean single = "tracks_full".equals(options.getString("mode")) || publicSample || boundedEdit;
        String name = resume ? state.getString("pairRun","") : "pair-check-"+UUID.randomUUID();
        EngineSmokeRunner.check(name.startsWith("pair-check-")&&!name.contains("/"),"缺少分轨恢复测试状态");
        File root = new File(runner.getTargetContext().getCacheDir(),name);
        File data = new File(root,"data");
        String resumeId = resume ? state.getString("pairId", "") : "";
        if (resume) verifySealedTracks(data, resumeId);
        NativeEngine.initTrust(runner.getTargetContext().getApplicationContext());
        EngineSmokeRunner.call("init","dataDir",data.getPath(),"downloadDir",new File(root,"downloads").getPath());
        Map<String,byte[]> expected = new HashMap<>();
        File witness = new File(runner.getTargetContext().getCacheDir(),"maobu-track-witness");
        JSONObject pair = new JSONObject();
        for (String kind : new String[]{"video","audio"}) {
            byte[] input = publicSample ? Files.readAllBytes(new File(witness,kind+".mp4").toPath())
                    : Base64.decode(options.getString(kind),Base64.DEFAULT);
            if (boundedEdit && kind.equals("video")) boundTestEdit(input);
            File file = new File(root, kind+".mp4");
            Files.write(file.toPath(),input);
            expected.putAll(DashSmoke.fingerprints(file));
            if (!single && "video".equals(kind)) {
                int free = 4*1024*1024;
                input = Arrays.copyOf(input,input.length+free);
                ByteBuffer.wrap(input,input.length-free,8).putInt(free).putInt(0x66726565);
            }
            String path = "/pair-"+kind+"?signature=secret-"+kind;
            http.serve(path,input);
            pair.put(kind,NativeEngine.args("url",http.url(path),"headers",NativeEngine.args("User-Agent","pair-check")));
        }
        String id;
        if (!resume) {
            http.fullTracks=single;
            http.holdAudio=!single;
            JSONObject task=(JSONObject) EngineSmokeRunner.call("task_add","url",http.url("/public-work"),
                    "filename","公开作品.mp4","kind","tracks","connections",2,"tracks",pair);
            id=task.getString("id");
            EngineSmokeRunner.check(!task.toString().contains("secret-") && !task.toString().contains("tracks-v1:"), "配对轨道暴露到界面");
            if (!single) {
                EngineSmokeRunner.check(http.audioReached.await(20,TimeUnit.SECONDS),"两段视频未保存完成");
                EngineSmokeRunner.call("task_action","id",id,"action","pause");
                http.releaseAudio.countDown();
                EngineSmokeRunner.check(http.videoReads.get()==2,"未使用两个不重叠且可恢复的视频范围");
                EngineSmokeRunner.check(state.edit().putString("pairRun",name).putString("pairId",id).putInt("pairPort",http.port()).commit(),"恢复标记写入失败");
                EngineSmokeRunner.call("shutdown"); return;
            }
        } else {
            id=resumeId;
            EngineSmokeRunner.call("task_action","id",id,"action","resume");
        }
        File output = EngineSmokeRunner.awaitFile(id);
        Map<String,byte[]> actual = DashSmoke.fingerprints(output);
        EngineSmokeRunner.check(actual.size()==2 && actual.keySet().equals(expected.keySet()),"合并文件没有完整音视频");
        for (String type:expected.keySet()) EngineSmokeRunner.check(Arrays.equals(actual.get(type),expected.get(type)), "编码样本发生变化 "+type);
        if (publicSample) Files.copy(output.toPath(),new File(witness,"combined.mp4").toPath(),java.nio.file.StandardCopyOption.REPLACE_EXISTING);
        if (!publicSample && Boolean.parseBoolean(options.getString("keep", "false"))) {
            File retained = new File(root, "combined.mp4");
            Files.copy(output.toPath(), retained.toPath());
            Bundle report = new Bundle();
            report.putString("combinedFixture", retained.getPath());
            runner.sendStatus(0, report);
        }
        if (resume) EngineSmokeRunner.check(http.videoReads.get()==0,"恢复时重复下载了已校验的视频分片");
        EngineSmokeRunner.call("task_remove","id",id,"deleteFiles",true);
        EngineSmokeRunner.call("shutdown");
    }

    private static void verifySealedTracks(File data, String id) throws Exception {
        EngineSmokeRunner.check(new File(data, "lumaget.db").isFile() && !id.isEmpty(), "缺少分轨恢复测试数据库或任务标识");
        try (SQLiteDatabase db = EngineSmokeRunner.openDatabaseBeforeEngine(data);
             Cursor row = db.rawQuery("SELECT media_json FROM tasks WHERE id=?", new String[]{id})) {
            EngineSmokeRunner.check(row.moveToFirst() && !row.isNull(0), "缺少已保存的分轨任务信息");
            String stored = row.getString(0);
            String sealed = new JSONObject(stored).optString("url");
            EngineSmokeRunner.check(sealed.startsWith("tracks-v1:") && sealed.length() > "tracks-v1:".length()
                    && !stored.contains("secret-"), "配对轨道未加密持久化");
        }
    }

    // Turn FFmpeg's one-second test movie's open edit into the bounded edit served by
    // public AVC renditions. Both have a normal playback rate and the same media start.
    private static void boundTestEdit(byte[] movie) {
        ByteBuffer boxes = ByteBuffer.wrap(movie);
        int movieScale=0;
        for (int i=4;i+24<=movie.length;i++) {
            if (boxes.getInt(i)==0x6d766864) {
                int version=movie[i+4]&255;
                EngineSmokeRunner.check(version<=1 && i+(version==0?20:28)<=movie.length,"测试电影头无效");
                movieScale=boxes.getInt(i+(version==0?16:24));
            }
            if (boxes.getInt(i)!=0x656c7374) continue;
            EngineSmokeRunner.check(boxes.getInt(i-4)==28 && boxes.getInt(i+4)==0 &&
                    boxes.getInt(i+8)==1 && boxes.getInt(i+12)==0 && boxes.getInt(i+20)==65536,
                    "测试输入必须包含单个 1× 编辑列表");
            EngineSmokeRunner.check(movieScale>0,"缺少电影时间基，无法构造一秒编辑");
            boxes.putInt(i+12,movieScale);
            return;
        }
        throw new AssertionError("测试输入缺少 elst");
    }
}
