package app.maobu.fetch;

import android.app.Activity;
import android.app.Instrumentation;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.os.*;
import app.maobu.fetch.media.ProbeService;
import org.json.JSONArray;
import org.json.JSONObject;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/** Uses the shipped isolated Python service, its pinned online installer, and the real job scheduler. */
final class MobileExtrasChecks {
    static void coldPlan(Instrumentation test, Bundle args, Bundle result) throws Exception {
        Context ctx=test.getTargetContext().getApplicationContext();
        TransferRuntime.init(ctx);
        android.content.SharedPreferences state=ctx.getSharedPreferences("cold-plan-test",0);
        if ("plan_new".equals(args.getString("mode"))) {
            // Host serves five known bytes ("COLD\n") on a loopback-only, adb-reversed test port.
            String url="http://127.0.0.1:18179/clock.bin";
            JSONObject task=MobileCommands.add(ctx,NativeEngine.args("url",url,"filename","cold-plan-"+UUID.randomUUID()+".bin","scheduled_at",System.currentTimeMillis()+18000));
            String id=task.getString("id");
            state.edit().putString("id",id).commit();
            int number=ctx.getSharedPreferences("planned",0).getInt("job."+id,0);
            if(number==0) throw new AssertionError("No persisted system job");
            result.putInt("job",number);
            return;
        }
        String id=state.getString("id","");
        JSONObject task=TransferRuntime.task(id);
        if(task==null||!"completed".equals(task.optString("status"))) throw new AssertionError("Plan status: "+(task==null?"missing":task.optString("status")));
        String path=(String)NativeEngine.run("task_file_path",NativeEngine.args("id",id));
        if(!Arrays.equals(Files.readAllBytes(new java.io.File(path).toPath()), new byte[]{67,79,76,68,10})) throw new AssertionError("Wrong resumed file");
        result.putString("coldPlan","File already complete when verification process started; exact bytes matched");
        NativeEngine.run("task_remove",NativeEngine.args("id",id,"deleteFiles",true));
        PlannedDownload.forget(ctx,id);
    }

    static void run(Instrumentation test, LoopbackMedia http, Bundle result) throws Exception {
        Context context = test.getTargetContext().getApplicationContext();
        String media = http.url("/clip.mp4");
        byte[] sample = LoopbackMedia.FILE.clone();
        http.serve("/clip.mp4", sample);
        http.serve("/page.html", ("<!doctype html><title>Fixture clip</title><video controls><source type=\"video/mp4\" src=\"" +
                media + "\"></video>").getBytes(StandardCharsets.UTF_8));
        JSONObject resolved = probe(context,http.url("/page.html"),"Maobu Fetch/Android",true);
        if(resolved.has("error")) throw new AssertionError(resolved.getString("error"));
        JSONArray options = resolved.getJSONArray("items");
        if(options.length()==0 || !media.equals(options.getJSONObject(0).getString("url"))) throw new AssertionError("Wrong selected work");
        result.putString("extractor","Pinned official wheel installed, verified, loaded in isolated service and resolved the page's MP4");
        verifySchedule(context,media,sample,result);
    }

    static void batchPlan(Context context, LoopbackMedia http, Bundle result) throws Exception {
        TransferRuntime.init(context);
        long due = System.currentTimeMillis() + TimeUnit.MINUTES.toMillis(10);
        String first = "", other = "";
        try {
            first = futureTask(context, http, due);
            other = futureTask(context, http, due);
            JobScheduler scheduler = context.getSystemService(JobScheduler.class);
            int otherJob = plannedJob(scheduler, other).getId();
            EngineSmokeRunner.check(plannedJob(scheduler, first).isPersisted(), "未来下载应登记持久系统任务");

            NativeEngine.run("task_action", NativeEngine.args("id", first, "action", "pause"));
            PlannedDownload.forget(context, first);
            EngineSmokeRunner.check(plannedJob(scheduler, first) == null, "暂停单项后应取消系统任务");

            JSONObject resume = batchPlanAction(context, "resume_all", first);
            JSONObject restored = resume.getJSONArray("scheduled_tasks").getJSONObject(0);
            EngineSmokeRunner.check(resume.getInt("schedule_failures") == 0
                    && first.equals(restored.getString("id")) && due == restored.getLong("scheduled_at")
                    && plannedJob(scheduler, first).isPersisted(), "批量继续应按原时间重新登记系统唤醒");

            batchPlanAction(context, "pause_all", first);
            EngineSmokeRunner.check(plannedJob(scheduler, first) == null && plannedJob(scheduler, other).getId() == otherJob,
                    "批量暂停只取消当前批次的计划");
            batchPlanAction(context, "resume_all", first);
            EngineSmokeRunner.check(plannedJob(scheduler, first).isPersisted() && plannedJob(scheduler, other).getId() == otherJob,
                    "重复暂停与恢复应只维护对应任务的系统唤醒");
            checkBatchTransfers(context, http, scheduler, first, other, otherJob, due, result);
            result.putString("planBatch", "原定时间恢复，系统唤醒已重新登记，批次外任务保留原 Job");
        } finally {
            for (String task : new String[]{first, other}) {
                if (task.isEmpty()) continue;
                PlannedDownload.forget(context, task);
                NativeEngine.run("task_remove", NativeEngine.args("id", task, "deleteFiles", true));
            }
        }
    }

    private static void checkBatchTransfers(Context context, LoopbackMedia http, JobScheduler scheduler,
            String first, String other, int otherJob, long due, Bundle result) throws Exception {
        JSONObject settings = (JSONObject) NativeEngine.run("settings_get", new JSONObject());
        boolean meteredAutoPause = settings.optBoolean("metered_auto_pause", true);
        // Loopback fixtures run the HTTP engine while the emulator's default network may be metered.
        TransferRuntime.setMeteredAutoPause(false);
        try {
            TransferRuntime.commands.submit(() -> {}).get(5, TimeUnit.SECONDS);
            checkStartScheduledNow(context, http, scheduler, first, due);
            EngineSmokeRunner.check(plannedJob(scheduler, other).getId() == otherJob,
                    "立即开始应保留另一条计划的系统唤醒");
            batchPlanAction(context, "pause_all", other);
            EngineSmokeRunner.check(engineTask(other).getLong("scheduled_at") == due,
                    "暂停应保留原计划时点");
            checkStartScheduledNow(context, http, scheduler, other, due);
            result.putString("planStartNow", "计划中和已暂停的任务均提前下载并校验字节，原计划仅对选中项撤下");
            runFailedRetry(context, http, result);
        } finally {
            TransferRuntime.setMeteredAutoPause(meteredAutoPause);
        }
    }

    private static void checkStartScheduledNow(Context context, LoopbackMedia http, JobScheduler scheduler,
            String id, long due) throws Exception {
        byte[] sample = "NOW".getBytes(StandardCharsets.US_ASCII);
        http.serve("/" + engineTask(id).getString("file_name"), sample);
        MobileCommands.startScheduledNow(context, id);
        EngineSmokeRunner.check(engineTask(id).isNull("scheduled_at") && plannedJob(scheduler, id) == null,
                "立即开始应清除任务的排期与系统唤醒");
        awaitTaskStatus(id, "completed");
        String path = (String) NativeEngine.run("task_file_path", NativeEngine.args("id", id));
        EngineSmokeRunner.check(System.currentTimeMillis() < due && Arrays.equals(Files.readAllBytes(new java.io.File(path).toPath()), sample),
                "任务应在原计划前下载完整文件");
        try {
            MobileCommands.startScheduledNow(context, id);
            throw new AssertionError("已完成任务不应再次接受计划启动");
        } catch (Exception expected) {
            EngineSmokeRunner.check(expected.getMessage() != null && expected.getMessage().contains("计划已变化"),
                    "已无计划的任务应给出可操作的错误");
        }
    }

    private static void runFailedRetry(Context context, LoopbackMedia http, Bundle result) throws Exception {
        String name = "batch-retry-" + UUID.randomUUID() + ".bin";
        AtomicBoolean recovering = new AtomicBoolean(false);
        CountDownLatch serveRecovery = new CountDownLatch(1);
        byte[] sample = "RETRY".getBytes(StandardCharsets.US_ASCII);
        http.serve("/" + name, (range, authorization, cookie, output) -> {
            if (!recovering.get()) {
                output.write("HTTP/1.1 503 Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
                return;
            }
            try {
                if (!serveRecovery.await(10, TimeUnit.SECONDS)) return;
            } catch (InterruptedException interrupted) { Thread.currentThread().interrupt(); return; }
            output.write(("HTTP/1.1 200 OK\r\nContent-Length: " + sample.length
                    + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
            output.write(sample);
        });
        String id = MobileCommands.add(context, NativeEngine.args("url", http.url("/" + name), "filename", name,
                "start_paused", true, "connections", 1)).getString("id");
        try {
            NativeEngine.run("task_update_advanced", NativeEngine.args("id", id, "retry_policy", NativeEngine.args(
                    "connection_timeout_secs", 12, "max_retries", 1, "backoff", "fixed",
                    "initial_backoff_ms", 50, "max_backoff_ms", 50)));
            NativeEngine.run("task_action", NativeEngine.args("id", id, "action", "resume"));
            EngineSmokeRunner.check(awaitTaskStatus(id, "failed").getInt("retry_count") == 1, "HTTP fixture did not exhaust its retry budget");
            recovering.set(true);
            batchPlanAction(context, "resume_all", id);
            EngineSmokeRunner.check(engineTask(id).getInt("retry_count") == 0, "Batch recovery must reset the failed task retry budget");
            serveRecovery.countDown();
            awaitTaskStatus(id, "completed");
            String path = (String) NativeEngine.run("task_file_path", NativeEngine.args("id", id));
            EngineSmokeRunner.check(Arrays.equals(Files.readAllBytes(new java.io.File(path).toPath()), sample), "Retried HTTP output differs");
            result.putString("batchRetry", "失败任务已重置耗尽的重试次数，重新下载并核对文件字节");
        } finally {
            serveRecovery.countDown();
            NativeEngine.run("task_remove", NativeEngine.args("id", id, "deleteFiles", true));
        }
    }

    private static JSONObject awaitTaskStatus(String id, String status) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + 15_000;
        JSONObject task;
        do {
            task = engineTask(id);
            if (status.equals(task.optString("status"))) return task;
            SystemClock.sleep(100);
        } while (SystemClock.elapsedRealtime() < deadline);
        throw new AssertionError("HTTP fixture did not reach " + status + ", final status=" + task.optString("status")
                + ", retry count=" + task.optInt("retry_count") + ", metered=" + TransferRuntime.currentNetwork().metered);
    }

    private static JSONObject engineTask(String id) throws Exception {
        JSONArray tasks = (JSONArray) NativeEngine.run("tasks_list", new JSONObject());
        for (int index = 0; index < tasks.length(); index++) {
            JSONObject task = tasks.getJSONObject(index);
            if (id.equals(task.optString("id"))) return task;
        }
        throw new AssertionError("HTTP fixture task disappeared");
    }

    private static String futureTask(Context context, LoopbackMedia http, long timestamp) throws Exception {
        String name = "scheduled-batch-" + UUID.randomUUID() + ".bin";
        return MobileCommands.add(context, NativeEngine.args("url", http.url("/" + name), "filename", name,
                "scheduled_at", timestamp)).getString("id");
    }

    private static JobInfo plannedJob(JobScheduler scheduler, String id) {
        return scheduler.getAllPendingJobs().stream().filter(job -> id.equals(job.getExtras().getString("task")))
                .findFirst().orElse(null);
    }

    private static JSONObject batchPlanAction(Context context, String action, String id) throws Exception {
        JSONObject result = MobileCommands.batchAction(context, NativeEngine.args("action", action, "ids", new JSONArray().put(id)));
        JSONArray affected = result.getJSONArray("affected_ids");
        EngineSmokeRunner.check(result.getInt("affected") == 1 && affected.length() == 1 && id.equals(affected.getString(0)),
                "批次只应变更指定任务");
        return result;
    }

    static JSONObject probe(Context context,String page,String userAgent) throws Exception {
        return probe(context,page,userAgent,false);
    }

    private static JSONObject probe(Context context,String page,String userAgent,boolean checkSecondPhase) throws Exception {
        // ProbeService runs in a different Linux process. The first install downloads from the official wheel origin.
        ArrayBlockingQueue<Message> outcome = new ArrayBlockingQueue<>(1);
        ArrayBlockingQueue<Messenger> boundService = new ArrayBlockingQueue<>(1);
        Messenger receiver = new Messenger(new Handler(Looper.getMainLooper(), message -> {
            if (message.what == 3 || message.what == 4) outcome.offer(Message.obtain(message));
            return true;
        }));
        ServiceConnection conn = new ServiceConnection() {
            @Override public void onServiceConnected(ComponentName name, IBinder service) {
                boundService.offer(new Messenger(service));
            }
            @Override public void onServiceDisconnected(ComponentName name) { outcome.offer(Message.obtain(null,4)); }
        };
        if (!context.bindService(new Intent(context, ProbeService.class),conn,Context.BIND_AUTO_CREATE)) throw new AssertionError("Probe bind failed");
        try {
            Messenger service = boundService.poll(20,TimeUnit.SECONDS);
            if (service == null) throw new AssertionError("Pinned media extractor did not bind");
            JSONObject guest = probeRequest(service,receiver,outcome,page,userAgent,null);
            if (checkSecondPhase) {
                if (!"guest".equals(guest.optString("source"))) throw new AssertionError(guest.optString("error","Unexpected public result"));
                JSONObject account = probeRequest(service,receiver,outcome,page,userAgent,"{}");
                if (!"access".equals(account.optString("state")) || !account.optString("error").contains("本机没有可用的站点会话"))
                    throw new AssertionError("The second service request did not reject the empty credential locally");
            }
            return guest;
        } finally { context.unbindService(conn); }
    }

    private static JSONObject probeRequest(Messenger service, Messenger receiver, ArrayBlockingQueue<Message> outcome,
            String page, String userAgent, String account) throws Exception {
        Message start = Message.obtain(null,1);
        Bundle input = new Bundle(); input.putString("url",page); input.putBoolean("install",account == null);
        if (page.startsWith("http://127.0.0.1:")) input.putString("proxyMode","none");
        if (account != null) input.putString("localSession",account);
        input.putString("ua",userAgent); start.setData(input); start.replyTo=receiver;
        service.send(start);
        Message message = outcome.poll(120,TimeUnit.SECONDS);
        if (message == null) throw new AssertionError("Pinned media installer or extractor timed out");
        if (message.what != 3) throw new AssertionError("Probe error: "+message.getData().getString("value"));
        return new JSONObject(message.getData().getString("value"));
    }

    private static void verifySchedule(Context context,String media,byte[] sample,Bundle result) throws Exception {
        TransferRuntime.init(context);
        long due = System.currentTimeMillis()+12000;
        JSONObject task = MobileCommands.add(context,NativeEngine.args("url",media,"filename","scheduled-check.bin","scheduled_at",due));
        String id=task.getString("id");
        if (!"scheduled".equals(task.getString("status"))) throw new AssertionError("Plan was not persisted");
        boolean registered=context.getSystemService(JobScheduler.class).getAllPendingJobs().stream().anyMatch(job->id.equals(job.getExtras().getString("task")));
        if(!registered) throw new AssertionError("JobScheduler registration missing");
        long deadline=System.currentTimeMillis()+60000;
        while(System.currentTimeMillis()<deadline) {
            JSONObject current=TransferRuntime.task(id);
            if(current!=null && "completed".equals(current.optString("status"))) {
                if(System.currentTimeMillis()<due) throw new AssertionError("Ran before selected time");
                String path=(String) NativeEngine.run("task_file_path",NativeEngine.args("id",id));
                if(!Arrays.equals(sample, Files.readAllBytes(new java.io.File(path).toPath()))) throw new AssertionError("Scheduled output differs");
                NativeEngine.run("task_remove",NativeEngine.args("id",id,"deleteFiles",true));
                PlannedDownload.forget(context,id);
                result.putString("schedule","Real scheduled task registered with Android, started after due time and matched all source bytes");
                return;
            }
            Thread.sleep(200);
        }
        throw new AssertionError("Scheduled task did not finish");
    }
}
