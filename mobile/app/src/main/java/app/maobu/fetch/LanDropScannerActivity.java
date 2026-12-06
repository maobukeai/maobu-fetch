package app.maobu.fetch;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ImageFormat;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.PorterDuff;
import android.graphics.PorterDuffXfermode;
import android.graphics.RectF;
import android.graphics.SurfaceTexture;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.Image;
import android.media.ImageReader;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.SystemClock;
import android.util.Size;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.Surface;
import android.view.TextureView;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.NotFoundException;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.Result;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.EnumMap;
import java.util.Locale;
import java.util.Map;

/**
 * Full-screen offline Camera2 + ZXing QR scanner for Maobu LAN Drop (`maobu-lan://v1?...`).
 */
public final class LanDropScannerActivity extends Activity {
    static final String EXTRA_URI = "uri";
    static final String EXTRA_ERROR = "error";
    private static final int REQ_CAMERA = 4402;
    private static final long DECODE_INTERVAL_MS = 120L;
    private static final long WRONG_QR_NOTICE_COOLDOWN_MS = 1800L;

    private TextureView previewView;
    private TextView hintView;
    private Button torchButton;
    private CameraManager cameraManager;
    private String cameraId;
    private boolean hasFlash;
    private boolean torchOn;
    private Size previewSize = new Size(1280, 720);
    private CameraDevice cameraDevice;
    private CameraCaptureSession captureSession;
    private CaptureRequest.Builder previewRequestBuilder;
    private ImageReader imageReader;
    private Surface previewSurface;
    private final Object cameraLock = new Object();
    private boolean cameraOpening;
    private volatile boolean paused;
    private HandlerThread bgThread;
    private Handler bgHandler;
    private volatile boolean scanning = true;
    private volatile boolean finished;
    private long lastDecodeAt;
    private long lastWrongQrNoticeAt;
    private final QRCodeReader qrReader = new QRCodeReader();
    private final Map<DecodeHintType, Object> decodeHints = new EnumMap<>(DecodeHintType.class);

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        decodeHints.put(DecodeHintType.CHARACTER_SET, "UTF-8");
        decodeHints.put(DecodeHintType.TRY_HARDER, Boolean.TRUE);
        cameraManager = (CameraManager) getSystemService(Context.CAMERA_SERVICE);
        buildUi();
        resolveRearCamera();
        if (cameraId == null) {
            finishWithError("未检测到可用后置相机，请改为粘贴二维码链接");
        }
    }

    private void buildUi() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        previewView = new TextureView(this);
        previewView.setSurfaceTextureListener(surfaceListener);
        root.addView(previewView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        ScannerOverlayView overlay = new ScannerOverlayView(this);
        root.addView(overlay, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        LinearLayout topBar = new LinearLayout(this);
        topBar.setOrientation(LinearLayout.HORIZONTAL);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        int padH = dp(16);
        int padTop = dp(38);
        topBar.setPadding(padH, padTop, padH, dp(12));

        Button cancelBtn = makeOverlayButton("取消", v -> finishCancelled());
        topBar.addView(cancelBtn);

        View spacer = new View(this);
        topBar.addView(spacer, new LinearLayout.LayoutParams(0, 1, 1f));

        torchButton = makeOverlayButton("手电筒", v -> toggleTorch());
        torchButton.setVisibility(View.GONE);
        topBar.addView(torchButton);

        root.addView(topBar, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP));

        hintView = new TextView(this);
        hintView.setText("对准电脑端猫步下载器二维码");
        hintView.setTextColor(Color.WHITE);
        hintView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        hintView.setGravity(Gravity.CENTER);
        hintView.setPadding(dp(20), dp(8), dp(20), dp(48));
        FrameLayout.LayoutParams hintLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM);
        root.addView(hintView, hintLp);

        setContentView(root);
    }

    private Button makeOverlayButton(String text, View.OnClickListener onClick) {
        Button btn = new Button(this);
        btn.setText(text);
        btn.setAllCaps(false);
        btn.setTextColor(Color.WHITE);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        btn.setBackgroundColor(Color.argb(140, 22, 26, 34));
        btn.setPadding(dp(14), dp(6), dp(14), dp(6));
        btn.setOnClickListener(onClick);
        return btn;
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics()));
    }

    private void resolveRearCamera() {
        if (cameraManager == null) return;
        try {
            String fallbackId = null;
            for (String id : cameraManager.getCameraIdList()) {
                CameraCharacteristics chars = cameraManager.getCameraCharacteristics(id);
                Integer facing = chars.get(CameraCharacteristics.LENS_FACING);
                if (fallbackId == null) fallbackId = id;
                if (facing != null && facing == CameraCharacteristics.LENS_FACING_BACK) {
                    cameraId = id;
                    break;
                }
            }
            if (cameraId == null) cameraId = fallbackId;
            if (cameraId != null) {
                CameraCharacteristics chars = cameraManager.getCameraCharacteristics(cameraId);
                Boolean flash = chars.get(CameraCharacteristics.FLASH_INFO_AVAILABLE);
                hasFlash = Boolean.TRUE.equals(flash);
                torchButton.setVisibility(hasFlash ? View.VISIBLE : View.GONE);
                StreamConfigurationMap map = chars.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
                if (map != null) {
                    Size[] choices = map.getOutputSizes(ImageFormat.YUV_420_888);
                    if (choices != null && choices.length > 0) {
                        previewSize = pickOptimalSize(choices);
                    }
                }
            }
        } catch (CameraAccessException e) {
            finishWithError("无法访问系统相机，请改为粘贴二维码链接");
        }
    }

    private static Size pickOptimalSize(Size[] choices) {
        Size best = choices[0];
        int bestDiff = Integer.MAX_VALUE;
        for (Size s : choices) {
            int w = s.getWidth();
            int h = s.getHeight();
            if (w <= 1920 && h <= 1080 && w >= 640 && h >= 480) {
                int diff = Math.abs(w * h - 1280 * 720);
                if (diff < bestDiff) {
                    bestDiff = diff;
                    best = s;
                }
            }
        }
        return best;
    }

    @Override
    protected void onResume() {
        super.onResume();
        paused = false;
        if (finished || cameraId == null) return;
        startBackgroundThread();
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAMERA);
            return;
        }
        if (previewView.isAvailable()) {
            openCamera(previewView.getWidth(), previewView.getHeight());
        } else {
            previewView.setSurfaceTextureListener(surfaceListener);
        }
    }

    @Override
    protected void onPause() {
        paused = true;
        closeCamera();
        stopBackgroundThread();
        super.onPause();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != REQ_CAMERA) return;
        if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
            // Android invokes onResume() right after onRequestPermissionsResult(),
            // which starts bgThread and opens Camera2 safely on the background Looper.
            return;
        } else {
            finishWithError("未授予相机权限，请在系统设置中允许使用相机，或改为粘贴二维码链接");
        }
    }

    private final TextureView.SurfaceTextureListener surfaceListener = new TextureView.SurfaceTextureListener() {
        @Override
        public void onSurfaceTextureAvailable(SurfaceTexture surface, int width, int height) {
            if (!finished && checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                openCamera(width, height);
            }
        }

        @Override
        public void onSurfaceTextureSizeChanged(SurfaceTexture surface, int width, int height) {
            configurePreviewTransform(width, height);
        }

        @Override
        public boolean onSurfaceTextureDestroyed(SurfaceTexture surface) {
            return true;
        }

        @Override
        public void onSurfaceTextureUpdated(SurfaceTexture surface) {}
    };

    private void configurePreviewTransform(int viewWidth, int viewHeight) {
        if (previewView == null || viewWidth <= 0 || viewHeight <= 0) return;
        // Portrait activity with landscape sensor stream: swap width/height for scale calculation.
        float bufW = previewSize.getHeight();
        float bufH = previewSize.getWidth();
        float scale = Math.max(viewWidth / bufW, viewHeight / bufH);
        float scaledW = bufW * scale;
        float scaledH = bufH * scale;
        Matrix matrix = new Matrix();
        matrix.setScale(scaledW / viewWidth, scaledH / viewHeight, viewWidth / 2f, viewHeight / 2f);
        previewView.setTransform(matrix);
    }

    private void startBackgroundThread() {
        if (bgThread != null) return;
        bgThread = new HandlerThread("MaobuQrScan");
        bgThread.start();
        bgHandler = new Handler(bgThread.getLooper());
    }

    private void stopBackgroundThread() {
        if (bgThread == null) return;
        bgThread.quitSafely();
        try {
            bgThread.join(600);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        } finally {
            bgThread = null;
            bgHandler = null;
        }
    }

    private void openCamera(int width, int height) {
        synchronized (cameraLock) {
            if (paused || finished || cameraManager == null || cameraId == null
                    || cameraDevice != null || cameraOpening || bgHandler == null) {
                return;
            }
            cameraOpening = true;
            configurePreviewTransform(width, height);
            try {
                if (imageReader != null) {
                    try { imageReader.close(); } catch (Exception ignored) {}
                }
                imageReader = ImageReader.newInstance(
                        previewSize.getWidth(), previewSize.getHeight(), ImageFormat.YUV_420_888, 2);
                imageReader.setOnImageAvailableListener(this::onFrameAvailable, bgHandler);
                cameraManager.openCamera(cameraId, new CameraDevice.StateCallback() {
                    @Override
                    public void onOpened(CameraDevice camera) {
                        synchronized (cameraLock) {
                            cameraOpening = false;
                            if (paused || finished) {
                                try { camera.close(); } catch (Exception ignored) {}
                                return;
                            }
                            cameraDevice = camera;
                            startPreviewSessionLocked();
                        }
                    }

                    @Override
                    public void onDisconnected(CameraDevice camera) {
                        synchronized (cameraLock) {
                            cameraOpening = false;
                            try { camera.close(); } catch (Exception ignored) {}
                            if (cameraDevice == camera) cameraDevice = null;
                        }
                    }

                    @Override
                    public void onError(CameraDevice camera, int error) {
                        synchronized (cameraLock) {
                            cameraOpening = false;
                            try { camera.close(); } catch (Exception ignored) {}
                            if (cameraDevice == camera) cameraDevice = null;
                        }
                        finishWithError("相机启动失败（错误码 " + error + "），请改为粘贴二维码链接");
                    }
                }, bgHandler);
            } catch (SecurityException e) {
                cameraOpening = false;
                finishWithError("未授予相机权限，请在系统设置中允许使用相机，或改为粘贴二维码链接");
            } catch (CameraAccessException e) {
                cameraOpening = false;
                finishWithError("无法打开相机，请改为粘贴二维码链接");
            }
        }
    }

    private void startPreviewSessionLocked() {
        if (paused || finished || cameraDevice == null || imageReader == null || !previewView.isAvailable()) return;
        try {
            SurfaceTexture texture = previewView.getSurfaceTexture();
            if (texture == null) return;
            texture.setDefaultBufferSize(previewSize.getWidth(), previewSize.getHeight());
            if (previewSurface != null) {
                previewSurface.release();
                previewSurface = null;
            }
            previewSurface = new Surface(texture);
            Surface readerSurface = imageReader.getSurface();
            previewRequestBuilder = cameraDevice.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
            previewRequestBuilder.addTarget(previewSurface);
            previewRequestBuilder.addTarget(readerSurface);
            previewRequestBuilder.set(CaptureRequest.CONTROL_AF_MODE,
                    CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
            previewRequestBuilder.set(CaptureRequest.CONTROL_AE_MODE,
                    CaptureRequest.CONTROL_AE_MODE_ON);

            final CameraDevice activeDevice = cameraDevice;
            activeDevice.createCaptureSession(Arrays.asList(previewSurface, readerSurface),
                    new CameraCaptureSession.StateCallback() {
                        @Override
                        public void onConfigured(CameraCaptureSession session) {
                            synchronized (cameraLock) {
                                if (paused || finished || cameraDevice != activeDevice || bgHandler == null) {
                                    try { session.close(); } catch (Exception ignored) {}
                                    return;
                                }
                                captureSession = session;
                                try {
                                    captureSession.setRepeatingRequest(previewRequestBuilder.build(), null, bgHandler);
                                } catch (CameraAccessException | IllegalStateException e) {
                                    finishWithError("相机预览启动失败");
                                }
                            }
                        }

                        @Override
                        public void onConfigureFailed(CameraCaptureSession session) {
                            finishWithError("相机预览配置失败");
                        }
                    }, bgHandler);
        } catch (CameraAccessException | IllegalStateException e) {
            finishWithError("相机预览创建失败");
        }
    }

    private void toggleTorch() {
        synchronized (cameraLock) {
            if (!hasFlash || captureSession == null || previewRequestBuilder == null || bgHandler == null) return;
            torchOn = !torchOn;
            previewRequestBuilder.set(CaptureRequest.FLASH_MODE,
                    torchOn ? CaptureRequest.FLASH_MODE_TORCH : CaptureRequest.FLASH_MODE_OFF);
            try {
                captureSession.setRepeatingRequest(previewRequestBuilder.build(), null, bgHandler);
                torchButton.setText(torchOn ? "关闭手电筒" : "手电筒");
            } catch (CameraAccessException | IllegalStateException ignored) {
                torchOn = !torchOn;
            }
        }
    }

    private void onFrameAvailable(ImageReader reader) {
        synchronized (cameraLock) {
            if (paused || finished || !scanning || reader != imageReader) return;
            try (Image image = reader.acquireLatestImage()) {
                if (image == null || !scanning || finished) return;
                long now = SystemClock.uptimeMillis();
                if (now - lastDecodeAt < DECODE_INTERVAL_MS) return;
                lastDecodeAt = now;

                Image.Plane yPlane = image.getPlanes()[0];
                int width = image.getWidth();
                int height = image.getHeight();
                int rowStride = yPlane.getRowStride();
                int pixelStride = yPlane.getPixelStride();
                ByteBuffer buffer = yPlane.getBuffer();

                byte[] yData = new byte[width * height];
                if (pixelStride == 1 && rowStride == width) {
                    buffer.get(yData, 0, width * height);
                } else {
                    byte[] rowBuf = new byte[rowStride];
                    for (int r = 0; r < height; r++) {
                        int remaining = buffer.remaining();
                        if (remaining <= 0) break;
                        int readLen = Math.min(rowStride, remaining);
                        buffer.get(rowBuf, 0, readLen);
                        int dstOffset = r * width;
                        if (pixelStride == 1) {
                            System.arraycopy(rowBuf, 0, yData, dstOffset, Math.min(width, readLen));
                        } else {
                            for (int c = 0; c < width && c * pixelStride < readLen; c++) {
                                yData[dstOffset + c] = rowBuf[c * pixelStride];
                            }
                        }
                    }
                }

                int side = Math.min(width, height) * 72 / 100;
                int left = Math.max(0, (width - side) / 2);
                int top = Math.max(0, (height - side) / 2);
                PlanarYUVLuminanceSource source = new PlanarYUVLuminanceSource(
                        yData, width, height, left, top, side, side, false);
                BinaryBitmap bitmap = new BinaryBitmap(new HybridBinarizer(source));
                try {
                    Result result = qrReader.decode(bitmap, decodeHints);
                    handleDecodedText(result.getText());
                } catch (NotFoundException ignored) {
                    // No QR code detected in current frame; wait for next frame.
                } catch (Exception ignored) {
                    // Corrupted candidate frame; reset reader and continue scanning.
                } finally {
                    qrReader.reset();
                }
            } catch (IllegalStateException ignored) {
                // ImageReader closed concurrently during teardown.
            }
        }
    }

    private void handleDecodedText(String raw) {
        if (raw == null || finished) return;
        String trimmed = raw.trim();
        if (trimmed.toLowerCase(Locale.ROOT).startsWith("maobu-lan://")) {
            scanning = false;
            finished = true;
            runOnUiThread(() -> {
                Intent out = new Intent().putExtra(EXTRA_URI, trimmed);
                setResult(RESULT_OK, out);
                finish();
            });
            return;
        }
        long now = SystemClock.uptimeMillis();
        if (now - lastWrongQrNoticeAt > WRONG_QR_NOTICE_COOLDOWN_MS) {
            lastWrongQrNoticeAt = now;
            runOnUiThread(() -> {
                if (hintView != null) hintView.setText("请扫描电脑端「局域网传链接」二维码");
            });
        }
    }

    private void closeCamera() {
        synchronized (cameraLock) {
            cameraOpening = false;
            try {
                if (captureSession != null) {
                    captureSession.close();
                    captureSession = null;
                }
            } catch (Exception ignored) {}
            try {
                if (cameraDevice != null) {
                    cameraDevice.close();
                    cameraDevice = null;
                }
            } catch (Exception ignored) {}
            try {
                if (imageReader != null) {
                    imageReader.close();
                    imageReader = null;
                }
            } catch (Exception ignored) {}
            try {
                if (previewSurface != null) {
                    previewSurface.release();
                    previewSurface = null;
                }
            } catch (Exception ignored) {}
        }
    }

    private void finishCancelled() {
        if (finished) return;
        finished = true;
        scanning = false;
        setResult(RESULT_CANCELED);
        finish();
    }

    private void finishWithError(String error) {
        if (finished) return;
        finished = true;
        scanning = false;
        runOnUiThread(() -> {
            setResult(RESULT_CANCELED, new Intent().putExtra(EXTRA_ERROR, error));
            finish();
        });
    }

    private static final class ScannerOverlayView extends View {
        private final Paint scrimPaint = new Paint();
        private final Paint clearPaint = new Paint();
        private final Paint borderPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint cornerPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF boxRect = new RectF();

        ScannerOverlayView(Context context) {
            super(context);
            setLayerType(LAYER_TYPE_SOFTWARE, null);
            scrimPaint.setColor(Color.argb(138, 10, 14, 22));
            clearPaint.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.CLEAR));
            borderPaint.setStyle(Paint.Style.STROKE);
            borderPaint.setColor(Color.argb(120, 255, 255, 255));
            borderPaint.setStrokeWidth(2f);
            cornerPaint.setStyle(Paint.Style.STROKE);
            cornerPaint.setColor(Color.parseColor("#4CC2FF"));
            cornerPaint.setStrokeWidth(8f);
            cornerPaint.setStrokeCap(Paint.Cap.ROUND);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            int w = getWidth();
            int h = getHeight();
            float side = Math.min(w, h) * 0.66f;
            float left = (w - side) / 2f;
            float top = (h - side) / 2f;
            boxRect.set(left, top, left + side, top + side);
            float radius = side * 0.06f;

            canvas.drawRect(0, 0, w, h, scrimPaint);
            canvas.drawRoundRect(boxRect, radius, radius, clearPaint);
            canvas.drawRoundRect(boxRect, radius, radius, borderPaint);

            float len = side * 0.12f;
            // Top-left
            canvas.drawLine(left, top + len, left, top, cornerPaint);
            canvas.drawLine(left, top, left + len, top, cornerPaint);
            // Top-right
            canvas.drawLine(left + side - len, top, left + side, top, cornerPaint);
            canvas.drawLine(left + side, top, left + side, top + len, cornerPaint);
            // Bottom-left
            canvas.drawLine(left, top + side - len, left, top + side, cornerPaint);
            canvas.drawLine(left, top + side, left + len, top + side, cornerPaint);
            // Bottom-right
            canvas.drawLine(left + side - len, top + side, left + side, top + side, cornerPaint);
            canvas.drawLine(left + side, top + side - len, left + side, top + side, cornerPaint);
        }
    }
}
