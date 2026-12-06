package app.maobu.fetch;

import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import app.maobu.fetch.media.PlatformMedia;
import app.maobu.fetch.media.AnonymousPostReader;
import app.maobu.fetch.media.PublicPostFormats;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Future;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONObject;

/** Samples only the visible outcome of the exact first-party player. Network verification uses the shared parser. */
final class XiguaPlayer implements PlatformMedia.Cancel {
    private static final Pattern PAGE=Pattern.compile("^/(?:video/|group/|i)?(\\d{15,22})/?$");
    private final Handler main=new Handler(Looper.getMainLooper());
    private final MainActivity activity;
    private final String page;
    private final boolean account;
    private final PlatformMedia.Callback callback;
    private final Runnable fallback;
    private WebView web;
    private String script;
    private long deadline;
    private Future<?> transfer;
    private PlatformMedia.Cancel legacy;
    private boolean closed;

    XiguaPlayer(MainActivity activity,String page,boolean account,PlatformMedia.Callback callback,Runnable fallback){
        this.activity=activity;this.page=page;this.account=account;this.callback=callback;this.fallback=fallback;
    }
    private static boolean official(URI u){
        if(u==null||u.getUserInfo()!=null||u.getHost()==null) return false;
        String h=u.getHost().toLowerCase(java.util.Locale.ROOT);
        boolean https="https".equalsIgnoreCase(u.getScheme())&&(u.getPort()==-1||u.getPort()==443);
        boolean httpShort="http".equalsIgnoreCase(u.getScheme())&&(u.getPort()==-1||u.getPort()==80)&&"v.ixigua.com".equals(h);
        if(!https&&!httpShort) return false;
        return "ixigua.com".equals(h)||"www.ixigua.com".equals(h)||"m.ixigua.com".equals(h)||"v.ixigua.com".equals(h);
    }
    void start(){
        try{
            URI uri=URI.create(page);
            if(!official(uri)) {fallback.run();return;}
            Matcher path=PAGE.matcher(uri.getPath());
            String id=path.matches()?path.group(1):"";
            String hostLower=uri.getHost().toLowerCase(java.util.Locale.ROOT);
            if(id.isEmpty() && !("v.ixigua.com".equals(hostLower) && uri.getPath().matches("/[A-Za-z0-9_-]{2,48}/?"))) {fallback.run();return;}
            String source=id.isEmpty()?("https://"+hostLower+uri.getRawPath()):"https://m.ixigua.com/video/"+id;
            if(!account && !WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)){
                legacy=AnonymousPostReader.start(activity,"xigua",source,id,data->{
                    if(!closed){if(data==null)fallback.run();else verify(data);}
                });
                return;
            }
            try(InputStream in=activity.getAssets().open("xigua-post.js");ByteArrayOutputStream out=new ByteArrayOutputStream()){
                byte[] bytes=new byte[4096];int n;
                while((n=in.read(bytes))!=-1) out.write(bytes,0,n);
                script=new String(out.toByteArray(),StandardCharsets.UTF_8).replace("__MAOBU_ID__",id);
            }
            web=new WebView(activity);
            if(!account) WebViewCompat.setProfile(web,"maobu_xigua_guest");
            WebSettings settings=web.getSettings();
            settings.setJavaScriptEnabled(true);settings.setDomStorageEnabled(true);
            settings.setAllowContentAccess(false);settings.setAllowFileAccess(false);
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            settings.setMediaPlaybackRequiresUserGesture(false);
            CookieManager.getInstance().setAcceptThirdPartyCookies(web,false);
            web.setWebViewClient(new WebViewClient(){
                @Override public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest request){
                    try{return !official(URI.create(request.getUrl().toString()));}catch(RuntimeException e){return true;}
                }
            });
            FrameLayout root=activity.findViewById(android.R.id.content);
            web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
            web.setFocusable(false);web.setAlpha(0f);web.setTranslationX(-activity.getResources().getDisplayMetrics().widthPixels*2f);
            root.addView(web,0,new FrameLayout.LayoutParams(480,640));
            deadline=SystemClock.uptimeMillis()+18000;
            web.loadUrl(source);
            main.postDelayed(this::sample,350);
        }catch(Exception e){disposeWeb();fallback.run();}
    }
    private void sample(){
        if(closed||web==null)return;
        if(SystemClock.uptimeMillis()>deadline){disposeWeb();fallback.run();return;}
        web.evaluateJavascript(script,raw->{
            if(closed||web==null)return;
            try {
                JSONObject data=new JSONObject(raw);
                if(data.optBoolean("done")){disposeWeb();verify(data);return;}
            } catch(Exception ignored){ /* An unfinished navigation has no player document yet. */ }
            main.postDelayed(this::sample,420);
        });
    }
    private void verify(JSONObject item){
        transfer=activity.io.submit(()->{
            try{
                Object raw=NativeEngine.run("xigua_player_verify",NativeEngine.args("url",page,"item",item));
                activity.runOnUiThread(()->{
                    if(closed)return;
                    if(raw instanceof JSONObject)callback.success(PublicPostFormats.result((JSONObject)raw));else fallback.run();
                });
            }catch(Exception error){
                activity.runOnUiThread(()->{
                    if(closed)return;
                    String message=error.getMessage();
                    if(message!=null && message.startsWith("MEDIA_ACCESS_REQUIRED:"))callback.access(page,"西瓜视频未返回完整作品，请在官方原帖确认访问权限");
                    else if(message!=null && message.startsWith("MEDIA_DRM_PROTECTED:"))callback.failure("该作品受 DRM 保护，请使用平台授权的离线功能");
                    else if("西瓜视频作者已关闭该作品的下载权限".equals(message))callback.failure(message);
                    else fallback.run();
                });
            }
        });
    }
    private void disposeWeb(){
        main.removeCallbacksAndMessages(null);
        if(web==null)return;
        WebView current=web;web=null;current.stopLoading();
        if(current.getParent() instanceof ViewGroup)((ViewGroup)current.getParent()).removeView(current);
        current.destroy();
    }
    public void cancel(){closed=true;disposeWeb();if(legacy!=null)legacy.cancel();if(transfer!=null)transfer.cancel(true);}
}
