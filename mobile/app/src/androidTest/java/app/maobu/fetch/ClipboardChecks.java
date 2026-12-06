package app.maobu.fetch;

import android.app.Instrumentation;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.os.Bundle;
import android.os.PersistableBundle;
import android.os.SystemClock;
import android.webkit.WebView;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import static app.maobu.fetch.EngineSmokeRunner.check;

/** Drives the real clipboard service, local WebView and React composer together. */
final class ClipboardChecks {
    static void run(Instrumentation test, Bundle result) throws Exception {
        Intent launch=new Intent(test.getTargetContext(),MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        MainActivity activity=(MainActivity)test.startActivitySync(launch);
        try {
            WebView web=findWebView(activity.findViewById(android.R.id.content));
            check(web!=null,"未找到主界面 WebView");
            ClipboardManager manager=activity.getSystemService(ClipboardManager.class);
            await(test,web,"typeof window.maobuIncoming==='function' && !!document.querySelector('button.fab:not(:disabled),button.primary:not(:disabled)')");
            String link="https://b23.tv/ep334570?test="+UUID.randomUUID();
            String nextLink="https://t.me/TelegramTips/298?next="+UUID.randomUUID();
            check("https://t.me/TelegramTips/298".equals(ClipboardLinks.extract("看看 t.me/TelegramTips/298 吧")),
                    "剪贴板应识别裸 t.me 链接");
            test.runOnMainSync(()->{activity.clipLinks.setEnabled(true);manager.setPrimaryClip(ClipData.newPlainText("test","分享一个视频 "+link+" 看看"));});
            await(test,web,"document.querySelector('textarea') && document.querySelector('textarea').value==='"+link+"'");
            // Regression: copying a new link while the previous clipboard composer is still open must replace it immediately.
            SystemClock.sleep(50);
            test.runOnMainSync(()->manager.setPrimaryClip(ClipData.newPlainText("test","换一条 "+nextLink)));
            await(test,web,"document.querySelector('textarea') && document.querySelector('textarea').value==='"+nextLink+"'");
            await(test,web,"(window.maobuBack(),true)");
            await(test,web,"!document.querySelector('textarea')");
            test.runOnMainSync(()->activity.clipLinks.focus(true));
            SystemClock.sleep(250);
            await(test,web,"!document.querySelector('textarea')");
            test.runOnMainSync(()->{
                ClipData clip=ClipData.newPlainText("test",link+"private");
                PersistableBundle flags=new PersistableBundle();
                flags.putBoolean("android.content.extra.IS_SENSITIVE",true);
                clip.getDescription().setExtras(flags);
                manager.setPrimaryClip(clip);
            });
            SystemClock.sleep(300);
            await(test,web,"!document.querySelector('textarea')");
            test.runOnMainSync(()->{activity.clipLinks.setEnabled(false);manager.setPrimaryClip(ClipData.newPlainText("test",link+"disabled"));});
            SystemClock.sleep(350);
            await(test,web,"!document.querySelector('textarea')");
            test.runOnMainSync(()->{manager.setPrimaryClip(ClipData.newPlainText("test","无下载链接"));activity.clipLinks.setEnabled(true);});
            result.putString("result","Foreground Android clipboard prefills a share link once; sensitive and disabled clips leave the UI untouched");
        } finally {test.runOnMainSync(activity::finish);}
    }

    private static WebView findWebView(android.view.View view) {
        if (view instanceof WebView) return (WebView) view;
        if (view instanceof android.view.ViewGroup) {
            android.view.ViewGroup group = (android.view.ViewGroup) view;
            for (int i = 0; i < group.getChildCount(); i++) {
                WebView found = findWebView(group.getChildAt(i));
                if (found != null) return found;
            }
        }
        return null;
    }

    private static void await(Instrumentation test,WebView web,String expression) throws Exception {
        long end=SystemClock.elapsedRealtime()+12000;
        do {
            ArrayBlockingQueue<String> replies=new ArrayBlockingQueue<>(1);
            test.runOnMainSync(()->web.evaluateJavascript(expression,replies::offer));
            if ("true".equals(replies.poll(2,TimeUnit.SECONDS))) return;
            SystemClock.sleep(125);
        } while (SystemClock.elapsedRealtime()<end);
        check(false,"剪贴板未到达预期界面状态");
    }
}
