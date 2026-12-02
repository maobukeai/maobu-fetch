package app.maobu.fetch;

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
import java.security.MessageDigest;
import java.util.Arrays;

/** Exercises the real player data source without depending on a device codec. */
final class BtPreviewChecks {
    private static final int PIECE = 16384;
    private static final String[] FILES = {"a.mp4", "b.mp4", "c.mp4"};

    static void verify(File root, Bundle result) throws Exception {
        EngineSmokeRunner.call("settings_save", "bt_dht_enabled", false, "bt_seed_enabled", false);
        String encoded = Base64.encodeToString(torrent("verified-preview"), Base64.NO_WRAP);
        JSONObject task = (JSONObject) EngineSmokeRunner.call("bt_task_add", "source", "verified-preview.torrent",
                "torrentBase64", encoded, "selectedFiles", new JSONArray().put(1).put(2), "start_paused", true);
        String id = task.getString("id");
        File output = new File(task.getJSONObject("bt_meta").getString("output_folder")).getCanonicalFile();
        File downloads = new File(root, "downloads").getCanonicalFile();
        EngineSmokeRunner.check(output.isDirectory() && output.toPath().startsWith(downloads.toPath()),
                "Synthetic BT output directory was not created within the isolated downloads directory");
        try {
            for (int index = 0; index < FILES.length; index++) {
                byte[] data = new byte[2 * PIECE];
                Arrays.fill(data, (byte) ('A' + index));
                // The selected second file has a real verified prefix and a deliberately invalid second piece.
                if (index == 1) Arrays.fill(data, PIECE, data.length, (byte) 'X');
                Files.write(new File(output, FILES[index]).toPath(), data);
            }
            rejectOpen(id, 1);
            EngineSmokeRunner.call("task_action", "id", id, "action", "resume");
            waitForVerifiedPrefix(id);
            byte[] buffer = new byte[64];
            VerifiedMediaDataSource first = open(id, 1);
            try {
                assertBytes(first, buffer, 'A');
            } finally { first.close(); }
            EngineSmokeRunner.check(first.readAt(0, buffer, 0, buffer.length) == -1, "Closed MediaDataSource still returned bytes");

            try (VerifiedMediaDataSource second = open(id, 2)) {
                assertBytes(second, buffer, 'B');
                Arrays.fill(buffer, (byte) 0x7e);
                long started = SystemClock.elapsedRealtime();
                boolean rejected = false;
                try { second.readAt(PIECE, buffer, 0, buffer.length); }
                catch (IOException expected) { rejected = true; }
                EngineSmokeRunner.check(rejected && SystemClock.elapsedRealtime() - started < 4500,
                        "Unverified piece read was not refused within its deadline");
                for (byte value : buffer) EngineSmokeRunner.check(value == (byte) 0x7e, "Unverified bytes reached MediaPlayer's buffer");
                EngineSmokeRunner.check(second.readAt(second.getSize(), buffer, 0, buffer.length) == -1, "EOF is inconsistent with source size");
            }
            rejectOpen(id, 0);
            rejectOpen(id, 3);
            rejectOpen(id, 4);
            JSONObject session = (JSONObject) EngineSmokeRunner.call("bt_preview_open", "id", id, "index", 1);
            String token = session.getString("token");
            EngineSmokeRunner.call("bt_preview_close", "token", token);
            boolean released = false;
            try { EngineSmokeRunner.call("bt_preview_read", "token", token, "offset", 0, "length", 16); }
            catch (Exception expected) { released = true; }
            EngineSmokeRunner.check(released, "Closed JNI preview token still returned bytes");
        } finally {
            EngineSmokeRunner.call("task_remove", "id", id, "deleteFiles", false);
        }
        verifyCompletedMembers(root, "completed-bt-two", new JSONArray().put(1).put(2));
        verifyCompletedMembers(root, "completed-bt-single", new JSONArray().put(2));
        result.putString("result", "BT preview refused unverified pieces; completed exact chosen members delivered distinct bytes, with unselected and ambiguous files rejected");
    }

    private static VerifiedMediaDataSource open(String id, int index) throws Exception {
        return new VerifiedMediaDataSource(Runnable::run, VerifiedMediaDataSource.Kind.BT,
                NativeEngine.args("id", id, "fileIndex", index));
    }

    private static void rejectOpen(String id, int index) throws Exception {
        try (VerifiedMediaDataSource ignored = open(id, index)) {
            throw new AssertionError("Unavailable BT file was opened: " + index);
        } catch (AssertionError error) { throw error; }
        catch (Exception expected) { /* Engine rejects the request before opening any source. */ }
    }

    private static void assertBytes(VerifiedMediaDataSource input, byte[] buffer, char expected) throws IOException {
        EngineSmokeRunner.check(input.getSize() == 2 * PIECE, "BT preview size differs from torrent metadata");
        EngineSmokeRunner.check(input.readAt(0, buffer, 0, buffer.length) == buffer.length, "Verified prefix was not delivered");
        for (byte value : buffer) EngineSmokeRunner.check(value == (byte) expected, "Selected BT file index returned another file's bytes");
    }

    private static void waitForVerifiedPrefix(String id) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + 15000;
        while (SystemClock.elapsedRealtime() < deadline) {
            try {
                JSONArray files = (JSONArray) EngineSmokeRunner.call("bt_task_files", "id", id);
                if (files.length() == 3 && files.getJSONObject(0).getLong("downloaded_bytes") == 2 * PIECE
                        && files.getJSONObject(1).getLong("downloaded_bytes") == PIECE) return;
            } catch (Exception preparing) { /* Metadata and its on-disk hash check complete asynchronously. */ }
            SystemClock.sleep(100);
        }
        throw new AssertionError("BT fixture did not report the expected verified prefix");
    }

    private static void verifyCompletedMembers(File root, String name, JSONArray selected) throws Exception {
        String encoded = Base64.encodeToString(torrent(name), Base64.NO_WRAP);
        JSONObject task = (JSONObject) EngineSmokeRunner.call("bt_task_add", "source", name + ".torrent",
                "torrentBase64", encoded, "selectedFiles", selected, "start_paused", true);
        String id = task.getString("id");
        File output = new File(task.getJSONObject("bt_meta").getString("output_folder")).getCanonicalFile();
        EngineSmokeRunner.check(output.isDirectory() && output.toPath().startsWith(new File(root, "downloads").getCanonicalFile().toPath()),
                "Completed BT fixture must stay in the isolated download root");
        try {
            for (int index = 0; index < FILES.length; index++) {
                byte[] data = new byte[2 * PIECE];
                Arrays.fill(data, (byte) ('A' + index));
                Files.write(new File(output, FILES[index]).toPath(), data);
            }
            EngineSmokeRunner.call("task_action", "id", id, "action", "resume");
            waitForCompletion(id);
            assertDeliveredFile(id, output, 1, FILES[1]);
            rejectCompletedFile(id, FILES[2], "已选文件");
            if (selected.length() > 1) {
                assertDeliveredFile(id, output, 0, FILES[0]);
                rejectCompletedFile(id, null, "包含多个");
            } else {
                rejectCompletedFile(id, FILES[0], "已选文件");
                assertDeliveredFile(id, output, 1, null);
            }
        } finally {
            EngineSmokeRunner.call("task_remove", "id", id, "deleteFiles", true);
        }
    }

    private static void waitForCompletion(String id) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + 15_000;
        while (SystemClock.elapsedRealtime() < deadline) {
            JSONArray tasks = (JSONArray) EngineSmokeRunner.call("tasks_list");
            for (int index = 0; index < tasks.length(); index++) {
                JSONObject task = tasks.getJSONObject(index);
                if (!id.equals(task.optString("id"))) continue;
                if ("completed".equals(task.optString("status"))) return;
                if ("failed".equals(task.optString("status"))) throw new AssertionError("BT fixture failed to verify its selected files");
            }
            SystemClock.sleep(100);
        }
        throw new AssertionError("Pre-filled BT fixture did not complete after hash verification");
    }

    private static void assertDeliveredFile(String id, File output, int index, String relative) throws Exception {
        String resolved = (String) EngineSmokeRunner.call("task_file_path", "id", id, "relative", relative);
        File actual = new File(resolved).getCanonicalFile();
        byte[] expected = new byte[2 * PIECE];
        Arrays.fill(expected, (byte) ('A' + index));
        EngineSmokeRunner.check(actual.equals(new File(output, FILES[index]).getCanonicalFile())
                        && Arrays.equals(Files.readAllBytes(actual.toPath()), expected),
                "Completed BT delivery must return the exact selected member's bytes");
    }

    private static void rejectCompletedFile(String id, String relative, String reason) throws Exception {
        try {
            EngineSmokeRunner.call("task_file_path", "id", id, "relative", relative);
            throw new AssertionError("Unselected or ambiguous BT file was delivered");
        } catch (Exception expected) {
            EngineSmokeRunner.check(expected.getMessage() != null && expected.getMessage().contains(reason), "Unexpected BT file delivery rejection");
        }
    }

    private static byte[] torrent(String name) throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        bytes.write(ascii("d4:infod5:filesl"));
        for (String file : FILES) bytes.write(ascii("d6:lengthi" + (PIECE * 2) + "e4:pathl" + file.length() + ":" + file + "ee"));
        bytes.write(ascii("e4:name" + name.length() + ":" + name + "12:piece lengthi" + PIECE + "e6:pieces120:"));
        MessageDigest sha1 = MessageDigest.getInstance("SHA-1");
        for (int index = 0; index < FILES.length; index++) {
            byte[] data = new byte[PIECE];
            Arrays.fill(data, (byte) ('A' + index));
            byte[] hash = sha1.digest(data);
            bytes.write(hash);
            bytes.write(hash);
        }
        bytes.write(ascii("7:privatei1eee"));
        return bytes.toByteArray();
    }

    private static byte[] ascii(String text) { return text.getBytes(StandardCharsets.US_ASCII); }
}
