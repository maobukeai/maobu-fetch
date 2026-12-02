package app.maobu.fetch;

import android.graphics.Bitmap;
import android.graphics.Color;
import android.media.MediaMetadataRetriever;
import android.os.Build;
import android.os.Handler;
import android.os.ParcelFileDescriptor;
import android.view.View;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.ImageView;
import java.io.IOException;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import java.util.function.Consumer;

/** Decodes one display frame when the platform seek finishes without presenting one. */
final class PausedVideoFrame {
    interface Source { void open(MediaMetadataRetriever retriever) throws IOException; }

    private static final int MAX_SOURCE_PIXELS = 3_840 * 2_160;
    private final Handler main;
    private final Executor io;
    private final FrameLayout stage;
    private final WebView web;
    private ImageView image;
    private Bitmap visible;
    private Runnable next;
    private boolean decoding;

    PausedVideoFrame(Handler main, Executor io, FrameLayout stage, WebView web) {
        this.main = main;
        this.io = io;
        this.stage = stage;
        this.web = web;
    }

    static Source file(ParcelFileDescriptor opened) {
        return retriever -> {
            try (ParcelFileDescriptor fd = opened.dup()) {
                retriever.setDataSource(fd.getFileDescriptor());
            }
        };
    }

    static boolean supports(Source source, int width, int height) {
        return source != null && width > 0 && height > 0 && (long) width * height <= MAX_SOURCE_PIXELS;
    }

    void request(Source source, int positionMs, int width, int height, Consumer<Bitmap> callback) {
        next = () -> {
            Bitmap frame = decode(source, positionMs, width, height);
            main.post(() -> {
                decoding = false;
                callback.accept(frame);
                startNext();
            });
        };
        startNext();
    }

    void discardQueued() { next = null; }

    private void startNext() {
        if (decoding || next == null) return;
        Runnable work = next;
        next = null;
        decoding = true;
        try { io.execute(work); }
        catch (RejectedExecutionException closed) { decoding = false; }
    }

    private static Bitmap decode(Source source, int positionMs, int width, int height) {
        MediaMetadataRetriever retriever = null;
        try {
            retriever = new MediaMetadataRetriever();
            source.open(retriever);
            float scale = Math.min(1f, (float) VideoFrame.MAX_EDGE / Math.max(width, height));
            long positionUs = positionMs * 1000L;
            if (Build.VERSION.SDK_INT >= 27) {
                return retriever.getScaledFrameAtTime(positionUs, MediaMetadataRetriever.OPTION_CLOSEST,
                        Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
            }
            Bitmap frame = retriever.getFrameAtTime(positionUs, MediaMetadataRetriever.OPTION_CLOSEST);
            if (frame == null || Math.max(frame.getWidth(), frame.getHeight()) <= VideoFrame.MAX_EDGE) return frame;
            float outputScale = (float) VideoFrame.MAX_EDGE / Math.max(frame.getWidth(), frame.getHeight());
            try {
                return Bitmap.createScaledBitmap(frame, Math.max(1, Math.round(frame.getWidth() * outputScale)),
                        Math.max(1, Math.round(frame.getHeight() * outputScale)), true);
            } finally { frame.recycle(); }
        } catch (IOException | RuntimeException unavailable) {
            return null;
        } finally {
            if (retriever != null) {
                try { retriever.release(); } catch (IOException | RuntimeException ignored) {}
            }
        }
    }

    boolean isVisible() { return visible != null; }

    Bitmap copy() { return visible.copy(Bitmap.Config.ARGB_8888, false); }

    void show(Bitmap frame, String fit) {
        if (image == null) {
            image = new ImageView(web.getContext());
            image.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
            image.setBackgroundColor(Color.rgb(11, 12, 15));
            int match = FrameLayout.LayoutParams.MATCH_PARENT;
            stage.addView(image, stage.indexOfChild(web), new FrameLayout.LayoutParams(match, match));
        }
        visible = frame;
        setFit(fit);
        image.setImageBitmap(frame);
        image.setVisibility(View.VISIBLE);
    }

    void setFit(String fit) {
        if (image != null) image.setScaleType("cover".equals(fit)
                ? ImageView.ScaleType.CENTER_CROP : ImageView.ScaleType.FIT_CENTER);
    }

    void clear() {
        if (image == null || visible == null) return;
        image.setVisibility(View.GONE);
        image.setImageDrawable(null);
        // A previous hardware display list may still hold the bitmap until the next frame.
        visible = null;
    }
}
