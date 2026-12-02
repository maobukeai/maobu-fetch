package app.maobu.fetch.media;

import android.app.Activity;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.InputStream;
import java.net.URI;
import java.util.function.Consumer;
import org.json.JSONObject;

/** Reads only the current work's photos from Kuaishou's own page. */
public final class KuaishouAtlasView implements PlatformMedia.Cancel {
    private final Handler main=new Handler(Looper.getMainLooper());
    private final Consumer<JSONObject> callback;
    private final FrameLayout root;
    private final String script;
    private final long deadline=SystemClock.uptimeMillis()+16_000;
    private WebView web;

    private KuaishouAtlasView(Activity activity,URI source,Consumer<JSONObject> callback)
            throws Exception {
        this.callback=callback;
        root=activity.findViewById(android.R.id.content);
        try (InputStream input=activity.getAssets().open("kuaishou-atlas.js")) {
            script=MediaResolver.text(input,65536).replace("__MAOBU_ATLAS_ID__",KuaishouPage.workId(source));
        }
    }

    private void start(Activity activity,URI source,boolean account) {
        web=new WebView(activity);
        if(!account) WebViewCompat.setProfile(web,"maobu_kuaishou_guest");
        WebSettings settings=web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web,false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request) {
                return request.isForMainFrame()
                        && !KuaishouPage.allowed(MediaLinks.web(request.getUrl().toString()),!account);
            }
        });
        web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        web.setFocusable(false);
        web.setAlpha(0f);
        root.addView(web,0,new FrameLayout.LayoutParams(480,640));
        web.loadUrl(source.toString());
        main.postDelayed(this::probe,400);
    }

    public static PlatformMedia.Cancel open(Activity activity,String page,boolean account,Consumer<JSONObject> callback) {
        URI source=MediaLinks.web(page);
        if(KuaishouPage.allowed(source,true)) {
            boolean useAccount=account && !KuaishouPage.shareAlias(source.getHost());
            if(!useAccount && !WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE))
                return AnonymousPostReader.start(activity,"kuaishou",page,KuaishouPage.workId(source),callback);
            KuaishouAtlasView reader=null;
            try {
                reader=new KuaishouAtlasView(activity,source,callback);
                reader.start(activity,source,useAccount);
                return reader;
            } catch(Exception error) {
                if(reader!=null) reader.cancel();
            }
        }
        callback.accept(null);
        return ()->{};
    }

    private void probe() {
        if(web==null) return;
        if(SystemClock.uptimeMillis()>=deadline) {finish(null);return;}
        web.evaluateJavascript(script,raw->{
            if(web==null) return;
            try {
                JSONObject result=new JSONObject(raw);
                if(result.optBoolean("done")) {finish(result);return;}
            } catch(Exception e) { /* The page can be between navigations. */ }
            main.postDelayed(this::probe,400);
        });
    }

    private void finish(JSONObject result) {
        cancel();
        callback.accept(result);
    }

    @Override public void cancel() {
        if(web==null) return;
        web.stopLoading();
        root.removeView(web);
        web.destroy();
        web=null;
    }
}
