package app.maobu.fetch;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.SurfaceTexture;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.PlaybackParams;
import android.media.audiofx.LoudnessEnhancer;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import android.view.Surface;
import android.view.TextureView;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebView;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.IOException;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicLong;

/** Hardware-accelerated native video layer (MediaPlayer + TextureView + LoudnessEnhancer + FLV remux). */
final class NativeMediaPlayer implements TextureView.SurfaceTextureListener {
    private static final long TICK_MS = 250L;
    private static final long RESUME_FRAME_TIMEOUT_MS = 4_000L;
    private static final long RESUME_FRAME_SPAN_MS = 150L;
    private final MainActivity activity;
    private final LocalPage.SafeShell shell;
    private final WebView web;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final NativePlayerPip pip = new NativePlayerPip();
    private final NativePlayerSeek seek;
    private final PausedVideoFrame pausedFrame;
    private PausedVideoFrame.Source frameSource;
    private MediaPlayer player;
    private LoudnessEnhancer enhancer;
    private ParcelFileDescriptor pfd;
    private VerifiedMediaDataSource downloadSource;
    private final Object openDownloadLock = new Object();
    private final AtomicLong loadTicket = new AtomicLong();
    private Surface surface;
    private int generation, pendingReply = -1, videoWidth, videoHeight, durationMs, lastCurrentMs, volumePct = 100;
    private boolean active, pendingPrepare, prepared, playing, buffering, ended, muted, remuxed, frameReady;
    private boolean pipAllowedByUi = true;
    private boolean systemVolumeActive;
    private boolean waitingForFrame;
    private int queuedPlayReply = -1, pendingPlayReply = -1;
    private long firstResumeFrameMs, nextResumeSampleMs;
    private NativePlaybackFrames seekBaseline, resumeOldFrame;
    private final Runnable resumeFrameDeadline = this::onResumeFrameTimeout;
    private long frameTime = NativePlayerSeek.NO_FRAME;
    private float rate = 1.0f;
    private long nextRateCheckMs;
    private String fit = "contain", lastError;
    private final Runnable ticker = new Runnable() {
        @Override public void run() {
            if (!active || player == null || !prepared) return;
            verifyHighRate();
            emitState();
            if (playing) main.postDelayed(this, TICK_MS);
        }
    };

    NativeMediaPlayer(MainActivity activity, LocalPage.SafeShell shell, WebView web) {
        this.activity = activity;
        this.shell = shell;
        this.web = web;
        pausedFrame = new PausedVideoFrame(main, activity.io, shell == null ? null : shell.contentStage, web);
        seek = new NativePlayerSeek(main, new NativePlayerSeek.Host() {
            @Override public boolean isVideo() { return videoWidth > 0 && videoHeight > 0; }
            @Override public boolean shouldDecodePreview() {
                // Some platform decoders acknowledge a paused seek without showing its target frame.
                return !playing && PausedVideoFrame.supports(frameSource, videoWidth, videoHeight);
            }
            @Override public void issue(int ms) { issueSeek(ms, isVideo()); }
            @Override public void decodePreview(NativePlayerSeek.Request request) { decodePausedFrame(request); }
            @Override public void refreshSurface() {
                if (shell != null && shell.videoSurface != null) shell.videoSurface.invalidate();
            }
            @Override public void update() { onSeekUpdated(); }
            @Override public void finish(NativePlayerSeek.Request request, String error, boolean preview) {
                finishSeek(request, error, preview);
            }
        });
        pip.register(activity, this::handlePipAction);
        if (shell != null && shell.videoSurface != null) {
            shell.videoSurface.setSurfaceTextureListener(this);
            shell.videoSurface.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {
                if (r - l != or - ol || b - t != ob - ot) applyTransform();
            });
        }
    }

    boolean isActive() { return active; }
    boolean isPlaying() { return active && playing; }
    boolean canAutoEnterPip() {
        return active && playing && videoWidth > 0 && videoHeight > 0
                && pipAllowedByUi && !activity.isExternalIntentPending();
    }
    int videoWidth() { return videoWidth; }
    int videoHeight() { return videoHeight; }

    void syncPipParams() {
        pip.updateParams(
                activity,
                shell == null ? null : shell.videoSurface,
                active && videoWidth > 0 && videoHeight > 0,
                videoWidth,
                videoHeight,
                playing,
                canAutoEnterPip()
        );
    }

    boolean enterPipInternal() {
        pip.register(activity, this::handlePipAction);
        return pip.enterPip(
                activity,
                shell == null ? null : shell.videoSurface,
                videoWidth,
                videoHeight,
                playing,
                canAutoEnterPip()
        );
    }

    private void handlePipAction(String cmd) {
        main.post(() -> {
            if (!active || player == null || !prepared) return;
            switch (cmd) {
                case NativePlayerPip.CMD_REW:
                    seekRelativeMs(-10_000);
                    break;
                case NativePlayerPip.CMD_FWD:
                    seekRelativeMs(10_000);
                    break;
                case NativePlayerPip.CMD_TOGGLE:
                    if (playing) {
                        pauseInternal();
                    } else if (ended) {
                        seek(-1, 0);
                        startPlayback(-1);
                    } else {
                        startPlayback(-1);
                    }
                    break;
                default:
                    break;
            }
        });
    }

    private void seekRelativeMs(int deltaMs) {
        if (player == null || !prepared) return;
        refreshPosition();
        int target = lastCurrentMs + deltaMs;
        seek(-1, target);
    }

    boolean handleCommand(int id, String name, JSONObject args) {
        switch (name) {
            case "native_player_load": loadTask(id, args); return true;
            case "native_player_load_bt": loadDownload(id, args, VerifiedMediaDataSource.Kind.BT); return true;
            case "native_player_load_http": loadDownload(id, args, VerifiedMediaDataSource.Kind.HTTP); return true;
            case "native_player_load_local": loadLocal(id, args); return true;
            case "http_preview_available":
                activity.io.execute(() -> {
                    try { activity.done(id, NativeEngine.run(name, NativeEngine.args("id", args.getString("id")))); }
                    catch (Exception unavailable) { activity.done(id, false); }
                });
                return true;
            case "native_player_play": play(id); return true;
            case "native_player_pause": pause(id); return true;
            case "native_player_seek": seek(id, args.optInt("ms", 0)); return true;
            case "native_player_set_rate": setRate(id, (float) args.optDouble("rate", 1.0)); return true;
            case "native_player_set_audio": setAudio(id, args); return true;
            case "native_player_set_system_volume": setSystemVolume(id, args.optInt("volumePct", volumePct)); return true;
            case "native_player_get_audio_state": getAudioState(id); return true;
            case "native_player_set_brightness": setSystemBrightness(id, (float) args.optDouble("value", -1.0)); return true;
            case "native_player_set_pip_allowed": setPipAllowed(id, args.optBoolean("allowed", true)); return true;
            case "native_player_set_fit": setFit(id, args.optString("fit", "contain")); return true;
            case "native_player_enter_pip": enterPip(id); return true;
            case "native_player_save_frame": captureFrame(id, false); return true;
            case "native_player_copy_frame": captureFrame(id, true); return true;
            case "native_player_tracks": tracks(id); return true;
            case "native_player_select_track": selectTrack(id, args.optInt("index", -1)); return true;
            case "native_player_release": release(id); return true;
            default: return false;
        }
    }

    private void enterPip(int replyId) {
        main.post(() -> {
            if (!active) { activity.fail(replyId, "当前没有正在播放的原生视频"); return; }
            boolean ok = enterPipInternal();
            if (!ok) { activity.fail(replyId, "当前设备不支持画中画模式"); return; }
            try { activity.done(replyId, NativeEngine.args("ok", true, "active", true)); } catch (Exception e) { activity.done(replyId, okJson()); }
        });
    }

    private void setPipAllowed(int replyId, boolean allowed) {
        main.post(() -> {
            pipAllowedByUi = allowed;
            syncPipParams();
            activity.done(replyId, okJson());
        });
    }

    private void setSystemBrightness(int replyId, float value) {
        main.post(() -> {
            try {
                WindowManager.LayoutParams lp = activity.getWindow().getAttributes();
                if (!Float.isFinite(value) || value < 0f) {
                    lp.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
                } else {
                    lp.screenBrightness = Math.max(0.02f, Math.min(1.0f, value));
                }
                activity.getWindow().setAttributes(lp);
                activity.done(replyId, NativeEngine.args("ok", true, "brightness", lp.screenBrightness));
            } catch (Exception e) {
                activity.fail(replyId, "调整屏幕亮度失败");
            }
        });
    }

    private void getAudioState(int replyId) {
        main.post(() -> {
            try {
                AudioManager am = (AudioManager) activity.getSystemService(Context.AUDIO_SERVICE);
                int max = am == null ? 0 : am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                int cur = am == null ? 0 : am.getStreamVolume(AudioManager.STREAM_MUSIC);
                int sysPct = max > 0 ? Math.round((cur * 100f) / max) : volumePct;
                int effectivePct = (sysPct >= 100 && volumePct > 100) ? volumePct : sysPct;
                float brightness = activity.getWindow().getAttributes().screenBrightness;
                activity.done(replyId, NativeEngine.args(
                        "ok", true,
                        "volumePct", effectivePct,
                        "systemVolumePct", sysPct,
                        "maxSteps", max,
                        "currentStep", cur,
                        "brightness", brightness
                ));
            } catch (Exception e) {
                activity.fail(replyId, "读取系统音量和亮度状态失败");
            }
        });
    }

    private void setSystemVolume(int replyId, int pct) {
        main.post(() -> {
            int clamped = clampVolume(pct);
            volumePct = clamped;
            muted = clamped == 0;
            systemVolumeActive = true;
            try {
                AudioManager am = (AudioManager) activity.getSystemService(Context.AUDIO_SERVICE);
                int sysPct = Math.min(100, clamped);
                if (am != null) {
                    int max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                    if (max > 0) {
                        int targetIdx = Math.max(0, Math.min(max, Math.round((sysPct / 100f) * max)));
                        am.setStreamVolume(AudioManager.STREAM_MUSIC, targetIdx, 0);
                    }
                }
                applyAudioParams();
                activity.done(replyId, NativeEngine.args("ok", true, "volumePct", clamped, "systemVolumePct", sysPct));
            } catch (Exception e) {
                applyAudioParams();
                activity.fail(replyId, "调整系统音量失败");
            }
        });
    }

    private void captureFrame(int replyId, boolean copy) {
        main.post(() -> {
            if (seek.pending() || waitingForFrame) {
                activity.fail(replyId, "跳转后的画面尚未更新，请稍后重试");
                return;
            }
            if (!active || !prepared || !frameReady || videoWidth < 1 || videoHeight < 1
                    || shell.videoSurface == null || !shell.videoSurface.isAvailable()) {
                activity.fail(replyId, "画面尚未就绪，请播放视频后重试");
                return;
            }
            float scale = Math.min(1f, (float) VideoFrame.MAX_EDGE / Math.max(videoWidth, videoHeight));
            Bitmap frame;
            try {
                frame = pausedFrame.isVisible() ? pausedFrame.copy() : shell.videoSurface.getBitmap(
                        Math.max(1, Math.round(videoWidth * scale)), Math.max(1, Math.round(videoHeight * scale)));
            } catch (RuntimeException unavailable) { frame = null; }
            if (frame == null) { activity.fail(replyId, "无法读取当前画面，请稍后重试"); return; }
            Bitmap captured = frame;
            try {
                activity.io.execute(() -> {
                    try {
                        byte[] png = VideoFrame.encode(captured);
                        if (copy) PlayerFrameClipboard.copy(activity, replyId, png);
                        else activity.documents.exportFrame(replyId, png);
                    } catch (IOException e) { activity.fail(replyId, e.getMessage()); }
                });
            } catch (java.util.concurrent.RejectedExecutionException closed) {
                captured.recycle();
                activity.fail(replyId, "播放器已关闭，请重新打开后重试");
            }
        });
    }

    private void tracks(int replyId) {
        main.post(() -> {
            try { activity.done(replyId, NativeEngine.args("tracks", NativePlayerExtras.listTracks(prepared ? player : null))); }
            catch (Exception e) { activity.fail(replyId, "读取音轨和字幕轨失败"); }
        });
    }

    private void selectTrack(int replyId, int index) {
        main.post(() -> {
            if (!prepared || player == null) { activity.fail(replyId, "视频尚未就绪，暂无法切换轨道"); return; }
            try { activity.done(replyId, NativePlayerExtras.selectTrack(player, index)); }
            catch (Exception e) { activity.fail(replyId, e.getMessage() == null ? "切换轨道失败" : e.getMessage()); }
        });
    }

    void onViewportChanged() { scheduleViewportRefresh(); }

    void scheduleViewportRefresh() {
        main.post(this::applyTransform);
        main.postDelayed(this::applyTransform, 120L);
        main.postDelayed(this::applyTransform, 320L);
    }

    void load(int replyId, File canonicalFile, JSONObject args) {
        long ticket = loadTicket.incrementAndGet();
        loadFile(replyId, ticket, canonicalFile, args);
    }

    private void loadTask(int replyId, JSONObject args) {
        long ticket = loadTicket.incrementAndGet();
        activity.io.execute(() -> {
            try {
                if (ticket != loadTicket.get()) { activity.fail(replyId, "播放请求已取消"); return; }
                File file = new File((String) NativeEngine.run("task_file_path", args)).getCanonicalFile();
                loadFile(replyId, ticket, file, args);
            } catch (Exception error) {
                activity.fail(replyId, error.getMessage() == null ? "无法打开已下载的视频" : error.getMessage());
            }
        });
    }

    private void loadFile(int replyId, long ticket, File canonicalFile, JSONObject args) {
        if (ticket != loadTicket.get()) { activity.fail(replyId, "播放请求已取消"); return; }
        try { DownloadProvider.uriFor(activity, canonicalFile); }
        catch (IOException security) { activity.fail(replyId, "视频文件不存在或超出允许目录"); return; }
        if (canonicalFile.getName().toLowerCase(Locale.ROOT).endsWith(".flv")) {
            try {
                File mp4 = NativePlayerExtras.remuxFlvCached(activity, canonicalFile);
                main.post(() -> loadOnMain(replyId, ticket, mp4, args, true, null, null));
            } catch (Exception e) {
                activity.fail(replyId, e.getMessage() == null ? "FLV 无损转封装失败，请使用系统播放器" : e.getMessage());
            }
            return;
        }
        main.post(() -> loadOnMain(replyId, ticket, canonicalFile, args, false, null, null));
    }

    private void loadDownload(int replyId, JSONObject args, VerifiedMediaDataSource.Kind kind) {
        long ticket = loadTicket.incrementAndGet();
        activity.io.execute(() -> {
            VerifiedMediaDataSource source = null;
            MediaPlayer ready = null;
            try {
                // An obsolete worker must not replace the session of a newer open.
                synchronized (openDownloadLock) {
                    if (ticket != loadTicket.get()) {
                        activity.fail(replyId, "播放请求已取消");
                        return;
                    }
                    source = new VerifiedMediaDataSource(activity.io, kind, args);
                }
                if (ticket != loadTicket.get()) {
                    source.close();
                    activity.fail(replyId, "播放请求已取消");
                    return;
                }
                ready = new MediaPlayer();
                configureAudio(ready);
                // MediaPlayer may synchronously probe the new source. Keep that work off the UI thread.
                ready.setDataSource(source);
                VerifiedMediaDataSource preparedSource = source;
                MediaPlayer preparedPlayer = ready;
                main.post(() -> loadOnMain(replyId, ticket, null, args, false, preparedPlayer, preparedSource));
            } catch (Exception error) {
                String message = source != null && source.readError() != null ? source.readError() : error.getMessage();
                discardPreloadedPlayer(ready, source);
                activity.fail(replyId, message == null ? kind.label + " 文件暂时无法预览，请稍后重试" : message);
            }
        });
    }

    private static void configureAudio(MediaPlayer player) {
        player.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_MOVIE).build());
    }

    private void loadLocal(int replyId, JSONObject args) {
        long ticket = loadTicket.incrementAndGet();
        activity.io.execute(() -> {
            MediaPlayer ready = null;
            try {
                if (ticket != loadTicket.get() || activity.isDestroyed()) {
                    activity.fail(replyId, "播放请求已取消");
                    return;
                }
                ready = new MediaPlayer();
                configureAudio(ready);
                activity.documents.localVideos.setDataSource(ready, args.optString("token"));
                MediaPlayer preloaded = ready;
                main.post(() -> loadOnMain(replyId, ticket, null, args, false, preloaded, null));
            } catch (Exception error) {
                discardPreloadedPlayer(ready, null);
                activity.fail(replyId, "无法直接播放所选视频，请确认文件可读取且设备支持其格式");
            }
        });
    }

    private static void discardPreloadedPlayer(MediaPlayer player, VerifiedMediaDataSource source) {
        if (source != null) source.close();
        if (player != null) try { player.release(); } catch (RuntimeException ignored) {}
    }

    private void loadOnMain(int replyId, long ticket, File playableFile, JSONObject args, boolean wasRemuxed,
                            MediaPlayer preloaded, VerifiedMediaDataSource source) {
        if (ticket != loadTicket.get() || activity.isDestroyed() || shell == null || shell.videoSurface == null) {
            discardPreloadedPlayer(preloaded, source);
            activity.fail(replyId, "播放器未就绪或播放请求已取消"); return;
        }
        cleanupMedia(false);
        final int gen = ++generation;
        pendingReply = replyId; remuxed = wasRemuxed;
        active = true; prepared = false; playing = false; buffering = true; ended = false; frameReady = false;
        videoWidth = 0; videoHeight = 0; durationMs = 0; lastError = null;
        int startMs = Math.max(0, args.optInt("startMs", 0));
        lastCurrentMs = 0;
        rate = 1.0f;
        nextRateCheckMs = 0;
        final float requestedRate = clampRate((float) args.optDouble("rate", 1.0));
        volumePct = clampVolume(args.optInt("volumePct", 100));
        muted = args.optBoolean("muted", false);
        fit = "cover".equals(args.optString("fit")) ? "cover" : "contain";
        shell.contentStage.setBackgroundColor(Color.parseColor("#0B0C0F"));
        shell.videoSurface.setVisibility(View.VISIBLE);
        web.setBackgroundColor(Color.TRANSPARENT);
        emitState();
        try {
            MediaPlayer mp = preloaded == null ? new MediaPlayer() : preloaded;
            player = mp;
            downloadSource = source;
            if (preloaded == null) {
                pfd = ParcelFileDescriptor.open(playableFile, ParcelFileDescriptor.MODE_READ_ONLY);
                configureAudio(mp);
                mp.setDataSource(pfd.getFileDescriptor());
                frameSource = PausedVideoFrame.file(pfd);
            } else if (source == null) {
                String token = args.optString("token");
                frameSource = retriever -> activity.documents.localVideos.setDataSource(retriever, token);
            }
            mp.setOnVideoSizeChangedListener((m, w, h) -> {
                if (gen != generation) return;
                videoWidth = Math.max(0, w); videoHeight = Math.max(0, h);
                applyTransform(); syncPipParams(); emitState();
            });
            mp.setOnInfoListener((m, what, extra) -> {
                if (gen != generation) return true;
                if (what == MediaPlayer.MEDIA_INFO_BUFFERING_START) { buffering = true; emitState(); }
                else if (what == MediaPlayer.MEDIA_INFO_BUFFERING_END || what == MediaPlayer.MEDIA_INFO_VIDEO_RENDERING_START) { buffering = false; emitState(); }
                return false;
            });
            mp.setOnPreparedListener(m -> onPrepared(gen, m, startMs, requestedRate));
            mp.setOnSeekCompleteListener(m -> {
                if (gen == generation && m == player) seek.onNativeComplete();
            });
            mp.setOnCompletionListener(m -> {
                if (gen != generation || m != player) return;
                playing = false; buffering = false; ended = true;
                if (!seek.pending() && !waitingForFrame && !pausedFrame.isVisible()) lastCurrentMs = durationMs;
                finishPlayReply("视频已结束，无法继续显示跳转后的画面");
                syncPipParams();
                main.removeCallbacks(ticker); emitState();
            });
            mp.setOnErrorListener((m, what, extra) -> {
                if (gen != generation) return true;
                String message = source != null ? source.readError() : null;
                String msg = message != null ? message : formatMediaError(what, extra);
                lastError = msg; playing = false; buffering = false;
                int reply = pendingReply; pendingReply = -1;
                cleanupMedia(true); emitState();
                if (reply >= 0) activity.fail(reply, msg);
                return true;
            });
            if (shell.videoSurface.isAvailable()) { attachSurface(shell.videoSurface.getSurfaceTexture()); mp.prepareAsync(); }
            else { pendingPrepare = true; shell.videoSurface.requestLayout(); }
        } catch (Exception e) {
            lastError = "原生播放器无法打开视频文件"; pendingReply = -1;
            cleanupMedia(true); emitState(); activity.fail(replyId, lastError);
        }
    }

    private void onPrepared(int gen, MediaPlayer mp, int startMs, float requestedRate) {
        if (gen != generation || mp != player) return;
        prepared = true; buffering = false;
        videoWidth = Math.max(0, mp.getVideoWidth()); videoHeight = Math.max(0, mp.getVideoHeight());
        durationMs = Math.max(0, mp.getDuration());
        applyTransform(); initEnhancer(mp); applyAudioParams();
        if (startMs > 0 && (durationMs <= 0 || startMs < durationMs)) {
            seek.submit(new NativePlayerSeek.Request(-1, startMs));
        }
        try { mp.start(); playing = true; ended = false; } catch (RuntimeException e) { playing = false; }
        if (playing && requestedRate != rate) changeEngineRate(requestedRate);
        int reply = pendingReply; pendingReply = -1;
        syncPipParams();
        emitState(); scheduleTick();
        if (reply >= 0) {
            try {
                activity.done(reply, NativeEngine.args("ok", true, "durationMs", durationMs,
                        "width", videoWidth, "height", videoHeight, "backend", "native", "remuxed", remuxed, "rate", rate));
            } catch (Exception e) { activity.fail(reply, "原生播放器状态编码失败"); }
        }
    }

    void play(int replyId) {
        main.post(() -> {
            if (player == null || !prepared) { activity.fail(replyId, "播放器未就绪"); return; }
            if (queuedPlayReply >= 0 || pendingPlayReply >= 0) {
                activity.fail(replyId, "正在恢复播放，请稍候");
                return;
            }
            if (seek.pending() || ended) {
                queuedPlayReply = replyId;
                if (!seek.pending()) seek.submit(new NativePlayerSeek.Request(-1, 0));
                return;
            }
            startPlayback(replyId);
        });
    }

    private void startPlayback(int replyId) {
        try {
            player.start();
            playing = true;
            if (pausedFrame.isVisible() || waitingForFrame) {
                pendingPlayReply = replyId;
                firstResumeFrameMs = nextResumeSampleMs = 0;
                main.postDelayed(resumeFrameDeadline, RESUME_FRAME_TIMEOUT_MS);
            } else activity.done(replyId, okJson());
            syncPipParams();
            emitState();
            scheduleTick();
        } catch (RuntimeException error) { activity.fail(replyId, "无法恢复播放"); }
    }

    private void onSeekUpdated() {
        emitState();
        if (seek.pending() || queuedPlayReply < 0) return;
        int reply = queuedPlayReply;
        queuedPlayReply = -1;
        if (waitingForFrame) activity.fail(reply, "跳转后的画面还未就绪，请重试跳转");
        else startPlayback(reply);
    }

    private void finishPlayReply(String error) {
        main.removeCallbacks(resumeFrameDeadline);
        int reply = pendingPlayReply;
        pendingPlayReply = -1;
        if (reply < 0) return;
        if (error == null) activity.done(reply, okJson());
        else activity.fail(reply, error);
    }

    private void cancelPlayReplies(String error) {
        if (queuedPlayReply >= 0) activity.fail(queuedPlayReply, error);
        queuedPlayReply = -1;
        finishPlayReply(error);
    }

    private void onResumeFrameTimeout() {
        finishPlayReply("解码器未能继续播放，请重新打开视频后重试");
        pauseInternal();
    }

    private boolean confirmResumedFrames() {
        if (pendingPlayReply < 0) return true;
        long now = SystemClock.elapsedRealtime();
        if (firstResumeFrameMs == 0) firstResumeFrameMs = now;
        // A single surface update can still contain the decoder's earlier frame.
        if (now - firstResumeFrameMs < RESUME_FRAME_SPAN_MS) return false;
        if (resumeOldFrame != null) {
            if (now < nextResumeSampleMs) return false;
            nextResumeSampleMs = now + RESUME_FRAME_SPAN_MS;
            if (resumeOldFrame.matchesPrevious(shell.videoSurface)) return false;
            resumeOldFrame = null;
        }
        finishPlayReply(null);
        return true;
    }

    void pause(int replyId) { main.post(() -> { pauseInternal(); if (replyId >= 0) activity.done(replyId, okJson()); }); }
    void onActivityPause() { main.post(this::pauseInternal); }

    private void pauseInternal() {
        cancelPlayReplies("播放已暂停");
        if (player != null && prepared) { try { if (player.isPlaying()) player.pause(); } catch (RuntimeException ignored) {} }
        playing = false; main.removeCallbacks(ticker);
        syncPipParams();
        if (active) emitState();
    }

    void seek(int replyId, int ms) {
        main.post(() -> {
            if (player == null || !prepared) { activity.fail(replyId, "播放器未就绪"); return; }
            if (pendingPlayReply >= 0) pauseInternal();
            int lastSeekableMs = videoWidth > 0 ? durationMs - 1 : durationMs;
            int clamped = durationMs > 0 ? Math.max(0, Math.min(ms, lastSeekableMs)) : Math.max(0, ms);
            if (!seek.pending() && !waitingForFrame && (videoWidth == 0 || frameReady) && lastCurrentMs == clamped) {
                replyToSeek(replyId);
                return;
            }
            seek.submit(new NativePlayerSeek.Request(replyId, clamped));
        });
    }

    private void issueSeek(int position, boolean video) {
        if (!waitingForFrame && !pausedFrame.isVisible()) refreshPosition();
        pausedFrame.discardQueued();
        seekBaseline = !playing && video && PausedVideoFrame.supports(frameSource, videoWidth, videoHeight)
                ? NativePlaybackFrames.capture(shell.videoSurface) : null;
        waitingForFrame = video;
        if (video) frameReady = false;
        if (ended && position < durationMs) ended = false;
        player.seekTo(position, MediaPlayer.SEEK_CLOSEST);
    }

    private void decodePausedFrame(NativePlayerSeek.Request request) {
        pausedFrame.request(frameSource, request.positionMs(), videoWidth, videoHeight, frame -> {
            if (!seek.awaitsPreview(request)) {
                if (frame != null) frame.recycle();
                return;
            }
            if (frame != null) {
                resumeOldFrame = seekBaseline != null && seekBaseline.isDifferentFrom(frame) ? seekBaseline : null;
                pausedFrame.show(frame, fit);
            }
            seek.previewComplete(request, frame != null);
        });
    }

    private void finishSeek(NativePlayerSeek.Request request, String error, boolean preview) {
        if (error != null) {
            if (request.replyId() >= 0) activity.fail(request.replyId(), error);
            return;
        }
        if (waitingForFrame) {
            frameReady = true;
            waitingForFrame = false;
        }
        if (preview) lastCurrentMs = request.positionMs();
        else { pausedFrame.clear(); resumeOldFrame = null; refreshPosition(); }
        replyToSeek(request.replyId());
    }

    private void replyToSeek(int replyId) {
        if (replyId < 0) return;
        try { activity.done(replyId, NativeEngine.args("ok", true, "currentMs", lastCurrentMs)); }
        catch (Exception ignored) { activity.done(replyId, okJson()); }
    }

    void setRate(int replyId, float nextRate) {
        main.post(() -> {
            if (player == null || !prepared) {
                activity.fail(replyId, "播放器未就绪，请稍后调整倍速");
                return;
            }
            boolean accepted = changeEngineRate(clampRate(nextRate));
            try { activity.done(replyId, NativeEngine.args("ok", accepted, "rate", rate)); }
            catch (Exception e) { activity.fail(replyId, "无法读取当前播放倍速"); }
        });
    }

    void setAudio(int replyId, JSONObject args) {
        main.post(() -> {
            if (args.has("volumePct")) volumePct = clampVolume(args.optInt("volumePct", volumePct));
            if (args.has("muted")) muted = args.optBoolean("muted", muted);
            applyAudioParams(); activity.done(replyId, okJson());
        });
    }

    void setFit(int replyId, String nextFit) {
        main.post(() -> {
            fit = "cover".equals(nextFit) ? "cover" : "contain"; applyTransform();
            try { activity.done(replyId, NativeEngine.args("ok", true, "fit", fit)); } catch (Exception ignored) { activity.done(replyId, okJson()); }
        });
    }

    void release(int replyId) {
        loadTicket.incrementAndGet();
        main.post(() -> {
            ++generation;
            int stale = pendingReply; pendingReply = -1;
            cleanupMedia(true);
            if (activity.isImmersiveMode()) activity.applyOrientation("unspecified", false);
            if (stale >= 0 && stale != replyId) activity.done(stale, okJson());
            if (replyId >= 0) activity.done(replyId, okJson());
        });
    }

    /** Synchronous teardown called from MainActivity.onDestroy() before WebView destruction. */
    void releaseImmediate() {
        loadTicket.incrementAndGet();
        pip.unregister(activity);
        main.removeCallbacksAndMessages(null);
        ++generation;
        pendingReply = -1;
        cleanupMedia(false);
    }

    JSONObject stateSnapshot() {
        if (!seek.pending() && !waitingForFrame && !pausedFrame.isVisible()) refreshPosition();
        try {
            return NativeEngine.args("active", active, "playing", playing && pendingPlayReply < 0, "currentMs", lastCurrentMs,
                    "durationMs", durationMs, "width", videoWidth, "height", videoHeight, "rate", rate,
                    "seeking", seek.pending(), "buffering", buffering || pendingPlayReply >= 0,
                    "resuming", pendingPlayReply >= 0,
                    "ended", ended && !seek.pending() && !waitingForFrame && !pausedFrame.isVisible(),
                    "error", lastError == null ? JSONObject.NULL : lastError);
        } catch (Exception impossible) { return new JSONObject(); }
    }

    private void refreshPosition() {
        if (player != null && prepared) {
            try { lastCurrentMs = Math.max(0, player.getCurrentPosition()); } catch (RuntimeException ignored) {}
        }
    }

    private void cleanupMedia(boolean restoreUi) {
        main.removeCallbacks(ticker);
        cancelPlayReplies("播放器已切换");
        pendingPrepare = false; prepared = false; playing = false; buffering = false;
        seek.reset();
        seekBaseline = resumeOldFrame = null;
        pausedFrame.discardQueued();
        pausedFrame.clear();
        frameSource = null;
        frameTime = NativePlayerSeek.NO_FRAME;
        frameReady = false;
        waitingForFrame = false;
        if (enhancer != null) { try { enhancer.setEnabled(false); enhancer.release(); } catch (RuntimeException ignored) {} enhancer = null; }
        if (downloadSource != null) { downloadSource.close(); downloadSource = null; }
        if (player != null) {
            try { player.setSurface(null); } catch (RuntimeException ignored) {}
            try { player.reset(); } catch (RuntimeException ignored) {}
            try { player.release(); } catch (RuntimeException ignored) {}
            player = null;
        }
        if (pfd != null) { try { pfd.close(); } catch (IOException ignored) {} pfd = null; }
        if (restoreUi) {
            active = false;
            systemVolumeActive = false;
            if (shell != null && shell.videoSurface != null) shell.videoSurface.setVisibility(View.GONE);
            activity.refreshSystemBars();
        }
        syncPipParams();
    }

    private void initEnhancer(MediaPlayer mp) {
        try {
            int sid = mp.getAudioSessionId();
            if (sid > 0) { enhancer = new LoudnessEnhancer(sid); enhancer.setEnabled(false); }
        } catch (RuntimeException ignored) { enhancer = null; }
    }

    private boolean applyRateParams(float requestedRate) {
        try {
            setEngineRate(requestedRate);
            float acceptedRate = readEngineRate(requestedRate);
            if (Math.abs(acceptedRate - requestedRate) < 0.01f) {
                rate = requestedRate;
                nextRateCheckMs = 0;
                return true;
            }
        } catch (RuntimeException rejected) {
            // The audio track or decoder can reject a rate that another file accepted.
        }
        return false;
    }

    private boolean changeEngineRate(float requestedRate) {
        float previousRate = rate;
        try {
            if (applyRateParams(requestedRate)) return true;
            try { setEngineRate(previousRate); }
            catch (RuntimeException ignored) { /* Read the effective rate if rollback was rejected. */ }
            rate = readEngineRate(previousRate);
            return false;
        } finally {
            // A non-zero PlaybackParams speed can start a paused MediaPlayer.
            if (!playing) {
                try { if (player.isPlaying()) player.pause(); }
                catch (RuntimeException ignored) { /* Any engine failure is sent by the error listener. */ }
            }
        }
    }

    private void verifyHighRate() {
        if (rate <= 2.0f || buffering || !playing) return;
        long now = SystemClock.elapsedRealtime();
        if (now < nextRateCheckMs) return;
        nextRateCheckMs = now + 1000;
        float effectiveRate = readEngineRate(rate);
        if (Math.abs(effectiveRate - rate) >= 0.01f) rate = effectiveRate;
    }

    private void setEngineRate(float speed) {
        PlaybackParams params = player.getPlaybackParams();
        params.setAudioFallbackMode(speed > 2.0f ? PlaybackParams.AUDIO_FALLBACK_MODE_FAIL
                : PlaybackParams.AUDIO_FALLBACK_MODE_DEFAULT);
        player.setPlaybackParams(params.setSpeed(speed));
    }

    private float readEngineRate(float fallback) {
        try {
            float speed = player.getPlaybackParams().getSpeed();
            return Float.isFinite(speed) && speed > 0f ? speed : fallback;
        } catch (RuntimeException unavailable) { return fallback; }
    }

    private void applyAudioParams() {
        if (player == null || !prepared) return;
        try {
            if (muted || volumePct <= 0) { player.setVolume(0f, 0f); setEnhancerGain(0); }
            else if (systemVolumeActive) {
                player.setVolume(1f, 1f);
                setEnhancerGain(volumePct > 100 ? Math.round(1500f * ((volumePct - 100f) / 100f)) : 0);
            } else if (volumePct <= 100) { float v = volumePct / 100f; player.setVolume(v, v); setEnhancerGain(0); }
            else { player.setVolume(1f, 1f); setEnhancerGain(Math.round(1500f * ((volumePct - 100f) / 100f))); }
        } catch (RuntimeException ignored) {}
    }

    private void setEnhancerGain(int millibels) {
        if (enhancer == null) return;
        try { enhancer.setTargetGain(Math.max(0, Math.min(1800, millibels))); enhancer.setEnabled(millibels > 0); }
        catch (RuntimeException ignored) {}
    }

    private void applyTransform() {
        if (shell == null || shell.videoSurface == null) return;
        pausedFrame.setFit(fit);
        int vw = shell.videoSurface.getWidth(), vh = shell.videoSurface.getHeight();
        if (vw <= 0 || vh <= 0 || videoWidth <= 0 || videoHeight <= 0) return;
        float vr = (float) videoWidth / videoHeight, sr = (float) vw / vh;
        float sx, sy;
        if ("cover".equals(fit)) { sx = vr > sr ? vr / sr : 1f; sy = vr > sr ? 1f : sr / vr; }
        else { sx = vr > sr ? 1f : vr / sr; sy = vr > sr ? sr / vr : 1f; }
        Matrix matrix = new Matrix();
        matrix.setScale(sx, sy, vw / 2f, vh / 2f);
        shell.videoSurface.setTransform(matrix);
    }

    private void attachSurface(SurfaceTexture st) {
        if (surface != null) { surface.release(); surface = null; }
        if (st == null) return;
        surface = new Surface(st);
        if (player != null) { try { player.setSurface(surface); } catch (RuntimeException ignored) {} }
        applyTransform();
    }

    private void scheduleTick() {
        main.removeCallbacks(ticker);
        if (active && prepared && playing) main.postDelayed(ticker, TICK_MS);
    }

    private void emitState() {
        try { activity.events(new JSONArray().put(NativeEngine.args("name", "native-player-state", "payload", stateSnapshot()))); }
        catch (Exception ignored) {}
    }

    private static JSONObject okJson() {
        try { return NativeEngine.args("ok", true); } catch (Exception impossible) { return new JSONObject(); }
    }
    private static float clampRate(float r) { return Float.isFinite(r) ? Math.max(0.5f, Math.min(3.0f, r)) : 1.0f; }
    private static int clampVolume(int v) { return Math.max(0, Math.min(200, v)); }

    private static String formatMediaError(int what, int extra) {
        if (extra == MediaPlayer.MEDIA_ERROR_UNSUPPORTED) return "系统硬件解码器暂不支持此视频编码，请尝试外部播放器";
        if (extra == MediaPlayer.MEDIA_ERROR_MALFORMED) return "视频文件封装损坏或数据不完整";
        if (extra == MediaPlayer.MEDIA_ERROR_IO) return "读取本地视频文件失败";
        return "原生播放器解码失败（错误码 " + what + "/" + extra + "），可尝试使用系统播放器打开";
    }

    @Override public void onSurfaceTextureAvailable(SurfaceTexture st, int w, int h) {
        attachSurface(st);
        if (pendingPrepare && player != null && !prepared) {
            pendingPrepare = false;
            try { player.prepareAsync(); }
            catch (Exception e) {
                lastError = "原生播放器初始化失败";
                int reply = pendingReply; pendingReply = -1;
                cleanupMedia(true); emitState();
                if (reply >= 0) activity.fail(reply, lastError);
            }
        }
    }
    @Override public void onSurfaceTextureSizeChanged(SurfaceTexture st, int w, int h) { applyTransform(); }
    @Override public boolean onSurfaceTextureDestroyed(SurfaceTexture st) {
        frameReady = false;
        frameTime = NativePlayerSeek.NO_FRAME;
        seek.onSurfaceLost();
        if (player != null) { try { player.setSurface(null); } catch (RuntimeException ignored) {} }
        if (surface != null) { surface.release(); surface = null; }
        return true;
    }
    @Override public void onSurfaceTextureUpdated(SurfaceTexture st) {
        if (!active || !prepared || st != shell.videoSurface.getSurfaceTexture()) return;
        long timestamp = st.getTimestamp();
        if (timestamp == frameTime) return;
        frameTime = timestamp;
        if (seek.pending()) {
            seek.onTextureFrame(timestamp);
            return;
        }
        if (!confirmResumedFrames()) return;
        boolean wasWaiting = waitingForFrame;
        boolean wasShowingStill = playing && pausedFrame.isVisible();
        if (wasShowingStill) pausedFrame.clear();
        waitingForFrame = false;
        frameReady = true;
        seek.onTextureFrame(timestamp);
        if (wasWaiting || wasShowingStill) emitState();
    }
}
