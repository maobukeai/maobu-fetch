package app.maobu.fetch;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.PersistableBundle;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.IOException;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/** Gives a user-scheduled task a system execution window, even after process eviction. */
public final class PlannedDownload extends JobService {
    private static final String PREFIX = "job.";
    private static final Map<String, JobParameters> running = new ConcurrentHashMap<>();
    private static PlannedDownload service;

    private static SharedPreferences store(Context c) { return c.getSharedPreferences("planned", MODE_PRIVATE); }

    static synchronized void book(Context c, JSONObject task) throws Exception {
        if (!"scheduled".equals(task.optString("status"))) return;
        String id = task.getString("id");
        if (running.containsKey(id)) return;
        JobScheduler scheduler = c.getSystemService(JobScheduler.class);
        SharedPreferences prefs = store(c);
        int number = prefs.getInt(PREFIX + id, 0);
        if (number != 0 && scheduler.getPendingJob(number) != null) return;
        if (number == 0) {
            number = prefs.getInt("next", 2000);
            if (number == Integer.MAX_VALUE) number = 2000;
            while (scheduler.getPendingJob(number) != null) number++;
        }
        PersistableBundle extra = new PersistableBundle();
        extra.putString("task", id);
        JobInfo.Builder builder = new JobInfo.Builder(number, new ComponentName(c, PlannedDownload.class))
                .setExtras(extra).setPersisted(true)
                .setMinimumLatency(Math.max(0L, task.getLong("scheduled_at") - System.currentTimeMillis()))
                .setBackoffCriteria(30000L, JobInfo.BACKOFF_POLICY_EXPONENTIAL);
        // A reachable local server or proxy can work even if the platform's Internet validation probe fails.
        if (android.os.Build.VERSION.SDK_INT >= 28) {
            builder.setRequiredNetwork(new android.net.NetworkRequest.Builder()
                    .removeCapability(android.net.NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                    .addCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET).build());
        } else builder.setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY);
        // The system can start a separate process as soon as schedule returns.
        if (!prefs.edit().putInt(PREFIX + id, number).putInt("next", number + 1).commit())
            throw new IOException("计划下载未能保存，请检查存储空间");
        if (scheduler.schedule(builder.build()) != JobScheduler.RESULT_SUCCESS) {
            prefs.edit().remove(PREFIX + id).apply();
            throw new IOException("系统未能登记计划下载，请减少计划任务后重试");
        }
    }

    static void forget(Context c, String id) {
        SharedPreferences prefs = store(c);
        int n = prefs.getInt(PREFIX + id, 0);
        if (n == 0) return;
        prefs.edit().remove(PREFIX + id).remove("resume." + id).apply();
        c.getSystemService(JobScheduler.class).cancel(n);
    }

    static void reconcile(Context c, JSONArray tasks) throws Exception {
        for (int i = 0; i < tasks.length(); i++) book(c, tasks.getJSONObject(i));
    }

    static void applyBatchResult(Context context, String action, JSONObject result) throws Exception {
        if ("pause_all".equals(action)) {
            JSONArray affected = result.getJSONArray("affected_ids");
            for (int i = 0; i < affected.length(); i++) forget(context, affected.getString(i));
        } else if ("resume_all".equals(action)) {
            JSONArray restored = result.getJSONArray("scheduled_tasks");
            int failures = result.getInt("schedule_failures");
            for (int i = 0; i < restored.length(); i++) {
                try { book(context, restored.getJSONObject(i)); }
                catch (Exception error) { failures++; }
            }
            result.put("schedule_failures", failures);
        }
    }

    static void updated(JSONObject task) {
        if (service == null || task == null) return;
        String id = task.optString("id");
        JobParameters job = running.get(id);
        if (job == null || "scheduled".equals(task.optString("status")) || TransferRuntime.transferring(task)) return;
        running.remove(id);
        store(service).edit().remove(PREFIX + id).remove("resume." + id).apply();
        service.jobFinished(job, false);
    }

    @Override public boolean onStartJob(JobParameters job) {
        service = this;
        String id = job.getExtras().getString("task");
        if (store(this).getInt(PREFIX + id, 0) != job.getJobId()) return false;
        running.put(id, job);
        TransferRuntime.commands.execute(() -> {
            try {
                TransferRuntime.init(getApplicationContext());
                JSONObject task = TransferRuntime.task(id);
                if (task == null) { finishMissing(job, id); return; }
                if (store(this).getBoolean("resume." + id, false) && "paused".equals(task.optString("status"))) {
                    NativeEngine.run("task_action", NativeEngine.args("id", id, "action", "resume"));
                    store(this).edit().remove("resume." + id).apply();
                } else new android.os.Handler(getMainLooper()).post(() -> updated(task));
            } catch (Exception error) {
                new android.os.Handler(getMainLooper()).post(() -> { running.remove(id); jobFinished(job, true); });
            }
        });
        return true;
    }

    private void finishMissing(JobParameters job, String id) {
        new android.os.Handler(getMainLooper()).post(() -> {
            running.remove(id);
            store(this).edit().remove(PREFIX + id).remove("resume." + id).apply();
            jobFinished(job, false);
        });
    }

    @Override public boolean onStopJob(JobParameters job) {
        String id = job.getExtras().getString("task");
        running.remove(id);
        if (store(this).getInt(PREFIX + id, 0) != job.getJobId()) return false;
        if (MainActivity.visible || TransferService.isRunning()) return true;
        TransferRuntime.commands.execute(() -> {
            JSONObject task = TransferRuntime.task(id);
            if (task == null || !TransferRuntime.transferring(task) || store(this).getInt(PREFIX + id, 0) == 0) return;
            try {
                if (!store(this).edit().putBoolean("resume." + id, true).commit())
                    throw new IOException("计划任务的恢复状态未能保存");
                NativeEngine.run("task_action", NativeEngine.args("id", id, "action", "pause"));
            } catch (Exception error) { TransferRuntime.fault = "计划任务暂停失败，请打开任务详情查看"; }
        });
        return true;
    }

    @Override public void onDestroy() { running.clear(); service = null; super.onDestroy(); }
}
