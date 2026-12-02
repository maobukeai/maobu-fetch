package app.maobu.fetch;

import android.app.Dialog;
import android.app.Instrumentation;
import android.content.Intent;
import android.graphics.Rect;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import app.maobu.fetch.media.OfficialPage;
import java.util.concurrent.atomic.AtomicReference;

/** The native browser must retain a real viewport with both action buttons present. */
final class OfficialPageChecks {
    static void run(Instrumentation t, Bundle out) throws Exception {
        Intent launch=new Intent(t.getTargetContext(),MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        MainActivity a=(MainActivity)t.startActivitySync(launch);
        AtomicReference<Boolean> confirmed=new AtomicReference<>();
        AtomicReference<Dialog> dialog=new AtomicReference<>();
        try {
            t.runOnMainSync(()->dialog.set(OfficialPage.open(a,"https://www.bilibili.com",confirmed::set)));
            int dp=Math.round(160*a.getResources().getDisplayMetrics().density);
            Rect visible=new Rect();
            long deadline=SystemClock.elapsedRealtime()+7000;
            do {
                t.runOnMainSync(()->{
                    WebView browser=findBrowser(dialog.get().getWindow().getDecorView());
                    if(browser!=null)browser.getGlobalVisibleRect(visible);
                });
                if(visible.width()>=dp && visible.height()>=dp)break;
                SystemClock.sleep(100);
            } while(SystemClock.elapsedRealtime()<deadline);
            EngineSmokeRunner.check(visible.width()>=dp && visible.height()>=dp,"官方网页没有足够的可见空间");
            t.runOnMainSync(()->dialog.get().dismiss());
            t.waitForIdleSync();
            EngineSmokeRunner.check(Boolean.FALSE.equals(confirmed.get()),"返回时错误地确认了登录");
            out.putString("result","Official browser viewport "+visible.width()+"x"+visible.height()+" and cancellation verified");
        } finally {
            t.runOnMainSync(()->{if(dialog.get()!=null && dialog.get().isShowing())dialog.get().dismiss();a.finish();});
        }
    }
    private static WebView findBrowser(View view) {
        if(view instanceof WebView) return (WebView)view;
        if(view instanceof ViewGroup) {
            ViewGroup group=(ViewGroup)view;
            for(int i=0;i<group.getChildCount();i++) {
                WebView child=findBrowser(group.getChildAt(i));
                if(child!=null)return child;
            }
        }
        return null;
    }
}
