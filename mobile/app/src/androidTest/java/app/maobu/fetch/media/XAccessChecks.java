package app.maobu.fetch.media;

import android.app.Activity;
import android.app.Instrumentation;
import android.graphics.Rect;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewGroup;
import android.view.inspector.WindowInspector;
import android.webkit.WebView;
import android.widget.Button;
import java.net.URI;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Predicate;

/** Run on API 29+ only with an explicit public X link. Reads only the account prompt vocabulary. */
final class XAccessChecks {
    static void run(Instrumentation test,Activity a,String page,Bundle output) throws Exception {
        CompletableFuture<Boolean> finished=new CompletableFuture<>();
        test.runOnMainSync(()->XDirect.authorize(a,page,finished::complete));
        WebView browser=(WebView)find(test,v->v instanceof WebView && target(((WebView)v).getUrl(),page));
        Rect viewport=new Rect();
        int required=(int)Math.min(a.getResources().getDisplayMetrics().density*160,
                a.getResources().getDisplayMetrics().heightPixels/3f);
        find(test,v->v==browser && v.getGlobalVisibleRect(viewport) && viewport.height()>=required && viewport.width()>=required);
        output.putString("officialViewport",viewport.width()+"x"+viewport.height());
        String words="(function(){var s=(document.querySelector('main')||document.body).innerText||'';"+
                "var m=s.match(/\\b(?:verify your age|confirm your age|age[- ]restrict(?:ed|ion)|age verification)\\b|验证.{0,8}年龄|确认.{0,8}年龄|確認.{0,8}年齡/i);"+
                "return m?m[0]:'';})()";
        String matched="";
        for(int i=0;i<40 && matched.isEmpty();i++) {
            CompletableFuture<String> text=new CompletableFuture<>();
            test.runOnMainSync(()->browser.evaluateJavascript(words,text::complete));
            String raw=text.get(2,TimeUnit.SECONDS);
            if(raw!=null && raw.startsWith("\"") && raw.length()>2) matched=raw.substring(1,raw.length()-1);
            if(matched.isEmpty())SystemClock.sleep(350);
        }
        output.putString("officialWords",matched.isEmpty()?"No account phrase visible":matched);
        click(test,"登录 X");
        find(test,v->v==browser && browser.getUrl()!=null && browser.getUrl().startsWith("https://x.com/i/flow/login"));
        click(test,"返回此帖");
        find(test,v->v==browser && target(browser.getUrl(),page));
        click(test,"内容偏好");
        find(test,v->v==browser && "https://x.com/settings/content_you_see".equals(browser.getUrl()));
        click(test,"返回此帖");
        find(test,v->v==browser && target(browser.getUrl(),page));
        click(test,"关闭");
        if(finished.get(3,TimeUnit.SECONDS)) throw new AssertionError("关闭确认页没有返回取消");
        output.putString("officialControls","Official login URL, preferences, original post and cancel callback verified");
    }

    private static boolean target(String url,String page) {
        URI expected=XDirect.canonical(MediaLinks.web(page));
        return expected!=null && expected.equals(XDirect.canonical(MediaLinks.web(url)));
    }

    private static void click(Instrumentation test,String text) {
        View control=find(test,v->v instanceof Button && ((Button)v).getText().toString().equals(text));
        test.runOnMainSync(control::performClick);
    }

    static View find(Instrumentation test,Predicate<View> matches) {
        long start=SystemClock.elapsedRealtime();
        View[] found=new View[1];
        while(SystemClock.elapsedRealtime()-start<6000 && found[0]==null) {
            test.runOnMainSync(()->{
                for(View window:WindowInspector.getGlobalWindowViews()) {
                    found[0]=child(window,matches);
                    if(found[0]!=null) break;
                }
            });
            if(found[0]==null) SystemClock.sleep(40);
        }
        if(found[0]==null)throw new AssertionError("未找到打开的 X 确认页面或操作控件");
        return found[0];
    }

    private static View child(View view,Predicate<View> matches) {
        if(matches.test(view))return view;
        if(view instanceof ViewGroup) {
            ViewGroup group=(ViewGroup)view;
            for(int i=0;i<group.getChildCount();i++) {
                View nested=child(group.getChildAt(i),matches);
                if(nested!=null)return nested;
            }
        }
        return null;
    }
}
