package app.maobu.fetch;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.RectF;
import android.view.TextureView;

/** Detects when the decoder repeats the frame that was on screen before a paused seek. */
final class NativePlaybackFrames {
    static final int SAMPLE_SIZE = 24;
    private static final int MIN_COMPARABLE_PIXELS = SAMPLE_SIZE * SAMPLE_SIZE / 4;
    private static final RectF SAMPLE_BOUNDS = new RectF(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);

    private final RectF contentBounds;
    private final int[] previous;

    private NativePlaybackFrames(RectF contentBounds, int[] previous) {
        this.contentBounds = contentBounds;
        this.previous = previous;
    }

    /** Reads the old texture on the UI thread. A missing or blank capture gives no evidence. */
    static NativePlaybackFrames capture(TextureView texture) {
        RectF bounds = contentBounds(texture);
        if (bounds == null) return null;
        int[] pixels = readTexture(texture);
        if (pixels == null || !hasVisibleContent(pixels)) return null;
        return new NativePlaybackFrames(bounds, pixels);
    }

    /** Enable the replay check only when the independently decoded still is clearly different. */
    boolean isDifferentFrom(Bitmap still) {
        if (still == null || still.isRecycled()) return false;
        Bitmap sample = Bitmap.createBitmap(SAMPLE_SIZE, SAMPLE_SIZE, Bitmap.Config.ARGB_8888);
        try {
            Canvas canvas = new Canvas(sample);
            Paint paint = new Paint(Paint.FILTER_BITMAP_FLAG);
            canvas.drawBitmap(still, null, SAMPLE_BOUNDS, paint);
            if (!isDistinctSignature(previous, pixels(sample))) return false;
            if (SAMPLE_BOUNDS.equals(contentBounds)) return true;

            // A TextureView read can include the fit transform. Test both projections and
            // ignore the transparent margins of a contained image when comparing samples.
            sample.eraseColor(Color.TRANSPARENT);
            canvas.drawBitmap(still, null, contentBounds, paint);
            return isDistinctSignature(previous, pixels(sample));
        } catch (RuntimeException captureUnavailable) {
            return false;
        } finally {
            sample.recycle();
        }
    }

    /** Reads a bounded sample of the current texture on the UI thread. */
    boolean matchesPrevious(TextureView texture) {
        if (!contentBounds.equals(contentBounds(texture))) return false;
        int[] current = readTexture(texture);
        return current != null && isMatchingSignature(previous, current);
    }

    private static RectF contentBounds(TextureView texture) {
        if (texture == null || !texture.isAvailable()) return null;
        int width = texture.getWidth(), height = texture.getHeight();
        if (width <= 0 || height <= 0) return null;
        Matrix transform = texture.getTransform(null);
        if (!transform.rectStaysRect()) return null;
        RectF mapped = new RectF(0, 0, width, height);
        transform.mapRect(mapped);
        return new RectF(mapped.left * SAMPLE_SIZE / width, mapped.top * SAMPLE_SIZE / height,
                mapped.right * SAMPLE_SIZE / width, mapped.bottom * SAMPLE_SIZE / height);
    }

    private static int[] readTexture(TextureView texture) {
        Bitmap sample = null;
        try {
            sample = texture.getBitmap(SAMPLE_SIZE, SAMPLE_SIZE);
            return sample == null ? null : pixels(sample);
        } catch (RuntimeException captureUnavailable) {
            return null;
        } finally {
            if (sample != null) sample.recycle();
        }
    }

    private static int[] pixels(Bitmap sample) {
        int[] pixels = new int[SAMPLE_SIZE * SAMPLE_SIZE];
        sample.getPixels(pixels, 0, SAMPLE_SIZE, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
        return pixels;
    }

    private static boolean hasVisibleContent(int[] pixels) {
        int visible = 0;
        for (int pixel : pixels) {
            if ((pixel >>> 24) == 255 && (pixel & 0x00f0f0f0) != 0) visible++;
        }
        return visible >= MIN_COMPARABLE_PIXELS;
    }

    static boolean isDistinctSignature(int[] previous, int[] still) {
        Difference difference = difference(previous, still, 28);
        return difference.compared >= MIN_COMPARABLE_PIXELS && difference.changed * 8 >= difference.compared;
    }

    static boolean isMatchingSignature(int[] previous, int[] current) {
        Difference difference = difference(previous, current, 8);
        return difference.compared >= MIN_COMPARABLE_PIXELS && difference.changed * 32 <= difference.compared;
    }

    private static Difference difference(int[] left, int[] right, int tolerance) {
        int compared = 0, changed = 0;
        for (int i = 0; i < left.length; i++) {
            int a = left[i], b = right[i];
            if ((a >>> 24) != 255 || (b >>> 24) != 255) continue;
            compared++;
            if (Math.abs(((a >>> 16) & 255) - ((b >>> 16) & 255)) > tolerance
                    || Math.abs(((a >>> 8) & 255) - ((b >>> 8) & 255)) > tolerance
                    || Math.abs((a & 255) - (b & 255)) > tolerance) changed++;
        }
        return new Difference(compared, changed);
    }

    private record Difference(int compared, int changed) {}
}
