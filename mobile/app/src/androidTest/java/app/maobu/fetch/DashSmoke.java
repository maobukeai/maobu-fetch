package app.maobu.fetch;

import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.os.Bundle;
import android.util.Base64;
import java.io.File;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import org.json.JSONObject;

/** Checks elementary stream data with the platform demuxer, independent of the Rust MP4 muxer. */
final class DashSmoke {
    static void verify(LoopbackMedia server, Bundle parameters, File root) throws Exception {
        Map<String,byte[]> expected = new HashMap<>();
        StringBuilder mpd = new StringBuilder("<MPD type='static'><Period>");
        for (String kind : new String[]{"video", "audio"}) {
            byte[] input = Base64.decode(parameters.getString(kind, ""), Base64.DEFAULT);
            EngineSmokeRunner.check(input.length > 0, "使用 mobile/scripts/test-engine.ps1 生成 DASH 测试轨道");
            String name = kind + ".m4s";
            File original = new File(root, name);
            Files.write(original.toPath(), input);
            Map<String,byte[]> tracks = fingerprints(original);
            EngineSmokeRunner.check(tracks.size() == 1, "测试轨道数量错误");
            expected.putAll(tracks);
            server.serve("/" + name, input);
            mpd.append("<AdaptationSet mimeType='").append(kind).append("/mp4'><Representation id='")
                .append(kind).append("' bandwidth='64'><BaseURL>").append(name)
                .append("</BaseURL><SegmentBase/></Representation></AdaptationSet>");
        }
        // A relay may serve a manifest with neither an .mpd suffix nor a DASH MIME.
        server.serve("/media", mpd.append("</Period></MPD>").toString().getBytes(StandardCharsets.UTF_8));
        JSONObject task = (JSONObject) EngineSmokeRunner.call("task_add",
                "url", server.url("/media"), "kind", "dash", "filename", "音视频.mp4");
        File merged = EngineSmokeRunner.awaitFile(task.getString("id"));
        org.json.JSONArray tasks = (org.json.JSONArray) EngineSmokeRunner.call("tasks_list");
        for (int i=0;i<tasks.length();i++) {
            JSONObject item = tasks.getJSONObject(i);
            if (item.getString("id").equals(task.getString("id"))) {
                EngineSmokeRunner.check("native-dash".equals(item.getJSONObject("media").getString("extractor")),
                        "DASH 进度更新丢失了持久化的清单类型");
            }
        }
        Map<String,byte[]> actual = fingerprints(merged);
        EngineSmokeRunner.check(expected.size() == 2 && actual.keySet().equals(expected.keySet()), "DASH 音视频轨道丢失");
        for (String mime : expected.keySet()) {
            EngineSmokeRunner.check(Arrays.equals(actual.get(mime),expected.get(mime)), "DASH 合并改变了 " + mime + " 样本");
        }
        EngineSmokeRunner.call("task_remove", "id", task.getString("id"), "deleteFiles", true);
    }

    static Map<String,byte[]> fingerprints(File file) throws Exception {
        Map<String,byte[]> result = new HashMap<>();
        MediaExtractor reader = new MediaExtractor();
        try {
            reader.setDataSource(file.getAbsolutePath());
            for (int i = 0; i < reader.getTrackCount(); i++) {
                reader.selectTrack(i);
                reader.seekTo(0, MediaExtractor.SEEK_TO_CLOSEST_SYNC);
                MessageDigest hash = MessageDigest.getInstance("SHA-256");
                ByteBuffer sample = ByteBuffer.allocate(512 * 1024);
                int count = 0, size;
                while ((size = reader.readSampleData(sample, 0)) >= 0) {
                    hash.update(ByteBuffer.allocate(4).putInt(size).array());
                    hash.update(sample.array(), 0, size);
                    count++;
                    if (!reader.advance()) break;
                }
                EngineSmokeRunner.check(count > 0, "MP4 轨道中没有编码样本");
                result.put(reader.getTrackFormat(i).getString(MediaFormat.KEY_MIME), hash.digest());
                reader.unselectTrack(i);
            }
        } finally {
            reader.release();
        }
        return result;
    }
}
