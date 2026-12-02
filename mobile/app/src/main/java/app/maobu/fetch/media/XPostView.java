package app.maobu.fetch.media;

import android.app.Activity;
import android.app.Dialog;
import android.graphics.Bitmap;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Button;
import org.json.JSONObject;
import java.io.InputStream;
import java.net.URI;

/** A separate, bridge-free first-party browser. X handles login, preferences and confirmations. */
final class XPostView {
    interface Listener {
        void ready(PlatformMedia.Result result);
        void blocked(String reason);
        void cancelled();
    }

    private final Activity activity;
    private final URI page;
    private final boolean interactive;
    private final Listener listener;
    private final Handler main=new Handler(Looper.getMainLooper());
    private final Runnable timer=this::inspect;
    private WebView web;
    private ViewGroup parent;
    private Dialog dialog;
    private TextView origin, status;
    private String script;
    private long started, documentStarted;
    private int revision;
    private boolean closed, evaluating, documentError, pageFinished, loginRequested;
    private String last="";

    XPostView(Activity activity,URI page,boolean interactive,Listener listener) {
        this.activity=activity;this.page=page;this.interactive=interactive;this.listener=listener;
    }

    void start() {
        try(InputStream in=activity.getAssets().open("x-post.js")) {
            script=MediaResolver.text(in,64*1024)+"("+JSONObject.quote(XDirect.id(page))+")";
            web=new WebView(activity);
        } catch(Exception error) {
            listener.blocked("系统网页组件无法打开 X，请更新 Android System WebView 后重试");return;
        }
        WebSettings settings=web.getSettings();
        settings.setJavaScriptEnabled(true);settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web,false);
        web.setWebViewClient(new Browser());
        if(interactive) showOfficialPage();
        else {
            // Attach below the app for a normally sized, rendered document without covering the composer.
            parent=activity.findViewById(android.R.id.content);
            web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
            web.setFocusable(false);
            parent.addView(web,0,new ViewGroup.LayoutParams(-1,-1));
        }
        started=SystemClock.elapsedRealtime();
        web.loadUrl(page.toString());
        later(500);
    }

    private void showOfficialPage() {
        LinearLayout layout=new LinearLayout(activity);
        layout.setOrientation(LinearLayout.VERTICAL);parent=layout;
        int px=Math.round(12*activity.getResources().getDisplayMetrics().density);
        origin=new TextView(activity);origin.setText("x.com");origin.setTextSize(18);
        origin.setPadding(px,px,px,0);
        layout.addView(origin);
        status=new TextView(activity);
        status.setPadding(px,px/2,px,px/2);
        status.setText("正在猫步内打开 X 原帖…");
        layout.addView(status);
        layout.addView(web,new LinearLayout.LayoutParams(-1,0,1));
        LinearLayout controls=new LinearLayout(activity);
        layout.addView(controls,new LinearLayout.LayoutParams(-1,-2));
        addButton(controls,"登录 X",()->{
            loginRequested=true;
            web.loadUrl("https://x.com/i/flow/login?redirect_after_login="+android.net.Uri.encode(page.getRawPath()));
        });
        addButton(controls,"内容偏好",()->web.loadUrl("https://x.com/settings/content_you_see"));
        addButton(controls,"返回此帖",()->{
            if(!isTarget(web.getUrl()) || documentError || "slow".equals(last) || "noMedia".equals(last))
                web.loadUrl(page.toString());
            else inspect();
        });
        addButton(controls,"关闭",()->dialog.dismiss());
        // The content root must fill the window for the weighted WebView to receive a viewport,
        // including while the keyboard is visible on X's login or verification screen.
        dialog=new Dialog(activity);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        dialog.setContentView(layout,new ViewGroup.LayoutParams(-1,-1));
        dialog.setOnDismissListener(d-> {if(!closed){close();listener.cancelled();}});
        dialog.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        dialog.show();
        dialog.getWindow().setLayout(-1,-1);
        app.maobu.fetch.LocalPage.applyDialogSafeInsets(activity, layout);
    }

    private void addButton(LinearLayout bar,String title,Runnable action) {
        Button button=new Button(activity);
        button.setText(title);button.setAllCaps(false);button.setMinWidth(0);
        button.setPadding(0,button.getPaddingTop(),0,button.getPaddingBottom());
        button.setOnClickListener(v->action.run());
        bar.addView(button,new LinearLayout.LayoutParams(0,-2,1));
    }

    private boolean isTarget(String raw) {
        URI normalized=XDirect.canonical(MediaLinks.web(raw));
        return normalized!=null && XDirect.id(page).equals(XDirect.id(normalized));
    }

    private void later(long millis) {
        main.removeCallbacks(timer);
        if(!closed)main.postDelayed(timer,millis);
    }

    private void inspect() {
        if(closed)return;
        if(activity.isDestroyed() || activity.isFinishing()){close();return;}
        if(!interactive && SystemClock.elapsedRealtime()-started>18_000) {
            blocked(pageFinished ? "X 的公开预览没有提供媒体。请在猫步内打开 X 原帖并登录，按原帖提示显示或播放媒体后，猫步会自动继续。"
                    : "X 原帖加载超时。请检查手机能否连接 X，再在猫步内打开原帖。");return;
        }
        if(documentError) return;
        if(!isTarget(web.getUrl())) {
            URI current=MediaLinks.web(web.getUrl());
            if(interactive && loginRequested && current!=null && "x.com".equalsIgnoreCase(current.getHost())
                    && ("/home".equals(current.getPath()) || "/".equals(current.getPath()))) {
                loginRequested=false;web.loadUrl(page.toString());
            }
            later(650);return;
        }
        if(evaluating) {later(650);return;}
        int generation=revision;
        evaluating=true;
        web.evaluateJavascript(script,value->{
            evaluating=false;
            if(closed)return;
            if(revision!=generation || !isTarget(web.getUrl())) {later(200);return;}
            try {
                JSONObject data=new JSONObject(value==null?"{}":value);
                String state=data.optString("state","waiting");
                if("ready".equals(state)) {
                    PlatformMedia.Result result=TweetMedia.visiblePost(data,XDirect.id(page),page.toString());
                    if(!result.formats.isEmpty()) {close();listener.ready(result);return;}
                }
                String reason=message(state);
                if(!reason.isEmpty() && !interactive){blocked(reason);return;}
                if(interactive) {
                    if(reason.isEmpty()) {
                        boolean slow=SystemClock.elapsedRealtime()-documentStarted>12_000;
                        state=pageFinished?(slow?"noMedia":"reading"):(slow?"slow":"loading");
                        reason=message(state);
                    }
                    if(!last.equals(state)) {last=state;status.setText(reason);}
                }
            } catch(Exception malformed) { /* A redirect may replace the document during evaluation. */ }
            later(interactive?850:500);
        });
    }

    static String message(String state) {
        switch(state) {
            case "login":return "请在猫步内的 X 官方页登录。手机上 X 应用的登录状态独立。登录后返回原帖，猫步会自动继续。";
            case "confirm":return "请在猫步里的 X 原帖点“显示”，或打开 X 的“内容偏好”。原帖显示媒体后会自动继续。";
            case "age":return "X 要求先确认账号年龄。请在猫步里的 X 官方页登录，按原帖提示完成确认，媒体显示后会自动继续。";
            case "unavailable":return "X 表示此帖已删除或当前账号无权查看，请在官方页面核对。";
            case "error":return "X 未能加载这条帖子。请在官方页面重试，或检查网络后重新解析。";
            case "loading":return "正在连接 X 原帖…";
            case "slow":return "X 原帖加载较慢。请检查网络，点“返回此帖”重新加载。";
            case "reading":return "原帖已打开，正在查找媒体。可播放视频或点开图片。";
            case "noMedia":return "原帖已打开，尚未识别到媒体。请点“登录 X”，返回原帖后显示图片或播放视频。";
            default:return "";
        }
    }

    private void blocked(String why) {
        if(interactive && status!=null) {last="error";documentError=true;status.setText(why);return;}
        close();listener.blocked(why);
    }

    private final class Browser extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest request) {
            URI url=MediaLinks.web(request.getUrl().toString());
            if(url==null || !"https".equalsIgnoreCase(url.getScheme())) return true;
            if(!request.isForMainFrame()) return false;
            // The optional interactive view may follow X's HTTPS federated sign-in page.
            return !interactive && !MediaLinks.domain(url,"x.com") && !MediaLinks.domain(url,"twitter.com");
        }
        @Override public void onPageStarted(WebView v,String url,Bitmap icon) {
            if(closed)return;
            revision++;documentError=false;pageFinished=false;documentStarted=SystemClock.elapsedRealtime();last="";
            URI site=MediaLinks.web(url);
            if(interactive && site!=null) {
                origin.setText(site.getHost());
                if(isTarget(url)) status.setText(message("loading"));
                else if(site.getPath().startsWith("/settings/")) status.setText("请在 X 设置中调整内容偏好，然后点“返回此帖”。");
                else status.setText("请在当前官方页面完成登录或确认。完成后可点“返回此帖”。");
            }
            if(!interactive && site!=null && MediaLinks.domain(site,"x.com") && site.getPath().matches("^/(?:i/flow/login|login)(?:/.*)?$")) {
                blocked(message("login"));
            }
        }
        @Override public void onPageFinished(WebView v,String url) {
            if(!closed && url!=null && url.equals(v.getUrl())) pageFinished=true;
            later(50);
        }
        @Override public void onReceivedError(WebView v,WebResourceRequest request,WebResourceError e) {
            if(!closed && request.isForMainFrame()) blocked(interactive ? "连接 X 失败。请检查网络，然后点“返回此帖”重试。"
                    : "无法连接 X 官方页面。请检查手机网络，再在猫步内打开 X 原帖。");
        }
        @Override public void onReceivedHttpError(WebView v,WebResourceRequest request,WebResourceResponse response) {
            if(!closed && request.isForMainFrame() && response.getStatusCode()>=400) {
                int code=response.getStatusCode();
                blocked("X 官方页面返回 HTTP "+code+"。请核对原帖、账号访问权限或网络后重试。");
            }
        }
    }

    void close() {
        if(closed)return;
        closed=true;main.removeCallbacks(timer);
        if(dialog!=null && dialog.isShowing())dialog.dismiss();
        if(web!=null) {
            web.stopLoading();web.setWebViewClient(new WebViewClient());
            if(parent!=null)parent.removeView(web);
            web.destroy();web=null;
        }
    }
}
