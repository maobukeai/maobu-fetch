package app.maobu.fetch;

import android.app.Instrumentation;
import android.content.Intent;
import android.os.Bundle;
import androidx.webkit.WebViewFeature;
import app.maobu.fetch.media.PlatformMedia;
import app.maobu.fetch.media.PublicPostFormats;
import app.maobu.fetch.media.KuaishouAtlasView;
import java.io.File;
import java.util.UUID;
import org.json.JSONObject;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

final class XiguaChecks {
    static void kuaishou(Instrumentation runner,Bundle result)throws Exception{
        String page="https://v.kuaishou.com/EYhNCZ";
        MainActivity activity=(MainActivity)runner.startActivitySync(new Intent(runner.getTargetContext(),MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        TransferRuntime.init(activity);
        CompletableFuture<JSONObject> found=new CompletableFuture<>();
        result.putBoolean("multiProfile",WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE));
        runner.runOnMainSync(()->KuaishouAtlasView.open(activity,page,false,found::complete));
        JSONObject capture=found.get(40,TimeUnit.SECONDS);
        EngineSmokeRunner.check(capture!=null && !capture.optBoolean("access"),"快手本次没有向游客提供目标图集");
        JSONObject verified=(JSONObject)EngineSmokeRunner.call("kuaishou_atlas_verify","url",page,"capture",capture);
        PlatformMedia.Result media=PublicPostFormats.result(verified);
        result.putInt("count",media.formats.size());
        EngineSmokeRunner.check(media.anonymous && media.formats.size()==16,"图集数量未通过");
        String filename="kuaishou-instrumentation-"+UUID.randomUUID()+".jpg";
        JSONObject request=PlatformDownloads.buildTask(media,media.formats.get(0),NativeEngine.args("filename",filename),"");
        String id=MobileCommands.add(activity,request).getString("id");
        try{
            File saved=EngineSmokeRunner.awaitFile(id);
            String hash=PublicPostChecks.digest(saved);result.putLong("bytes",saved.length());result.putString("sha256",hash);
            EngineSmokeRunner.check(hash.equals("4e033382bcf696aa98138984e97141f50e8815de10b9276886c58767629c108b"),"图片与原作样例不同");
        }finally{EngineSmokeRunner.call("task_remove","id",id,"deleteFiles",true);}
    }
    static void run(Instrumentation runner,Bundle options,Bundle result)throws Exception {
        MainActivity activity=(MainActivity)runner.startActivitySync(new Intent(runner.getTargetContext(),MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        TransferRuntime.init(activity);
        CompletableFuture<PlatformMedia.Result> found=new CompletableFuture<>();
        boolean account=false;
        String page="https://m.ixigua.com/video/7153783872340099592";
        result.putBoolean("multiProfile",WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE));
        runner.runOnMainSync(()->new XiguaPlayer(activity,page,account,new PlatformMedia.Callback(){
            public void success(PlatformMedia.Result media){found.complete(media);}
            public void failure(String error){found.completeExceptionally(new IllegalStateException(error));}
            public void access(String url,String error){failure(error);}
            public void cancelled(){failure("取消");}
        },()->found.completeExceptionally(new IllegalStateException("原站播放器没有返回此次媒体"))).start());
        PlatformMedia.Result media=found.get(40,TimeUnit.SECONDS);
        EngineSmokeRunner.check(media.anonymous && media.formats.size()==1,"西瓜网页没有经确认的原始播放档");
        PlatformMedia.Format choice=media.formats.get(0);
        result.putString("format",choice.label);
        if(!"no".equals(options.getString("save")))XTaskCheck.verify(activity,media,choice,result);
    }
}
