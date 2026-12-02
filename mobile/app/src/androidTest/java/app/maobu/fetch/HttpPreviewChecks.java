package app.maobu.fetch;

import android.graphics.Bitmap;
import android.media.MediaMetadataRetriever;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Base64;
import org.json.JSONObject;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/** Exercises the native player's real data source while some ranges are still unavailable. */
final class HttpPreviewChecks {
    static void verify(LoopbackMedia http, Bundle options, Bundle result) throws Exception {
        String clip = options.getString("preview_mp4", "");
        byte[] fixture = clip.isEmpty() ? LoopbackMedia.RANGE_FILE : paddedVideo(clip);
        CountDownLatch heldRange = new CountDownLatch(1);
        CountDownLatch releaseRange = new CountDownLatch(1);
        AtomicInteger requests = new AtomicInteger();
        http.serve("/preview.mp4", (range, authorization, cookie, out) -> {
            requests.incrementAndGet();
            respond(fixture, range, out, heldRange, releaseRange);
        });
        JSONObject task = (JSONObject) EngineSmokeRunner.call("task_add", "url", http.url("/preview.mp4"),
                "filename", "preview.mp4", "connections", 2, "start_paused", true);
        String id = task.getString("id");
        try {
            EngineSmokeRunner.check(!available(id), "Paused HTTP download offered preview");
            EngineSmokeRunner.call("task_action", "id", id, "action", "resume");
            EngineSmokeRunner.check(heldRange.await(15, TimeUnit.SECONDS), "Transfer did not start its second Range");
            waitUntilAvailable(id);
            if (!clip.isEmpty()) {
                verifyDecodedFrame(id);
                result.putString("decoded", "Android decoded a real video frame before the last Range was released");
            }

            try (VerifiedMediaDataSource source = new VerifiedMediaDataSource(Runnable::run,
                    VerifiedMediaDataSource.Kind.HTTP, NativeEngine.args("id", id))) {
                EngineSmokeRunner.check(source.getSize() == fixture.length, "HTTP source size is incorrect");
                int originRequests = requests.get(), tail = fixture.length - 128;
                assertBytes(source, fixture, 19);
                assertUnavailableRange(source, tail);
                EngineSmokeRunner.check(requests.get() == originRequests, "Preview made a separate origin request");

                releaseRange.countDown();
                EngineSmokeRunner.awaitFile(id);
                assertBytes(source, fixture, tail);
                EngineSmokeRunner.check(!available(id), "Completed task still advertised in-progress preview");
                source.close();
                EngineSmokeRunner.check(source.readAt(0, new byte[32], 0, 32) == -1, "Closed HTTP source returned bytes");
            }
            result.putString("result", "HTTP MediaDataSource read committed bytes, blocked an unavailable Range, continued after publication and closed");
        } finally {
            releaseRange.countDown();
            EngineSmokeRunner.call("task_remove", "id", id, "deleteFiles", true);
        }
    }

    private static byte[] paddedVideo(String encoded) {
        EngineSmokeRunner.check(encoded.length() < 65536, "Synthetic MP4 argument is too large");
        byte[] clip = Base64.decode(encoded, Base64.NO_WRAP);
        byte[] fixture = new byte[LoopbackMedia.RANGE_FILE.length];
        EngineSmokeRunner.check(clip.length > 32 && clip.length < fixture.length / 2, "Invalid fast-start MP4 fixture");
        System.arraycopy(clip, 0, fixture, 0, clip.length);
        ByteBuffer.wrap(fixture, clip.length, 8).putInt(fixture.length - clip.length).putInt(0x66726565);
        return fixture;
    }

    private static void verifyDecodedFrame(String id) throws Exception {
        try (VerifiedMediaDataSource source = new VerifiedMediaDataSource(Runnable::run,
                VerifiedMediaDataSource.Kind.HTTP, NativeEngine.args("id", id))) {
            MediaMetadataRetriever decoder = new MediaMetadataRetriever();
            try {
                decoder.setDataSource(source);
                Bitmap frame = decoder.getFrameAtTime(0, MediaMetadataRetriever.OPTION_CLOSEST_SYNC);
                EngineSmokeRunner.check(frame != null, "Android could not decode the committed MP4 prefix");
                try { EngineSmokeRunner.check(frame.getWidth() == 64 && frame.getHeight() == 64, "Decoded frame dimensions differ from the source"); }
                finally { frame.recycle(); }
            } finally { decoder.release(); }
        }
    }

    private static boolean available(String id) throws Exception {
        return Boolean.TRUE.equals(EngineSmokeRunner.call("http_preview_available", "id", id));
    }

    private static void waitUntilAvailable(String id) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + 15_000;
        while (SystemClock.elapsedRealtime() < deadline) {
            if (available(id)) return;
            SystemClock.sleep(100);
        }
        throw new AssertionError("Committed HTTP prefix was never offered to the player");
    }

    private static void assertBytes(VerifiedMediaDataSource source, byte[] fixture, int position) throws IOException {
        byte[] actual = new byte[32];
        EngineSmokeRunner.check(source.readAt(position, actual, 0, actual.length) == actual.length, "HTTP source did not return the requested bytes");
        EngineSmokeRunner.check(Arrays.equals(actual, Arrays.copyOfRange(fixture, position, position + actual.length)),
                "HTTP source bytes differ from the served file");
    }

    private static void assertUnavailableRange(VerifiedMediaDataSource source, int position) throws IOException {
        byte[] untouched = new byte[32];
        Arrays.fill(untouched, (byte) 0x7e);
        long started = SystemClock.elapsedRealtime();
        try {
            source.readAt(position, untouched, 0, untouched.length);
            throw new AssertionError("Unavailable Range was exposed to the player");
        } catch (IOException waiting) {
            EngineSmokeRunner.check(SystemClock.elapsedRealtime() - started < 6000, "Preview read exceeded its deadline");
        }
        for (byte value : untouched) EngineSmokeRunner.check(value == (byte) 0x7e, "Unavailable bytes reached MediaPlayer's buffer");
    }

    private static void respond(byte[] fixture, String range, OutputStream out, CountDownLatch held, CountDownLatch release) throws IOException {
        int start = 0, end = fixture.length - 1;
        String status = "200 OK", contentRange = "";
        if (range != null) {
            String[] bounds = range.substring("bytes=".length()).split("-", -1);
            start = Integer.parseInt(bounds[0]);
            if (!bounds[1].isEmpty()) end = Math.min(end, Integer.parseInt(bounds[1]));
            status = "206 Partial Content";
            contentRange = "Content-Range: bytes " + start + "-" + end + "/" + fixture.length + "\r\n";
        }
        String headers = "HTTP/1.1 " + status + "\r\nContent-Type: video/mp4\r\nAccept-Ranges: bytes\r\n"
                + "ETag: \"preview-fixture\"\r\n" + contentRange + "Content-Length: " + (end - start + 1) + "\r\nConnection: close\r\n\r\n";
        out.write(headers.getBytes(StandardCharsets.US_ASCII));
        if (range == null) return;
        if (start > 0) {
            held.countDown();
            try { if (!release.await(30, TimeUnit.SECONDS)) return; }
            catch (InterruptedException stopped) { Thread.currentThread().interrupt(); return; }
        }
        out.write(fixture, start, end - start + 1);
    }
}
