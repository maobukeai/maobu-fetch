package app.maobu.fetch.media;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.res.Resources;
import android.graphics.Bitmap;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.URLUtil;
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
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.InputStream;
import java.net.URI;
import java.util.ArrayList;
import java.util.List;

/** The external page is deliberately hosted in its own WebView without a JavaScript interface. */
final class SourcePage {
    private final Activity activity;
    private final Resources strings;
    private final URI source;
    private final MediaResolver.Listener listener;
    private final List<MediaChoice> current = new ArrayList<>();
    private final PlaybackRequests requests = new PlaybackRequests();
    private WebView web;
    private AlertDialog dialog;
    private TextView status;
    private String script;
    private String expectedWork;
    private int revision;
    private boolean selected;
    private boolean closed;
    private boolean documentFailed;
    private String embedUrl;

    SourcePage(Activity activity, URI source, MediaResolver.Listener listener) {
        this.activity = activity;
        this.strings = AndroidUiLanguage.resources(activity);
        this.source = source;
        this.listener = listener;
    }

    void show() {
        boolean douyin = MediaLinks.domain(source, "douyin.com") || MediaLinks.domain(source, "iesdouyin.com");
        expectedWork = douyin ? MediaLinks.id(source) : "";
        try (InputStream input = activity.getAssets().open("media-probe.js")) {
            script = MediaResolver.text(input, 65536);
        } catch (Exception error) {
            new AlertDialog.Builder(activity).setMessage(strings.getString(R.string.web_source_missing_component))
                .setPositiveButton(strings.getString(R.string.web_close), (d,w) -> listener.onCancel())
                .setOnCancelListener(d -> listener.onCancel()).show();
            return;
        }
        web = new WebView(activity);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new Browser());
        web.setDownloadListener((url, agent, disposition, mime, bytes) -> offerFile(url, disposition, mime));
        LinearLayout layout = new LinearLayout(activity);
        layout.setOrientation(LinearLayout.VERTICAL);
        status = new TextView(activity);
        int pad = Math.round(14 * activity.getResources().getDisplayMetrics().density);
        status.setPadding(pad, pad / 2, pad, pad / 2);
        status.setAccessibilityLiveRegion(TextView.ACCESSIBILITY_LIVE_REGION_POLITE);
        status.setText(strings.getString(R.string.web_source_opening));
        layout.addView(status);
        int height = activity.getResources().getDisplayMetrics().heightPixels;
        layout.addView(web, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, (int)(height * .48)));
        embedUrl = douyin && !expectedWork.isEmpty() && !MediaLinks.gallery(source)
            ? "https://open.douyin.com/player/video?vid=" + expectedWork : "";
        dialog = new AlertDialog.Builder(activity).setTitle(strings.getString(douyin ? R.string.web_source_douyin : R.string.web_source_title))
            .setView(layout).setPositiveButton(strings.getString(R.string.web_source_read), null)
            .setNegativeButton(strings.getString(R.string.web_cancel), null)
            .setNeutralButton(strings.getString(R.string.web_source_open_original), null).create();
        dialog.setOnDismissListener(d -> {
            closed = true;
            web.stopLoading();
            layout.removeView(web);
            web.destroy();
            if (!selected) listener.onCancel();
        });
        dialog.show();
        dialog.getButton(-3).setOnClickListener(v -> web.loadUrl(source.toString()));
        dialog.getButton(-1).setOnClickListener(v -> probe(true));
        web.loadUrl(embedUrl.isEmpty() ? source.toString() : embedUrl);
    }

    private final class Browser extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return MediaLinks.web(request.getUrl().toString()) == null;
        }

        @Override public void onPageStarted(WebView view, String url, Bitmap icon) {
            if (closed) return;
            revision++;
            documentFailed = false;
            requests.reset(url);
            current.clear();
            URI location = MediaLinks.web(url);
            dialog.setTitle(location == null ? strings.getString(R.string.web_source_title) : location.getHost());
            status.setText(strings.getString(R.string.web_loading));
            dialog.getButton(-1).setText(strings.getString(R.string.web_source_read));
        }

        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            requests.observe(request);
            return null;
        }

        @Override public void onPageFinished(WebView view, String url) {
            if (closed || documentFailed) return;
            URI page = MediaLinks.web(url);
            if (MediaLinks.domain(source, "t.co") && (MediaLinks.domain(page, "x.com") || MediaLinks.domain(page, "twitter.com"))
                    && !MediaLinks.id(page).isEmpty()) {
                selected = true;
                dialog.dismiss();
                MediaResolver.open(activity, url, listener);
                return;
            }
            // Short links can land on the mobile homepage or on an app-opening interstitial.
            // Once the redirect identifies the work, use its official single-video player.
            if (MediaLinks.domain(source, "douyin.com") && expectedWork.isEmpty()
                    && (MediaLinks.domain(page, "douyin.com") || MediaLinks.domain(page, "iesdouyin.com"))
                    && !MediaLinks.id(page).isEmpty()) {
                expectedWork = MediaLinks.id(page);
                if (!MediaLinks.gallery(page)) {
                    embedUrl = "https://open.douyin.com/player/video?vid=" + expectedWork;
                    web.loadUrl(embedUrl);
                    return;
                }
            }
            status.setText(strings.getString(R.string.web_source_ready));
            int loaded = revision;
            for (long delay : new long[]{500, 2000, 5000, 10000}) {
                web.postDelayed(() -> { if (!closed && loaded == revision && current.isEmpty()) probe(false); }, delay);
            }
        }

        @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!closed && request.isForMainFrame()) {
                documentFailed = true;
                status.setText(strings.getString(R.string.web_source_network_failed));
            }
        }

        @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (!closed && request.isForMainFrame()) {
                documentFailed = true;
                status.setText(strings.getString(R.string.web_source_http_failed, response.getStatusCode()));
            }
        }
    }

    private void offerFile(String url, String disposition, String mime) {
        if (closed || MediaLinks.web(url) == null) return;
        String name = URLUtil.guessFileName(url, disposition, mime);
        String referer = web.getUrl(), ua = web.getSettings().getUserAgentString();
        new AlertDialog.Builder(activity).setTitle(strings.getString(R.string.web_source_confirm_download)).setMessage(name)
            .setPositiveButton(strings.getString(R.string.web_download), (d,w) -> {
                if (closed) return;
                selected = true;
                dialog.dismiss();
                String type = mime == null ? "" : mime.toLowerCase(java.util.Locale.ROOT);
                String path = MediaLinks.web(url).getPath().toLowerCase(java.util.Locale.ROOT);
                String kind = type.contains("mpegurl") || path.endsWith(".m3u8") ? "hls"
                    : type.contains("dash+xml") || path.endsWith(".mpd") ? "dash" : "http";
                listener.onMedia(url, name, MediaLinks.referer(referer,url), ua, kind);
            }).setNegativeButton(strings.getString(R.string.web_back), null).show();
    }

    private void probe(boolean pick) {
        if (selected || closed) return;
        int loaded = revision;
        String referer = web.getUrl(), ua = web.getSettings().getUserAgentString();
        web.evaluateJavascript(script.replace("__MAOBU_ID__", expectedWork), raw -> {
            if (selected || closed || loaded != revision) return;
            current.clear();
            try {
                JSONObject data = new JSONObject(raw);
                if (data.optBoolean("protectedMedia")) {
                    status.setText(strings.getString(R.string.web_source_drm));
                    return;
                }
                String title = data.optString("title");
                if (title.isEmpty()) title = expectedWork.isEmpty() ? "网页媒体" : "作品 " + expectedWork;
                JSONArray items = data.getJSONArray("items");
                for (int i = 0; i < items.length(); i++) {
                    JSONObject item = items.getJSONObject(i);
                    String label = item.getString("label");
                    int ordinal = items.length() > 1 ? i + 1 : 0;
                    String filename = MediaLinks.filename(title, ordinal, item.getString("ext"));
                    MediaChoice.add(current, item.getString("url"), filename, label, item.optString("kind", "http"), item.optString("audioUrl"));
                }
                if (data.optBoolean("mediaSource")) requests.append(current,title);
            } catch (Exception failure) {
                if (pick) status.setText(strings.getString(R.string.web_source_probe_failed));
                return;
            }
            if (current.isEmpty()) {
                if (pick) new AlertDialog.Builder(activity).setTitle(strings.getString(R.string.web_source_no_media))
                    .setMessage(strings.getString(R.string.web_source_no_media_hint))
                    .setNegativeButton(strings.getString(R.string.web_source_continue), null)
                    .setPositiveButton(strings.getString(R.string.web_source_enhanced), (d,w) -> {
                        selected = true;
                        dialog.dismiss();
                        listener.onEnhanced(source.toString());
                    }).show();
                return;
            }
            String label = current.get(0).label;
            status.setText(current.size() > 1
                    ? strings.getString(R.string.web_source_many_available, label, current.size())
                    : strings.getString(R.string.web_source_one_available, label));
            dialog.getButton(-1).setText(strings.getString(R.string.web_download));
            if (!pick) return;
            List<MediaChoice> choices = new ArrayList<>(current);
            selected = true;
            dialog.dismiss();
            if (choices.size() == 1) {
                MediaChoice item = choices.get(0);
                item.select(listener, referer, ua);
            } else MediaResolver.choose(activity, choices, referer, ua, listener);
        });
    }
}
