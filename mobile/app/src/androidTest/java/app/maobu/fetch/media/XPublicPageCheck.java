package app.maobu.fetch.media;

import android.app.Activity;
import android.app.Instrumentation;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.MotionEvent;
import android.webkit.WebView;
import org.json.JSONObject;
import java.io.InputStream;
import java.net.URI;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

/** Opt-in real first-party web player check. No sign-in or account confirmation is performed. */
final class XPublicPageCheck {
    private static final String PUBLIC_POST="https://x.com/BrooklynNets/status/1349794411333394432";

    static void run(Instrumentation test,Activity activity,String input,Bundle output) throws Exception {
        URI page=XDirect.canonical(MediaLinks.web(input));
        if(!URI.create(PUBLIC_POST).equals(page)) throw new IllegalArgumentException("请选择测试用的公开体育帖");
        final CompletableFuture<PlatformMedia.Result> result=new CompletableFuture<>();
        XPostView view=new XPostView(activity,page,true,new XPostView.Listener() {
            public void ready(PlatformMedia.Result media){result.complete(media);}
            public void blocked(String message){result.completeExceptionally(new AssertionError(message));}
            public void cancelled(){result.completeExceptionally(new AssertionError("官方页面被意外关闭"));}
        });
        String probe;
        try(InputStream asset=activity.getAssets().open("x-post.js")) {probe=MediaResolver.text(asset,65536)+"('"+XDirect.id(page)+"')";}
        test.runOnMainSync(view::start);
        try {
            WebView web=(WebView)XAccessChecks.find(test,v->v instanceof WebView &&
                    ((WebView)v).getUrl()!=null && ((WebView)v).getUrl().startsWith("https://x.com/"));
            long start=SystemClock.elapsedRealtime();
            String state="waiting";
            boolean played=false;
            while(!result.isDone() && SystemClock.elapsedRealtime()-start<30000) {
                JSONObject observed;
                try {observed=eval(test,web,probe);}
                catch(java.util.concurrent.TimeoutException busy) {state="renderer-busy";continue;}
                catch(org.json.JSONException provisional) {state="loading";continue;}
                state=observed.optString("state","waiting");
                if(state.matches("login|age|confirm|unavailable|error")) break;
                if(!played && "waiting".equals(state)) {
                    JSONObject control;
                    try {control=eval(test,web,playerControl());}
                    catch(java.util.concurrent.TimeoutException busy) {state="renderer-busy";continue;}
                    catch(org.json.JSONException provisional) {state="loading";continue;}
                    output.putBoolean("targetArticle",control.optBoolean("article"));
                    output.putInt("targetVideos",control.optInt("videos"));
                    if(control.optBoolean("login")) {state="login";break;}
                    if(control.has("x") && control.has("y")) {
                        tap(test,web,control.getDouble("x"),control.getDouble("y"));
                        played=true;
                    }
                }
                SystemClock.sleep(400);
            }
            output.putBoolean("pressedPublicPlay",played);
            if(result.isDone()) {
                PlatformMedia.Result media=result.get(1,TimeUnit.SECONDS);
                output.putString("result","official webpage supplied "+media.formats.size()+" formats");
                output.putInt("topHeight",media.formats.get(0).height);
            } else output.putString("result","official webpage state="+state);
        } finally {test.runOnMainSync(view::close);}
    }

    private static JSONObject eval(Instrumentation test,WebView web,String js) throws Exception {
        CompletableFuture<String> response=new CompletableFuture<>();
        test.runOnMainSync(()->web.evaluateJavascript(js,response::complete));
        return new JSONObject(response.get(6,TimeUnit.SECONDS));
    }

    private static String playerControl() {
        return "(function(){var articles=Array.from(document.querySelectorAll('article'));"+
            "var a=articles.find(function(e){return Array.from(e.querySelectorAll('a[href] time')).some(function(t){return t.closest('article')===e && "+
            "/\\/status\\/1349794411333394432(?:\\/|$)/.test(new URL(t.closest('a').href).pathname);});}) || "+
            "articles.find(function(e){return Array.from(e.querySelectorAll('a[href]')).some(function(l){return l.closest('article')===e && !l.closest('[data-testid=quoteTweet],div[role=link]') && "+
            "/\\/status\\/1349794411333394432(?:\\/|$)/.test(new URL(l.href).pathname);});});"+
            "if(!a)return {login:!!document.querySelector('main [data-testid=loginButton],main input[autocomplete=username]')};"+
            "var s={article:true,videos:a.querySelectorAll('video').length};"+
            "var btn=Array.from(a.querySelectorAll('button,[role=button]')).find(function(b){"+
            "return b.closest('article')===a && !b.closest('[data-testid=quoteTweet]') && "+
            "(/^(play|play video|播放|播放视频)$/i.test(b.getAttribute('aria-label')||'') || b.getAttribute('data-testid')==='playButton');});"+
            "if(!btn)return s;var r=btn.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;"+
            "if(r.width>2&&r.height>2&&btn.contains(document.elementFromPoint(x,y))){s.x=x/innerWidth;s.y=y/innerHeight;}return s;})()";
    }

    private static void tap(Instrumentation test,WebView web,double x,double y) {
        float[] point=new float[2];
        test.runOnMainSync(()->{
            int[] origin=new int[2];web.getLocationOnScreen(origin);
            point[0]=(float)(origin[0]+web.getWidth()*x);point[1]=(float)(origin[1]+web.getHeight()*y);
        });
        long now=SystemClock.uptimeMillis();
        for(int action:new int[]{MotionEvent.ACTION_DOWN,MotionEvent.ACTION_UP}) {
            MotionEvent event=MotionEvent.obtain(now,SystemClock.uptimeMillis(),action,point[0],point[1],0);
            event.setSource(android.view.InputDevice.SOURCE_TOUCHSCREEN);
            try {test.getUiAutomation().injectInputEvent(event,false);} finally {event.recycle();}
        }
    }
}
