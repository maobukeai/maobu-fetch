package app.maobu.fetch;

import android.os.Handler;

/** Serializes MediaPlayer seeks, whose callbacks don't carry a request ID. */
final class NativePlayerSeek {
    record Request(int replyId, int positionMs) {}

    interface Host {
        boolean isVideo();
        boolean shouldDecodePreview();
        void issue(int positionMs);
        void decodePreview(Request request);
        void refreshSurface();
        void update();
        void finish(Request request, String error, boolean preview);
    }

    static final long NO_FRAME = Long.MIN_VALUE;
    private static final long DEADLINE_MS = 8_000;
    private static final String SUPERSEDED = "跳转已被新的位置替代";
    private final Handler main;
    private final Host host;
    private final Runnable deadline = this::expire;
    private Request active, queued;
    private long frameTime = NO_FRAME, baseline = NO_FRAME;
    private boolean nativeComplete, newFrame, decodingPreview, waitingForLateCallback;

    NativePlayerSeek(Handler main, Host host) {
        this.main = main;
        this.host = host;
    }

    boolean pending() { return active != null; }

    void submit(Request request) {
        if (waitingForLateCallback) {
            host.finish(request, "播放器仍在处理上一次跳转，请稍后重试", false);
        } else if (active == null) {
            begin(request);
        } else {
            if (queued != null) host.finish(queued, SUPERSEDED, false);
            queued = request;
            if (nativeComplete) settle(SUPERSEDED);
        }
    }

    private void begin(Request request) {
        active = request;
        baseline = frameTime;
        nativeComplete = newFrame = decodingPreview = false;
        main.postDelayed(deadline, DEADLINE_MS);
        try {
            host.issue(request.positionMs());
        } catch (RuntimeException failure) {
            settle("无法跳转到所选位置，请重试");
            return;
        }
        host.update();
    }

    void onNativeComplete() {
        if (waitingForLateCallback) {
            waitingForLateCallback = false;
            return;
        }
        if (active == null) return;
        nativeComplete = true;
        if (queued != null) settle(SUPERSEDED);
        else if (!host.isVideo()) settle(null);
        else if (host.shouldDecodePreview()) {
            decodingPreview = true;
            host.decodePreview(active);
        } else if (newFrame) settle(null);
        else host.refreshSurface();
    }

    boolean awaitsPreview(Request request) { return active == request && decodingPreview; }

    void previewComplete(Request request, boolean ready) {
        if (!awaitsPreview(request)) return;
        settle(ready ? null : "无法读取所选位置的画面，请稍后重试", ready);
    }

    void onTextureFrame(long timestamp) {
        if (timestamp == frameTime) return;
        frameTime = timestamp;
        if (active == null || timestamp == baseline) return;
        newFrame = true;
        if (nativeComplete && queued == null && !decodingPreview) settle(null);
    }

    void onSurfaceLost() {
        frameTime = baseline = NO_FRAME;
        newFrame = false;
    }

    void reset() {
        Request prior = active, waiting = queued;
        active = queued = null;
        frameTime = baseline = NO_FRAME;
        nativeComplete = newFrame = decodingPreview = waitingForLateCallback = false;
        main.removeCallbacks(deadline);
        if (prior != null) host.finish(prior, "播放器已切换，跳转已取消", false);
        if (waiting != null) host.finish(waiting, "播放器已切换，跳转已取消", false);
    }

    private void expire() {
        if (active == null) return;
        if (!nativeComplete) {
            waitingForLateCallback = true;
            if (queued != null) host.finish(queued, "视频跳转超时，请稍后重试", false);
            queued = null;
        }
        settle("所选位置的画面暂未就绪，请稍后重试");
    }

    private void settle(String error) {
        settle(error, false);
    }

    private void settle(String error, boolean preview) {
        Request finished = active, next = queued;
        active = queued = null;
        main.removeCallbacks(deadline);
        host.finish(finished, error, preview);
        if (next != null) begin(next);
        else host.update();
    }
}
