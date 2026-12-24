package app.maobu.fetch.media;

import android.app.Presentation;
import android.content.Context;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.os.Handler;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.net.URI;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/** An app-owned rendering surface for the official mobile page inside the guest process. */
final class PublicReaderDisplay implements AutoCloseable {
    private static final Set<String> XIGUA=new HashSet<>(Arrays.asList("m.ixigua.com","ixigua.com","www.ixigua.com","v.ixigua.com"));
    private ImageReader pixels;
    private VirtualDisplay display;
    private Presentation presentation;
    WebView web;
    static boolean allowed(String site,String page){
        try {
            URI u=URI.create(page);
            if("rednote".equals(site))return RedNotePage.allowed(u);
            if("kuaishou".equals(site))return KuaishouPage.allowed(u,true);
            return "https".equals(u.getScheme()) && u.getUserInfo()==null && (u.getPort()==-1||u.getPort()==443)
                    && "xigua".equals(site)&&XIGUA.contains(u.getHost());
        }catch(RuntimeException e){return false;}
    }
    static boolean startAllowed(String site,String page,String expected){
        if("douyin".equals(site))return douyinWork(MediaLinks.web(page),expected);
        if(!allowed(site,page))return false;
        URI u=URI.create(page);
        if("rednote".equals(site))return !expected.isEmpty() && expected.equals(RedNotePage.postId(u));
        String path=u.getPath();
        if("xigua".equals(site))return expected.isEmpty()
                ? "v.ixigua.com".equals(u.getHost())&&path.matches("/[A-Za-z0-9]{2,48}/?")
                : "m.ixigua.com".equals(u.getHost())&&path.equals("/video/"+expected);
        if("captcha.zt.kuaishou.com".equals(u.getHost()))return false;
        if(!expected.isEmpty())return expected.equals(KuaishouPage.workId(u));
        return u.getRawPath().matches("/f/[A-Za-z0-9_-]{1,128}/?") ||
                "v.kuaishou.com".equals(u.getHost())&&u.getRawPath().matches("/[A-Za-z0-9_-]{1,128}/?");
    }
    private static boolean douyinWork(URI url,String id){
        if(url==null || !id.matches("[0-9]{1,22}") || !"https".equals(url.getScheme())
                || url.getRawFragment()!=null || (url.getPort()!=-1 && url.getPort()!=443))return false;
        String host=url.getHost(),path=url.getRawPath();
        if(host==null || path==null)return false;
        if("open.douyin.com".equals(host)) {
            if(!"/player/video".equals(path))return false;
            String query=url.getRawQuery();
            if(query==null || query.isEmpty())return false;
            int vidMatches=0;
            for(String part:query.split("&")) {
                if(part.startsWith("vid=")) {
                    if(!("vid="+id).equals(part))return false;
                    vidMatches++;
                }
            }
            return vidMatches==1;
        }
        if("www.douyin.com".equals(host) || "m.douyin.com".equals(host))
            return path.matches("/(?:share/)?(?:note|slides|video)/"+id+"/?");
        return ("www.iesdouyin.com".equals(host) || "iesdouyin.com".equals(host))
                && path.matches("/share/(?:note|slides|video)/"+id+"/?");
    }
    void open(Context context,Handler main,String site,String page,String expected){
        pixels=ImageReader.newInstance(640,800,PixelFormat.RGBA_8888,2);
        pixels.setOnImageAvailableListener(reader->{try(Image image=reader.acquireLatestImage()){}catch(IllegalStateException ignored){}},main);
        DisplayManager manager=(DisplayManager)context.getSystemService(Context.DISPLAY_SERVICE);
        display=manager.createVirtualDisplay("Maobu official player",640,800,160,pixels.getSurface(),
                DisplayManager.VIRTUAL_DISPLAY_FLAG_PRESENTATION|DisplayManager.VIRTUAL_DISPLAY_FLAG_OWN_CONTENT_ONLY);
        if(display==null)throw new IllegalStateException("系统未提供网页显示服务");
        presentation=new Presentation(context,display.getDisplay());
        web=new WebView(presentation.getContext());
        WebSettings settings=web.getSettings();
        settings.setJavaScriptEnabled(true);settings.setDomStorageEnabled(true);settings.setAllowFileAccess(false);settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);settings.setMediaPlaybackRequiresUserGesture(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web,false);
        web.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest request){
                String target=request.getUrl().toString();
                if("douyin".equals(site) && request.isForMainFrame())return !startAllowed(site,target,expected);
                return "douyin".equals(site) ? !DouyinDirect.official(MediaLinks.web(target)) : !allowed(site,target);
            }
        });
        presentation.setContentView(web);presentation.show();web.loadUrl(page);
    }
    public void close(){
        if(web!=null){web.stopLoading();web.clearCache(true);web.clearHistory();web.clearFormData();
            if(web.getParent() instanceof ViewGroup)((ViewGroup)web.getParent()).removeView(web);
            web.destroy();web=null;}
        if(presentation!=null){presentation.dismiss();presentation=null;}
        if(display!=null){display.release();display=null;}
        if(pixels!=null){pixels.close();pixels=null;}
    }
}
