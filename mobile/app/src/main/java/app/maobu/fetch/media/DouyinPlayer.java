package app.maobu.fetch.media;

import android.app.Activity;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** Isolated, silent official player. No bridge, navigation dialog, or page-supplied app commands. */
final class DouyinPlayer {
    private final Activity activity;
    private final DouyinDirect owner;
    private final String page, id, script;
    private final boolean gallery,account;
    private final Handler main = new Handler(Looper.getMainLooper());
    private WebView web;
    private long stageStart;
    private boolean second;
    private PlatformMedia.Result fallback;

    static boolean supportsGuest() {return WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE);}

    static String firstPage(String id, boolean gallery, boolean account) {
        return account ? workPage(id,gallery) : "https://open.douyin.com/player/video?vid=" + id;
    }

    static String isolatedPage(String id,boolean gallery) {
        return gallery ? workPage(id,true) : firstPage(id,false,false);
    }

    private static String workPage(String id,boolean gallery) {
        return "https://www.douyin.com/" + (gallery ? "note/" : "video/") + id;
    }

    static String script(Context context,String id,boolean gallery) throws Exception {
        try (InputStream in = context.getAssets().open("douyin-work.js")) {
            return MediaResolver.text(in,65536).replace("__MAOBU_ID__",id)
                    .replace("__MAOBU_GALLERY__", gallery ? "yes" : "no");
        }
    }

    static boolean isolatedComplete(JSONObject data,boolean gallery,long elapsed) {
        if(data.optBoolean("drm") || data.optBoolean("denied") || data.optBoolean("access"))return true;
        JSONArray items=data.optJSONArray("items");
        return items!=null && items.length()>0 && (data.optBoolean("structured") || !gallery && elapsed>=6000);
    }

    DouyinPlayer(Activity activity, String page, String id, boolean gallery, DouyinDirect owner,boolean account) throws Exception {
        this.activity = activity;
        this.owner = owner;
        this.page = page;
        this.id = id;
        this.gallery = gallery;
        this.account=account;
        script = script(activity,id,gallery);
    }

    void start() {
        web = new WebView(activity);
        if(!account) WebViewCompat.setProfile(web,"maobu_douyin_guest");
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web,false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !DouyinDirect.official(MediaLinks.web(request.getUrl().toString()));
            }
        });
        FrameLayout root = activity.findViewById(android.R.id.content);
        web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        web.setFocusable(false);
        web.setFocusableInTouchMode(false);
        web.setAlpha(0f);
        web.setTranslationX(-activity.getResources().getDisplayMetrics().widthPixels * 2f);
        root.addView(web, 0, new FrameLayout.LayoutParams(480, 640));
        // The authorized session belongs to the work page; host-only and path-specific cookies cannot serve the embed.
        navigate(firstPage(id, gallery, account));
    }

    private void navigate(String url) {
        stageStart = SystemClock.uptimeMillis();
        web.loadUrl(url);
        main.postDelayed(this::probe, 350);
    }

    private void probe() {
        if (web == null) return;
        String url = web.getUrl();
        if (url != null && !DouyinDirect.official(MediaLinks.web(url))) { owner.access(page); return; }
        web.evaluateJavascript(script, raw -> {
            if (web == null) return;
            try {
                JSONObject data = new JSONObject(raw);
                if (data.optBoolean("drm")) { owner.fail("这部抖音作品受 DRM 保护，无法下载"); return; }
                if (data.optBoolean("denied")) { owner.fail("作者已关闭这部抖音作品的下载权限"); return; }
                if (data.optBoolean("access")) {owner.access(page);return;}
                PlatformMedia.Result current = formats(page,id,data,url,false);
                if (!current.formats.isEmpty()) {
                    if (data.optBoolean("structured")) { owner.success(current); return; }
                    if (fallback == null || current.formats.get(0).height > fallback.formats.get(0).height) fallback = current;
                }
            } catch (Exception ignored) { /* The WebView may still be replacing its document. */ }
            long elapsed = SystemClock.uptimeMillis() - stageStart;
            if (fallback != null && elapsed >= 6000) { owner.success(fallback); return; }
            if (elapsed < (second ? 9000 : 13000)) { main.postDelayed(this::probe, 550); return; }
            if (!second) {
                second = true;
                navigate("https://www.iesdouyin.com/share/" + (gallery ? "note/" : "video/") + id + "/");
            } else owner.fail("抖音未返回可下载的作品，请在原站检查链接是否仍然有效");
        });
    }

    static PlatformMedia.Result formats(String page,String id,JSONObject data,String referer,boolean isolated) throws Exception {
        List<PlatformMedia.Format> result = new ArrayList<>();
        String title = data.optString("title", "").trim();
        if (title.isEmpty()) title = "抖音作品 " + id;
        JSONArray items = data.optJSONArray("items");
        for (int i = 0; items != null && i < items.length() && i < 300; i++) {
            JSONObject item = items.getJSONObject(i);
            String target = item.optString("url");
            boolean image = item.optString("kind").equals("image");
            String ext = item.optString("ext");
            boolean validUrl=isolated?DouyinGuestSession.publicMedia(target):MediaLinks.web(target)!=null && target.length()<=16384;
            if(!validUrl || !ext.matches("mp4|jpg|jpeg|png|avif|webp")){
                if(isolated && image){result.clear();break;}
                continue;
            }
            int index = image ? item.optInt("index",i+1) : 0;
            PlatformMedia.Format f = new PlatformMedia.Format(item.optString("label"),
                MediaLinks.filename(title,index,ext), target, "", image ? "image" : "http",
                item.optInt("height"), item.optLong("bitrate"));
            if (image) f.withGroup("image-" + index);
            result.add(f.withReferer(MediaLinks.referer(referer == null ? page : referer, target)));
        }
        return new PlatformMedia.Result(page, title, result, Collections.emptyList());
    }

    void close() {
        main.removeCallbacksAndMessages(null);
        if (web == null) return;
        WebView old = web;
        web = null;
        old.stopLoading();
        old.onPause();
        if (old.getParent() instanceof ViewGroup) ((ViewGroup)old.getParent()).removeView(old);
        old.destroy();
    }
}
