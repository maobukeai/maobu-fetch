package app.maobu.fetch;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.Intent;
import android.os.Bundle;
import android.os.SystemClock;
import app.maobu.fetch.media.DouyinDirect;
import app.maobu.fetch.media.PlatformMedia;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;

/** Opt-in network test. Its public share link is provided by the test operator. */
final class DouyinSmoke {
    static void run(Instrumentation runner, Bundle args, Bundle result) throws Exception {
        Activity activity = runner.startActivitySync(new Intent(runner.getTargetContext(),MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        app.maobu.fetch.media.DouyinGuestSessionChecks.verify(runner,activity);
        String page = args.getString("page", "");
        if (page.isEmpty()) {
            result.putString("scope", "Official work paths and separate guest/account cookie scopes verified");
            runner.runOnMainSync(activity::finish);
            return;
        }
        CompletableFuture<PlatformMedia.Result> resolved = new CompletableFuture<>();
        runner.runOnMainSync(() -> DouyinDirect.resolve(activity,page,"",new PlatformMedia.Callback() {
            public void success(PlatformMedia.Result r) { resolved.complete(r); }
            public void failure(String message) { resolved.completeExceptionally(new IllegalStateException(message)); }
            public void access(String page,String message) { failure(message); }
            public void cancelled() { failure("解析已取消"); }
        }));
        boolean expectOffline="offline".equals(args.getString("expect"));
        PlatformMedia.Result media;
        try {
            media=resolved.get(55,TimeUnit.SECONDS);
        } catch (ExecutionException failure) {
            Throwable cause=failure.getCause();
            if (!expectOffline || cause==null || !"这个抖音直播间已下播".equals(cause.getMessage())) throw failure;
            result.putString("room","官方直播状态为已下播，未创建录制任务");
            runner.runOnMainSync(activity::finish);
            return;
        }
        EngineSmokeRunner.check(!expectOffline,"官方直播状态已变化，未创建录制任务");
        EngineSmokeRunner.check(media.anonymous,"公开作品下载不应附带默认账号会话");
        JSONArray choices = new JSONArray();
        String wanted = args.getString("kind","");
        PlatformMedia.Format choice = null;
        for (PlatformMedia.Format f : media.formats) {
            choices.put(f.label);
            if (choice == null && f.kind.equals(wanted)) choice = f;
        }
        result.putString("formats",choices.toString());
        if (wanted.isEmpty()) return;
        EngineSmokeRunner.check(choice != null, "来源未返回要求的格式");
        TransferRuntime.init(activity);
        JSONObject task = (JSONObject)EngineSmokeRunner.call("task_add","url",choice.url,"kind",choice.kind,
            "headers",new JSONObject().put("Referer",choice.referer).put("User-Agent",choice.userAgent),
            "filename","dy-verification-"+System.currentTimeMillis()+"."+choice.filename.substring(choice.filename.lastIndexOf('.')+1));
        String id = task.getString("id");
        if (wanted.equals("hls") || wanted.equals("live-flv")) {
            long first = awaitRecording(id,300000);
            if ("yes".equals(args.getString("resume"))) {
                EngineSmokeRunner.call("task_action","id",id,"action","pause");
                JSONObject paused = task(id);
                EngineSmokeRunner.check(paused.getString("status").equals("paused"),"录制未暂停");
                long saved = paused.optLong("downloaded_bytes");
                Thread.sleep(1200);
                EngineSmokeRunner.check(task(id).optLong("downloaded_bytes")==saved,"暂停后仍在写入进度");
                EngineSmokeRunner.call("task_action","id",id,"action","resume");
                awaitRecording(id,Math.max(first,saved)+300000);
            }
            Thread.sleep(3200);
            EngineSmokeRunner.call("task_action","id",id,"action","finish");
        }
        File output = EngineSmokeRunner.awaitFile(id);
        EngineSmokeRunner.check(output.isFile() && output.length() > 0,"未找到已发布文件");
        result.putString("output",output.getCanonicalPath());
        result.putLong("bytes",output.length());
        runner.runOnMainSync(activity::finish);
    }

    private static long awaitRecording(String id,long threshold) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + 65000;
        while (SystemClock.elapsedRealtime() < deadline) {
            JSONObject row = task(id);
            if ("failed".equals(row.optString("status"))) throw new AssertionError(row.optString("error"));
            if (row.optJSONObject("media") != null && row.getJSONObject("media").optBoolean("is_live") &&
                    row.optLong("downloaded_bytes") > threshold) return row.getLong("downloaded_bytes");
            Thread.sleep(350);
        }
        throw new AssertionError("直播没有产出可保存的完整媒体");
    }

    private static JSONObject task(String id) throws Exception {
        JSONArray all = (JSONArray)EngineSmokeRunner.call("tasks_list");
        for (int i=0; i<all.length(); i++) if (all.getJSONObject(i).getString("id").equals(id)) return all.getJSONObject(i);
        throw new AssertionError("缺少录制任务");
    }
}
