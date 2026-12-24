package app.maobu.fetch.media;

import android.app.Activity;
import android.app.Instrumentation;
import android.webkit.ValueCallback;
import java.net.URI;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;

/** Drives the real Android Handler without creating a renderer or making a request. */
final class XWatchdogChecks {
    private static final URI POST=URI.create("https://x.com/example/status/123");
    private static final long START=1_000;
    private static final long DEADLINE=START+18_000;
    private static final String VALID_LATE_RESULT="{\"state\":\"ready\",\"id\":\"123\",\"items\":[{"
            +"\"kind\":\"http\",\"group\":1,\"url\":\"https://video.twimg.com/ext_tw_video/42/vid/640x360/test.mp4\"}]}";

    static void verify(Instrumentation test,Activity activity) throws Exception {
        AtomicLong time=new AtomicLong(START);
        AtomicInteger evaluations=new AtomicInteger(), completions=new AtomicInteger();
        AtomicReference<ValueCallback<String>> pending=new AtomicReference<>();
        CompletableFuture<String> outcome=new CompletableFuture<>();
        XPostView reader=new XPostView(activity,POST,false,new XPostView.Listener() {
            public void ready(PlatformMedia.Result result) {completeUnexpectedly("返回了脚本结果");}
            public void cancelled() {completeUnexpectedly("意外取消");}
            public void blocked(String reason) {
                completions.incrementAndGet();
                outcome.complete(reason);
            }
            private void completeUnexpectedly(String why) {
                completions.incrementAndGet();
                outcome.completeExceptionally(new AssertionError(why));
            }
        },time::get);
        test.runOnMainSync(()->reader.inspectPage("fixture()",()->{
            if(pending.get()!=null) time.set(DEADLINE);
            return POST.toString();
        },(script,callback)->{
            evaluations.incrementAndGet();
            pending.set(callback);
            time.set(DEADLINE-1);
        }));
        try {
            String reason=outcome.get(8,TimeUnit.SECONDS);
            if(!reason.contains("未响应") || !reason.contains("重新加载") || time.get()!=DEADLINE)
                throw new AssertionError("脚本无回调时未在匿名预览截止时提示重新加载");
            test.runOnMainSync(()->pending.get().onReceiveValue(VALID_LATE_RESULT));
            if(evaluations.get()!=1 || completions.get()!=1)
                throw new AssertionError("等待脚本时重复执行，或已超时的回调仍可交付结果");
        } finally {
            test.runOnMainSync(reader::close);
        }
    }
}
