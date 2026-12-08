package app.maobu.fetch;

import android.app.Activity;
import android.app.Dialog;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.URLUtil;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONObject;

/**
 * Full-screen isolated WebView hosting official Telegram Web K (https://web.telegram.org/k/)
 * so Android users can download >20MB videos, documents, and private-channel media
 * without needing api_id/api_hash, while strictly honoring Telegram's own noforwards controls.
 */
final class TelegramWebAuthorizer {
    private static final String PROFILE = "maobu_telegram_web";

    interface ResultCallback {
        void onClosed(int savedCount, String lastFilename);
    }

    private TelegramWebAuthorizer() {}

    static Dialog open(Activity activity, String rawTarget, ResultCallback callback) {
        String webUrl = TelegramWebBridge.webLink(rawTarget);
        if (webUrl == null) {
            callback.onClosed(0, "");
            return null;
        }
        String token = UUID.randomUUID().toString();
        AtomicInteger savedCount = new AtomicInteger();
        AtomicReference<String> lastSaved = new AtomicReference<>("");

        boolean dark = (activity.getResources().getConfiguration().uiMode
                & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        int bgColor = Color.parseColor(dark ? "#181A1D" : "#FAFAFB");
        int titleColor = Color.parseColor(dark ? "#F3F4F6" : "#111827");
        int subColor = Color.parseColor(dark ? "#9CA3AF" : "#6B7280");
        int theme = dark
                ? android.R.style.Theme_DeviceDefault_NoActionBar_Fullscreen
                : android.R.style.Theme_DeviceDefault_Light_NoActionBar_Fullscreen;
        Dialog dialog = new Dialog(activity, theme);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);

        float dp = activity.getResources().getDisplayMetrics().density;
        int pad = Math.round(10 * dp);

        LinearLayout root = new LinearLayout(activity);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(bgColor);

        LinearLayout header = new LinearLayout(activity);
        header.setOrientation(LinearLayout.VERTICAL);
        header.setPadding(pad, Math.round(6 * dp), pad, Math.round(6 * dp));
        header.setBackgroundColor(bgColor);

        LinearLayout topRow = new LinearLayout(activity);
        topRow.setOrientation(LinearLayout.HORIZONTAL);
        topRow.setGravity(Gravity.CENTER_VERTICAL);

        TextView title = new TextView(activity);
        title.setText("Telegram 授权下载");
        title.setTextSize(14);
        title.setSingleLine(true);
        title.setEllipsize(android.text.TextUtils.TruncateAt.END);
        title.setTextColor(titleColor);
        topRow.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        int btnPadH = Math.round(10 * dp);
        int btnPadV = Math.round(4 * dp);
        int btnMinH = Math.round(34 * dp);
        Button batchBtn = new Button(activity);
        batchBtn.setText("批量选择");
        batchBtn.setTextSize(12);
        batchBtn.setMinWidth(0);
        batchBtn.setMinimumWidth(0);
        batchBtn.setMinHeight(btnMinH);
        batchBtn.setMinimumHeight(btnMinH);
        batchBtn.setPadding(btnPadH, btnPadV, btnPadH, btnPadV);
        topRow.addView(batchBtn);

        Button cancelTransfer = new Button(activity);
        cancelTransfer.setText("取消");
        cancelTransfer.setTextSize(12);
        cancelTransfer.setMinWidth(0);
        cancelTransfer.setMinimumWidth(0);
        cancelTransfer.setMinHeight(btnMinH);
        cancelTransfer.setMinimumHeight(btnMinH);
        cancelTransfer.setPadding(btnPadH, btnPadV, btnPadH, btnPadV);
        cancelTransfer.setVisibility(View.GONE);
        topRow.addView(cancelTransfer);

        Button closeBtn = new Button(activity);
        closeBtn.setText("完成");
        closeBtn.setTextSize(12);
        closeBtn.setMinWidth(0);
        closeBtn.setMinimumWidth(0);
        closeBtn.setMinHeight(btnMinH);
        closeBtn.setMinimumHeight(btnMinH);
        closeBtn.setPadding(btnPadH, btnPadV, btnPadH, btnPadV);
        closeBtn.setOnClickListener(v -> dialog.dismiss());
        topRow.addView(closeBtn);

        TextView status = new TextView(activity);
        status.setText("登录成功后点「批量选择」或直接点消息里的下载，猫步会自动接管导入");
        status.setTextSize(12);
        status.setMaxLines(2);
        status.setEllipsize(android.text.TextUtils.TruncateAt.END);
        status.setTextColor(subColor);
        LinearLayout.LayoutParams statusLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        statusLp.topMargin = Math.round(3 * dp);

        header.addView(topRow, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        header.addView(status, statusLp);

        WebView web = new WebView(activity);
        boolean isolatedProfile = WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE);
        if (isolatedProfile) {
            WebViewCompat.setProfile(web, PROFILE);
        }
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        String defaultUa = settings.getUserAgentString();
        if (defaultUa != null && defaultUa.contains("; wv")) {
            settings.setUserAgentString(defaultUa.replace("; wv", ""));
        }
        CookieManager cookies = isolatedProfile
                ? WebViewCompat.getProfile(web).getCookieManager()
                : CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(web, false);

        TelegramWebBatch.Controller batch = new TelegramWebBatch.Controller(
                activity, web, status, cancelTransfer, batchBtn);
        batchBtn.setOnClickListener(v -> batch.openPicker());

        TelegramWebBridge.TransferSink sink = new TelegramWebBridge.TransferSink(
                activity, token, rawTarget, new TelegramWebBridge.Listener() {
                    @Override public void onProgress(String filename, long written, long expected) {
                        activity.runOnUiThread(() -> {
                            cancelTransfer.setVisibility(View.VISIBLE);
                            String progress = expected > 0
                                    ? String.format(Locale.ROOT, "%s · %s / %s (%.0f%%)",
                                            filename, humanBytes(written), humanBytes(expected),
                                            Math.min(100.0, written * 100.0 / expected))
                                    : String.format(Locale.ROOT, "%s · 已接收 %s", filename, humanBytes(written));
                            if (!batch.onProgress(filename, progress)) {
                                status.setText(progress);
                            }
                        });
                    }

                    @Override public void onSaved(String filename, long size) {
                        int total = savedCount.incrementAndGet();
                        lastSaved.set(filename);
                        activity.runOnUiThread(() -> {
                            if (!batch.onSaved(filename)) {
                                cancelTransfer.setVisibility(View.GONE);
                                status.setText("已导入下载列表：" + filename + "（" + humanBytes(size) + "），共 " + total + " 个");
                            }
                        });
                    }

                    @Override public void onError(String message) {
                        activity.runOnUiThread(() -> {
                            if (!batch.onError(message)) {
                                cancelTransfer.setVisibility(View.GONE);
                                status.setText(message);
                            }
                        });
                    }
                });

        cancelTransfer.setOnClickListener(v -> {
            sink.cancelActive();
            if (batch.isRunning()) {
                batch.stopQueue("已停止批量下载队列");
            } else {
                cancelTransfer.setVisibility(View.GONE);
                status.setText("已取消当前接收，可在网页中重新点击附件下载");
            }
        });

        web.addJavascriptInterface(sink, "MaobuTgWeb");
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String url = uri == null ? "" : uri.toString();
                if (TelegramWebBridge.isAllowedDownloadUrl(url)) {
                    dispatchCapture(view, url, "");
                    return true;
                }
                return !TelegramWebBridge.isAllowedNavigation(url);
            }

            @Override public void onPageFinished(WebView view, String url) {
                if (TelegramWebBridge.isAllowedNavigation(url)) {
                    view.evaluateJavascript(TelegramWebBridge.hookScript(token), null);
                    view.evaluateJavascript(TelegramWebBatch.batchScript(), null);
                }
            }
        });
        web.setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
            android.util.Log.i("MaobuTgWeb", "DownloadListener fired allowed=" + TelegramWebBridge.isAllowedDownloadUrl(url) + " len=" + contentLength);
            if (!TelegramWebBridge.isAllowedDownloadUrl(url)) {
                activity.runOnUiThread(() -> status.setText("已拦截非 Telegram 官方下载源"));
                return;
            }
            String guessed = URLUtil.guessFileName(url, contentDisposition, mimetype);
            dispatchCapture(web, url, guessed);
        });

        root.addView(header);
        root.addView(web, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        dialog.setContentView(root, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        dialog.setOnDismissListener(d -> {
            batch.dispose();
            if (activity instanceof MainActivity) {
                ((MainActivity) activity).untrackDialog(dialog);
            }
            cookies.flush();
            web.stopLoading();
            web.removeJavascriptInterface("MaobuTgWeb");
            sink.close();
            root.removeView(web);
            web.destroy();
            callback.onClosed(savedCount.get(), lastSaved.get());
        });

        if (activity instanceof MainActivity) {
            ((MainActivity) activity).trackDialog(dialog);
        }
        dialog.show();
        if (dialog.getWindow() != null) {
            dialog.getWindow().setBackgroundDrawable(new ColorDrawable(bgColor));
            dialog.getWindow().setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
            dialog.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        }
        LocalPage.applyDialogSafeInsets(activity, root);
        web.loadUrl(webUrl);
        return dialog;
    }

    private static void dispatchCapture(WebView web, String url, String filename) {
        String js = "window.__maobuCaptureDownload && window.__maobuCaptureDownload("
                + JSONObject.quote(url) + "," + JSONObject.quote(filename == null ? "" : filename) + ");";
        web.post(() -> web.evaluateJavascript(js, null));
    }

    private static String humanBytes(long bytes) {
        if (bytes < 1024) return bytes + " B";
        double kb = bytes / 1024.0;
        if (kb < 1024) return String.format(Locale.ROOT, "%.1f KB", kb);
        double mb = kb / 1024.0;
        if (mb < 1024) return String.format(Locale.ROOT, "%.1f MB", mb);
        return String.format(Locale.ROOT, "%.2f GB", mb / 1024.0);
    }
}
