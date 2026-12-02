package app.maobu.fetch;

import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.os.Build;
import org.json.JSONObject;
import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;

/** Losslessly remux clear TS/ADTS renditions, then read back every sample before publication. */
final class HlsTrackMuxer {
    private static final int MAX_SAMPLE = 32 * 1024 * 1024;
    private static native boolean running();

    static String combine(String input) {
        try {
            JSONObject args = new JSONObject(input);
            File output = new File(args.getString("output"));
            if (!output.createNewFile()) throw new IOException("HLS 合并文件已存在");
            try (Track video = new Track(args.getString("video"), "video/");
                 Track audio = new Track(args.getString("audio"), "audio/")) {
                if (args.optBoolean("commonClock")) {
                    long start=Math.min(video.firstTime,audio.firstTime);
                    video.origin=start;audio.origin=start;
                }
                write(output, video, audio);
                verify(output, video, args.getDouble("videoSeconds"));
                verify(output, audio, args.getDouble("audioSeconds"));
            }
            return "";
        } catch (IOException error) {
            return error instanceof TrackError ? error.getMessage() : "无法读写 HLS 音视频文件，请检查存储空间";
        } catch (Exception error) {
            return "Android 无法解封装该 HLS 音视频格式，已保留分片";
        }
    }

    private static void write(File path, Track video, Track audio) throws Exception {
        MediaMuxer muxer = new MediaMuxer(path.getPath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
        try {
            if (video.format.containsKey(MediaFormat.KEY_ROTATION)) {
                int angle = video.format.getInteger(MediaFormat.KEY_ROTATION);
                if (angle == 90 || angle == 180 || angle == 270) muxer.setOrientationHint(angle);
            }
            video.outputId = muxer.addTrack(video.format);
            audio.outputId = muxer.addTrack(audio.format);
            muxer.start();
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            ByteBuffer buffer = ByteBuffer.allocateDirect(Math.max(video.initialSize(), audio.initialSize()));
            while (video.hasSample() || audio.hasSample()) {
                Track track = !audio.hasSample() || video.hasSample() && video.time() <= audio.time() ? video : audio;
                buffer = track.read(buffer);
                info.set(0, buffer.remaining(), track.time(), track.flags());
                muxer.writeSampleData(track.outputId, buffer, info);
                track.advance();
            }
            muxer.stop();
        } finally {
            muxer.release();
        }
    }

    private static void verify(File output, Track original, double expectedSeconds) throws Exception {
        try (Track actual = new Track(output.getPath(), original.type)) {
            if (!original.mime().equals(actual.mime())) throw new TrackError("HLS 合并后的轨道编码不一致");
            ByteBuffer buffer = ByteBuffer.allocateDirect(actual.initialSize());
            while (actual.hasSample()) {
                buffer = actual.read(buffer);
                actual.advance();
            }
            long originalSpan = original.lastTime - (original.firstTime - original.origin);
            if (original.count != actual.count || Math.abs(originalSpan - actual.lastTime) > 100_000)
                throw new TrackError("HLS 合并后的音视频样本不完整");
            if (expectedSeconds > 0 && actual.lastTime / 1_000_000d + Math.max(1.0, expectedSeconds * .005) < expectedSeconds)
                throw new TrackError("HLS 轨道在清单结束前被截断，已保留分片");
        }
    }

    private static final class Track implements AutoCloseable {
        final MediaExtractor extractor = new MediaExtractor();
        final String type;
        final MediaFormat format;
        final long firstTime;
        long origin;
        int outputId;
        long count, lastTime;

        Track(String path, String prefix) throws Exception {
            type = prefix;
            try {
                extractor.setDataSource(path);
                if (extractor.getDrmInitData() != null) throw new TrackError("DRM 保护的 HLS 轨道无法下载");
                int id = 0;
                while (id < extractor.getTrackCount()) {
                    String mime = extractor.getTrackFormat(id).getString(MediaFormat.KEY_MIME);
                    if (mime != null && mime.startsWith(prefix)) break;
                    id++;
                }
                if (id == extractor.getTrackCount()) throw new TrackError("HLS 清单声明的音轨或视频轨缺失，已保留分片");
                format = extractor.getTrackFormat(id);
                extractor.selectTrack(id);
                firstTime = extractor.getSampleTime();
                if (firstTime < 0) throw new TrackError("HLS 轨道中没有可保存的媒体样本");
                origin = firstTime;
            } catch (Exception error) {
                extractor.release();
                throw error;
            }
        }

        int initialSize() {
            int hint = format.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE) ? format.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE) : 0;
            return Math.max(512 * 1024, Math.min(MAX_SAMPLE, hint));
        }
        boolean hasSample() { return extractor.getSampleTrackIndex() >= 0; }
        long time() { return Math.max(0, extractor.getSampleTime() - origin); }
        String mime() { return format.getString(MediaFormat.KEY_MIME); }
        int flags() {
            return (extractor.getSampleFlags() & MediaExtractor.SAMPLE_FLAG_SYNC) != 0 ? MediaCodec.BUFFER_FLAG_KEY_FRAME : 0;
        }
        ByteBuffer read(ByteBuffer buffer) throws Exception {
            if (!running()) throw new TrackError("任务已暂停");
            if ((extractor.getSampleFlags() & MediaExtractor.SAMPLE_FLAG_ENCRYPTED) != 0)
                throw new TrackError("DRM 保护的 HLS 样本无法下载");
            if (Build.VERSION.SDK_INT >= 28) {
                long size = extractor.getSampleSize();
                if (size <= 0 || size > MAX_SAMPLE) throw new TrackError("HLS 媒体样本长度无效或超过设备限制");
                if (size > buffer.capacity()) buffer = ByteBuffer.allocateDirect((int) size);
            }
            int size;
            for (;;) {
                buffer.clear();
                try { size = extractor.readSampleData(buffer, 0); }
                catch (IllegalArgumentException error) {
                    if (Build.VERSION.SDK_INT >= 28 || buffer.capacity() >= MAX_SAMPLE) throw error;
                    buffer = ByteBuffer.allocateDirect(Math.min(MAX_SAMPLE, buffer.capacity() * 2));
                    continue;
                }
                break;
            }
            if (size <= 0 || size > buffer.capacity()) throw new TrackError("HLS 媒体样本截断，已停止保存");
            buffer.position(0);
            buffer.limit(size);
            return buffer;
        }
        void advance() {
            lastTime = Math.max(lastTime, time());
            count++;
            extractor.advance();
        }
        @Override public void close() { extractor.release(); }
    }

    private static final class TrackError extends IOException {
        TrackError(String message) { super(message); }
    }
}
