package app.maobu.fetch;

import android.content.Context;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Base64;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;

import static app.maobu.fetch.EngineSmokeRunner.call;
import static app.maobu.fetch.EngineSmokeRunner.check;

/** Verifies owned torrent subtitle discovery and the Java read token with the real download engine. */
final class BtSubtitleChecks {
    private static final int PIECE = 16_384;
    private static final String VIDEO = "series/Episode 1.mp4";
    private static final String SUBTITLE = "series/Episode 1.zh.vtt";
    private static final String TRUNCATED = "series/Episode 1.en.srt";
    private static final String REPLACED = "series/Episode 1.swap.ass";
    private static final String UNSELECTED = "series/Episode 1.unselected.srt";
    private static final String[] MEMBERS = {VIDEO, SUBTITLE, TRUNCATED, REPLACED, UNSELECTED,
            "series/Episode 10.en.srt", "other/Episode 1.vtt"};
    private static final byte[] CONTENT = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n测试字幕\n".getBytes(StandardCharsets.UTF_8);

    static void verify(Context context, File downloads, LoopbackMedia http, Bundle result) throws Exception {
        verifyTorrent(context, downloads);
        verifyHttp(context, downloads, http);
        result.putString("result", "Verified adjacent selected BT subtitles reject unfinished, unselected, wrong-episode, cross-folder, truncated and linked files. HTTP sibling discovery still works.");
    }

    private static void verifyTorrent(Context context, File downloads) throws Exception {
        call("settings_save", "bt_dht_enabled", false, "bt_seed_enabled", false);
        String name = "bt-subtitle-" + UUID.randomUUID();
        String torrent = Base64.encodeToString(torrent(name), Base64.NO_WRAP);
        JSONArray selected = new JSONArray().put(1).put(2).put(3).put(4).put(6).put(7);
        JSONObject task = (JSONObject) call("bt_task_add", "source", name + ".torrent",
                "torrentBase64", torrent, "selectedFiles", selected, "start_paused", true);
        String id = task.getString("id");
        check(!task.has("completed_bt_files") && !task.getJSONObject("bt_meta").has("owned_files"),
                "Paused torrent exposed the completed-file projection");
        Path output = new File(task.getJSONObject("bt_meta").getString("output_folder")).toPath().toRealPath();
        check(output.getParent().equals(downloads.toPath()), "BT fixture escaped the private download root");
        try (AutoCloseable cleanup = () -> removeFixture(id, output)) {
            Path replaced = output.resolve(REPLACED);
            for (int index = 0; index < MEMBERS.length; index++) {
                Path file = output.resolve(MEMBERS[index]);
                Files.createDirectories(file.getParent());
                Files.write(file, sample(index));
            }
            JSONObject args = NativeEngine.args("id", id, "relative", VIDEO);
            try {
                LocalMediaIndex.taskSubtitles(context, args);
                throw new AssertionError("Paused torrent exposed unverified subtitle bytes");
            } catch (Exception expected) {
                check(expected.getMessage().contains("等待下载完成"), "Unexpected paused torrent refusal");
            }
            call("task_action", "id", id, "action", "resume");
            JSONObject completed = awaitCompletion(id);
            check(!completed.getJSONObject("bt_meta").has("owned_files"), "Raw owned file list leaked to Android UI");
            JSONArray paths = completed.getJSONArray("completed_bt_files");
            Set<String> exposed = new HashSet<>();
            for (int index = 0; index < paths.length(); index++) exposed.add(paths.getString(index));
            check(exposed.equals(new HashSet<>(Arrays.asList(VIDEO, SUBTITLE, TRUNCATED, REPLACED,
                    MEMBERS[5], MEMBERS[6]))), "Completed BT projection includes the wrong selected files");
            Files.write(output.resolve(TRUNCATED), new byte[]{1});
            Files.delete(replaced);
            Files.createSymbolicLink(replaced, output.resolve(UNSELECTED));
            assertOwnedRead(context, args, output.resolve(SUBTITLE));
        }
    }

    private static void removeFixture(String id, Path output) throws Exception {
        call("task_remove", "id", id, "deleteFiles", false);
        for (String member : MEMBERS) Files.deleteIfExists(output.resolve(member));
        for (String folder : new String[]{"series", "other"}) Files.deleteIfExists(output.resolve(folder));
        Files.deleteIfExists(output);
    }

    private static void assertOwnedRead(Context context, JSONObject args, Path subtitle) throws Exception {
        JSONArray items = LocalMediaIndex.taskSubtitles(context, args).getJSONArray("items");
        check(items.length() == 1, "Completed torrent exposed unexpected subtitle candidates: " + items.length());
        JSONObject item = items.getJSONObject(0);
        check(item.getString("name").equals(subtitle.getFileName().toString()) && !item.has("url"), "Expected a read token for the exact owned subtitle");
        String token = item.getString("token");
        try {
            check(LocalPage.readSubtitle(token).startsWith(new String(CONTENT, StandardCharsets.UTF_8)), "Verified subtitle did not reach Android");
            Files.write(subtitle, new byte[]{1});
            try {
                LocalPage.readSubtitle(token);
                throw new AssertionError("An already issued token read a truncated subtitle");
            } catch (IOException expected) { /* A changed attachment must be reopened. */ }
        } finally { LocalPage.releasePreview(token); }
    }

    private static void verifyHttp(Context context, File downloads, LoopbackMedia http) throws Exception {
        String name = "http-subtitle-" + UUID.randomUUID();
        String video = name + ".mp4";
        Path sidecar = downloads.toPath().resolve(name + ".vtt");
        http.serve("/" + video, new byte[]{1, 2, 3});
        JSONObject task = (JSONObject) call("task_add", "url", http.url("/" + video), "filename", video);
        String id = task.getString("id");
        try {
            EngineSmokeRunner.awaitFile(id);
            Files.write(sidecar, CONTENT);
            JSONArray items = LocalMediaIndex.taskSubtitles(context, NativeEngine.args("id", id)).getJSONArray("items");
            JSONObject match = items.getJSONObject(0);
            check(match.getString("name").equals(sidecar.getFileName().toString()) && match.has("url"), "HTTP subtitle discovery changed");
            try { check(LocalPage.readSubtitle(match.getString("token")).contains("测试字幕"), "HTTP subtitle could not be read"); }
            finally { LocalPage.releasePreview(match.getString("token")); }
        } finally {
            Files.deleteIfExists(sidecar);
            call("task_remove", "id", id, "deleteFiles", true);
        }
    }

    private static JSONObject awaitCompletion(String id) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + 15_000;
        while (SystemClock.elapsedRealtime() < deadline) {
            JSONArray tasks = (JSONArray) call("tasks_list");
            for (int index = 0; index < tasks.length(); index++) {
                JSONObject task = tasks.getJSONObject(index);
                if (!id.equals(task.optString("id"))) continue;
                if ("completed".equals(task.optString("status"))) return task;
                check(!"failed".equals(task.optString("status")), "BT subtitle fixture failed hash verification");
            }
            SystemClock.sleep(100);
        }
        throw new AssertionError("BT subtitle fixture did not finish hash verification");
    }

    private static byte[] sample(int index) {
        byte[] bytes = new byte[PIECE];
        Arrays.fill(bytes, (byte) ('A' + index));
        if (index != 0) System.arraycopy(CONTENT, 0, bytes, 0, CONTENT.length);
        return bytes;
    }

    private static byte[] torrent(String name) throws Exception {
        ByteArrayOutputStream data = new ByteArrayOutputStream();
        data.write(ascii("d4:infod5:filesl"));
        for (String path : MEMBERS) {
            data.write(ascii("d6:lengthi" + PIECE + "e4:pathl"));
            for (String part : path.split("/")) data.write(ascii(part.length() + ":" + part));
            data.write(ascii("ee"));
        }
        data.write(ascii("e4:name" + name.length() + ":" + name + "12:piece lengthi" + PIECE
                + "e6:pieces" + MEMBERS.length * 20 + ":"));
        MessageDigest sha1 = MessageDigest.getInstance("SHA-1");
        for (int index = 0; index < MEMBERS.length; index++) data.write(sha1.digest(sample(index)));
        data.write(ascii("7:privatei1eee"));
        return data.toByteArray();
    }

    private static byte[] ascii(String text) { return text.getBytes(StandardCharsets.US_ASCII); }
}
