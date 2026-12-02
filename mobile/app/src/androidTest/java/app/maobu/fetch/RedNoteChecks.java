package app.maobu.fetch;

import android.app.Instrumentation;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Bundle;
import app.maobu.fetch.media.PlatformMedia;
import app.maobu.fetch.media.RedNotePage;
import app.maobu.fetch.media.XhsNote;
import java.io.File;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

final class RedNoteChecks {
    static void run(Instrumentation runner,Bundle options,Bundle result)throws Exception {
        String page=options.getString("url","");
        EngineSmokeRunner.check(RedNotePage.isPost(page),"需要官方 RedNote 分享笔记");
        MainActivity activity=(MainActivity)runner.startActivitySync(new Intent(runner.getTargetContext(),MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        TransferRuntime.init(activity);
        Object raw;
        if (options.getBoolean("browser")) {
            CompletableFuture<JSONObject> found=new CompletableFuture<>();
            runner.runOnMainSync(()->RedNotePage.read(activity,page,found::complete));
            JSONObject captured=found.get(40,TimeUnit.SECONDS);
            EngineSmokeRunner.check(captured!=null,"RedNote 网页没有向游客返回该笔记");
            raw=EngineSmokeRunner.call("xiaohongshu_inspect","url",page,"capture",captured);
        } else {
            raw=EngineSmokeRunner.call("xiaohongshu_inspect","url",page);
        }
        EngineSmokeRunner.check(raw instanceof JSONObject,"没有得到该笔记的内容");
        JSONObject source=(JSONObject)raw;
        EngineSmokeRunner.check(!source.optBoolean("requiresAccess"),"RedNote 原帖要求访问权限");
        PlatformMedia.Result gallery=XhsNote.result(source);
        EngineSmokeRunner.check(gallery.anonymous && gallery.omitAccountHeaders && !gallery.formats.isEmpty(),
                "RedNote 游客图集或凭据隔离失败");
        result.putInt("gallery",gallery.formats.size());
        PlatformMedia.Format first=gallery.formats.get(0);
        JSONObject request=PlatformDownloads.buildTask(gallery,first,
                NativeEngine.args("filename","rednote-instrumentation-"+UUID.randomUUID()+".webp"),"");
        JSONObject headers=request.getJSONObject("headers");
        EngineSmokeRunner.check(RedNotePage.ORIGIN.equals(headers.optString("Referer")) && !headers.has("Cookie")
                && !headers.has("Authorization"),"任务仅可声明官方公开 Referer");
        String id=MobileCommands.add(activity,request).getString("id");
        try {
            File saved=EngineSmokeRunner.awaitFile(id);
            String hash=PublicPostChecks.digest(saved);
            BitmapFactory.Options image=new BitmapFactory.Options();
            Bitmap pixels=BitmapFactory.decodeFile(saved.getPath(),image);
            EngineSmokeRunner.check(pixels!=null,"下载图片未能完整解码");
            pixels.recycle();
            JSONObject supplied=source.getJSONArray("formats").getJSONObject(0);
            String name=saved.getName();
            String extension=name.substring(name.lastIndexOf('.')+1);
            String decodedExtension="image/jpeg".equals(image.outMimeType)?"jpg":image.outMimeType.replaceFirst("^image/", "");
            String dimensions=image.outWidth+"x"+image.outHeight;
            result.putLong("bytes",saved.length());result.putString("sha256",hash);
            result.putString("mime",image.outMimeType);
            result.putString("extension",extension);
            result.putString("dimensions",dimensions);
            int sourceWidth=supplied.optInt("width"), sourceHeight=supplied.optInt("height");
            if(sourceWidth>0 && sourceHeight>0) {
                double scaledWidth=(double)sourceWidth*image.outHeight/sourceHeight;
                EngineSmokeRunner.check(Math.abs(scaledWidth-image.outWidth)<=2,"成品比例必须符合官方所选图片");
            }
            EngineSmokeRunner.check(extension.equals(decodedExtension),"文件后缀必须匹配图片的实际格式");
            String expectedDimensions=options.getString("dimensions","");
            EngineSmokeRunner.check(expectedDimensions.isEmpty() || expectedDimensions.equals(dimensions),"成品尺寸与校验样本不符");
            String expectedExtension=options.getString("extension","");
            EngineSmokeRunner.check(expectedExtension.isEmpty() || expectedExtension.equals(extension),"成品格式与校验样本不符");
            String expected=options.getString("sha256","");
            EngineSmokeRunner.check(expected.isEmpty() || expected.equals(hash),"文件与原网页渲染的样本不匹配");
        } finally {EngineSmokeRunner.call("task_remove","id",id,"deleteFiles",true);}
    }
}
