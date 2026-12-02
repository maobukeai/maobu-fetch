package app.maobu.fetch.media;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.res.Resources;
import android.graphics.Bitmap;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.TextView;
import app.maobu.fetch.AndroidUiLanguage;
import app.maobu.fetch.R;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.util.function.Consumer;
import org.json.JSONObject;

/** Reads file links only after a user requests them from the current isolated document. */
public final class WebpageLinkPicker {
    private final Activity activity;
    private final Resources strings;
    private final URI source;
    private final String script;
    private final Consumer<JSONObject> result;
    private WebView web;
    private TextView status;
    private AlertDialog dialog;
    private int revision;
    private boolean finished;
    private boolean failed;
    private boolean delivered;
    private boolean closed;

    private WebpageLinkPicker(Activity activity, URI source, String script, Consumer<JSONObject> result) {
        this.activity = activity;
        this.strings = AndroidUiLanguage.resources(activity);
        this.source = source;
        this.script = script;
        this.result = result;
    }

    public static AlertDialog open(Activity activity, String url, Consumer<JSONObject> result) throws Exception {
        URI page = WebpageFileLinks.page(url);
        if (page == null) throw new IOException("请输入可读取文件链接的 HTTP(S) 网页地址");
        try (InputStream input = activity.getAssets().open("web-download-links.js")) {
            return new WebpageLinkPicker(activity, page, MediaResolver.text(input, 65536), result).show();
        } catch (IOException missing) {
            throw new IOException("无法读取网页链接组件，请重新安装应用");
        }
    }

    private AlertDialog show() {
        web = new WebView(activity);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new Browser());

        LinearLayout layout = new LinearLayout(activity);
        layout.setOrientation(LinearLayout.VERTICAL);
        status = new TextView(activity);
        int pad = Math.round(16 * activity.getResources().getDisplayMetrics().density);
        status.setPadding(pad, pad / 2, pad, pad / 2);
        status.setAccessibilityLiveRegion(TextView.ACCESSIBILITY_LIVE_REGION_POLITE);
        layout.addView(status);
        int height = activity.getResources().getDisplayMetrics().heightPixels;
        layout.addView(web, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, (int)(height * 0.50)));

        dialog = new AlertDialog.Builder(activity).setTitle(strings.getString(R.string.web_picker_title)).setView(layout)
                .setPositiveButton(strings.getString(R.string.web_picker_read), null)
                .setNegativeButton(strings.getString(R.string.web_cancel), null)
                .setNeutralButton(strings.getString(R.string.web_picker_reopen), null).create();
        dialog.setOnDismissListener(ignored -> {
            closed = true;
            web.stopLoading();
            layout.removeView(web);
            web.destroy();
            if (!delivered) result.accept(null);
        });
        dialog.show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(button -> collect());
        dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener(button -> load());
        load();
        return dialog;
    }

    private void load() {
        revision++;
        finished = false;
        failed = false;
        status.setText(strings.getString(R.string.web_picker_opening));
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(false);
        web.loadUrl(source.toString());
    }

    private void collect() {
        if (closed || !finished || failed || WebpageFileLinks.page(web.getUrl()) == null) return;
        int document = revision;
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(false);
        web.evaluateJavascript(script, raw -> {
            if (closed || failed || document != revision) return;
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(true);
            try {
                JSONObject selection = WebpageFileLinks.read(raw);
                if (selection.optBoolean("blocked")) {
                    status.setText(strings.getString(R.string.web_picker_protected));
                } else if (selection.getJSONArray("links").length() == 0) {
                    status.setText(strings.getString(R.string.web_picker_no_links));
                } else {
                    delivered = true;
                    dialog.dismiss();
                    result.accept(selection);
                }
            } catch (Exception unavailable) {
                status.setText(strings.getString(R.string.web_picker_read_failed));
            }
        });
    }

    private final class Browser extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return WebpageFileLinks.page(request.getUrl().toString()) == null;
        }

        @Override public void onPageStarted(WebView view, String url, Bitmap icon) {
            if (closed) return;
            revision++;
            finished = false;
            failed = WebpageFileLinks.page(url) == null;
            if (failed) view.stopLoading();
            status.setText(strings.getString(failed ? R.string.web_picker_invalid_page : R.string.web_loading));
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(false);
        }

        @Override public void onPageFinished(WebView view, String url) {
            displayDocument(view, url);
        }

        @Override public void onPageCommitVisible(WebView view, String url) {
            displayDocument(view, url);
        }

        private void displayDocument(WebView view, String url) {
            if (closed || failed || !url.equals(view.getUrl())) return;
            finished = true;
            URI page = WebpageFileLinks.page(url);
            if (page != null) {
                status.setText(strings.getString(R.string.web_picker_loaded, page.getHost()));
                dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(true);
            }
        }

        @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) failure(strings.getString(R.string.web_picker_network_failed));
        }

        @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (request.isForMainFrame()) failure(strings.getString(R.string.web_picker_http_failed, response.getStatusCode()));
        }

        private void failure(String summary) {
            if (closed) return;
            failed = true;
            status.setText(summary);
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(false);
        }
    }
}
