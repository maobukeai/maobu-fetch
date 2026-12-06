package app.maobu.fetch;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

final class TransferRuntime {
    interface Observer {
        void events(JSONArray events);
        void previewCompleted(String taskId);
    }

    static final ExecutorService commands = Executors.newSingleThreadExecutor();
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static final Map<String, JSONObject> tasks = new LinkedHashMap<>();
    private static final Set<String> pausedByNotice = ConcurrentHashMap.newKeySet();
    private static boolean ready;
    private static volatile Context appContext;
    private static volatile TransferNetwork network;
    private static volatile boolean meteredAutoPause = true;
    static volatile Observer observer;
    static volatile String fault;
    static volatile int active;
    static volatile int liveActive;
    static volatile long totalSpeed;
    static volatile long activeDownloaded;
    static volatile long activeTotal;
    static volatile int resumablePaused;

    static synchronized void init(Context context) throws Exception {
        if (ready) return;
        appContext = context.getApplicationContext();
        NativeEngine.initTrust(appContext);
        NativeEngine.run("init", NativeEngine.args("dataDir", context.getFilesDir().getCanonicalPath(),
                "downloadDir", DownloadProvider.directory(context).getPath()));
        try {
            JSONObject settings = (JSONObject) NativeEngine.run("settings_get", new JSONObject());
            meteredAutoPause = settings.optBoolean("metered_auto_pause", true);
            AndroidUiLanguage.set(settings.optString("language"));
            main.post(() -> refreshNotificationLanguage(appContext));
        } catch (Exception ignored) { /* Defaults stay active until settings load. */ }
        reload();
        try { PlannedDownload.reconcile(context, snapshot()); }
        catch (Exception e) { fault = "部分计划任务未能登记系统唤醒，可重新打开应用重试"; }
        ready = true;
        Thread events = new Thread(() -> watch(context.getApplicationContext()), "maobu-download-events");
        events.setDaemon(true);
        events.start();
        network = new TransferNetwork(appContext, commands, TransferRuntime::applyNetworkState);
        try { network.start(); }
        catch (RuntimeException e) { fault = "系统网络监听不可用，无法在后台检测计量网络"; }
    }

    static void setMeteredAutoPause(boolean enabled) {
        meteredAutoPause = enabled;
        refreshNetwork();
    }

    private static void refreshNotificationLanguage(Context context) {
        TransferNotices.refreshChannelLabels(context);
        TransferService.onLanguageChanged(context);
    }

    private static void setNotificationLanguage(Context context, String language) {
        if (language != null && AndroidUiLanguage.set(language)) refreshNotificationLanguage(context);
    }

    private static String reloadNotificationLanguage() {
        try {
            JSONObject settings = (JSONObject) NativeEngine.run("settings_get", new JSONObject());
            return settings.optString("language", null);
        } catch (Exception ignored) {
            return null;
        }
    }

    static TransferNetwork.State currentNetwork() {
        TransferNetwork monitor = network;
        return monitor == null ? TransferNetwork.State.OFFLINE : monitor.current();
    }

    static void refreshNetwork() {
        TransferNetwork monitor = network;
        if (monitor != null) monitor.refresh();
    }

    private static void applyNetworkState(TransferNetwork.State state) {
        try {
            emitEvents(new JSONArray()
                    .put(NativeEngine.args("name", "network", "payload", state.online))
                    .put(NativeEngine.args("name", "metered", "payload", state.metered)));
            if (!state.online) return;
            if (!state.metered) {
                NativeEngine.run("network_unmetered", new JSONObject());
            } else if (meteredAutoPause) {
                JSONObject result = (JSONObject) NativeEngine.run("network_metered_pause", new JSONObject());
                int paused = result.optInt("paused_count", 0);
                if (paused > 0) emitNotice("metered-paused", NativeEngine.args("paused_count", paused));
            }
        } catch (Exception e) { fault = "网络状态处理失败，请打开应用检查下载任务"; }
    }

    private static void emitNotice(String name, Object payload) {
        try { emitEvents(new JSONArray().put(NativeEngine.args("name", name, "payload", payload))); }
        catch (org.json.JSONException impossible) { throw new IllegalStateException(impossible); }
    }

    private static void emitEvents(JSONArray events) {
        main.post(() -> {
            Observer current = observer;
            if (current != null) current.events(events);
        });
    }

    private static synchronized void reload() throws Exception {
        JSONArray snapshot = (JSONArray) NativeEngine.run("tasks_list", new JSONObject());
        tasks.clear();
        for (int i = 0; i < snapshot.length(); i++) {
            JSONObject task = snapshot.getJSONObject(i);
            if (appContext != null) DownloadDirectories.enrichTask(appContext, task);
            tasks.put(task.getString("id"), task);
        }
        countActive();
    }

    static synchronized JSONArray snapshot() { return new JSONArray(tasks.values()); }
    static synchronized JSONObject task(String id) { return tasks.get(id); }

    static JSONObject startupRecovery() throws Exception {
        Object report = NativeEngine.run("startup_recovery", new JSONObject());
        return report instanceof JSONObject ? (JSONObject) report : null;
    }

    private static void notifyStorageOutcome(String taskId) {
        JSONObject updated;
        synchronized (TransferRuntime.class) {
            JSONObject existing = tasks.get(taskId);
            if (existing == null || appContext == null) return;
            DownloadDirectories.enrichTask(appContext, existing);
            updated = existing;
        }
        try { emitNotice("task-updated", NativeEngine.args("task", updated)); }
        catch (Exception ignored) {}
    }

    static void manualExportSucceeded(Context context, String taskId, long completedAt) {
        boolean changed;
        synchronized (TransferRuntime.class) {
            JSONObject current = tasks.get(taskId);
            if (current == null || current.optLong("completed_at", 0L) != completedAt) return;
            changed = DownloadDirectories.manualExportSucceeded(context, taskId, completedAt);
        }
        if (changed) notifyStorageOutcome(taskId);
    }

    private static void onCompleted(String id) {
        Context context = appContext;
        // Wait for task creation to finish persisting its Android-only options.
        commands.execute(() -> {
            String action;
            synchronized (TransferRuntime.class) {
                JSONObject current = tasks.get(id);
                if (current == null || !"completed".equals(current.optString("status"))) return;
                action = DownloadDirectories.completionAction(context, id);
                DownloadDirectories.onTaskCompleted(context, current, action, () -> notifyStorageOutcome(id));
            }
            if ("open".equals(action)) {
                main.post(() -> {
                    Observer current = observer;
                    if (current != null) current.previewCompleted(id);
                });
            }
        });
    }

    static boolean transferring(JSONObject task) {
        switch (task.optString("status")) {
            case "queued": case "downloading": case "verifying": case "waiting-network": return true;
            default:
                JSONObject bt = task.optJSONObject("bt_runtime");
                return bt != null && bt.optBoolean("seeding");
        }
    }

    private static void countActive() {
        int count = 0;
        int live = 0;
        int paused = 0;
        long speed = 0;
        long downloaded = 0;
        long total = 0;
        for (JSONObject task : tasks.values()) {
            String status = task.optString("status");
            if (transferring(task)) {
                count++;
                speed += Math.max(0L, task.optLong("speed", 0L));
                JSONObject media = task.optJSONObject("media");
                if (media != null && media.optBoolean("is_live")) live++;
                long taskTotal = Math.max(0L, task.optLong("total_bytes", 0L));
                long taskDone = Math.max(0L, task.optLong("downloaded_bytes", 0L));
                if (taskTotal > 0) {
                    total += taskTotal;
                    downloaded += Math.min(taskDone, taskTotal);
                } else {
                    downloaded += taskDone;
                }
            } else if ("paused".equals(status) || "paused-by-metered".equals(status) || "interrupted".equals(status)) {
                paused++;
            }
        }
        active = count;
        liveActive = live;
        totalSpeed = speed;
        activeDownloaded = downloaded;
        activeTotal = total;
        resumablePaused = paused;
    }

    private static synchronized boolean apply(JSONArray events, List<JSONObject> completed) throws Exception {
        boolean resync = false;
        boolean startedDownload = false;
        for (int i = 0; i < events.length(); i++) {
            JSONObject event = events.getJSONObject(i);
            String name = event.optString("name");
            if (name.equals("resync")) { resync = true; continue; }
            Object payload = event.opt("payload");
            if (name.equals("task-removed")) {
                String id = payload instanceof JSONObject ? ((JSONObject) payload).optString("id") : String.valueOf(payload);
                tasks.remove(id);
                pausedByNotice.remove(id);
                if (appContext != null) DownloadDirectories.forgetTask(appContext, id);
            } else if (name.equals("queue-updated") && payload instanceof JSONArray) {
                JSONArray order = (JSONArray) payload;
                for (int index = 0; index < order.length(); index++) {
                    JSONObject task = tasks.get(order.optString(index));
                    if (task != null) task.put("queue_position", index);
                }
            } else if ((name.equals("queue-priority-updated") || name.equals("queue-position-updated")) && payload instanceof JSONArray) {
                JSONArray updates = (JSONArray) payload;
                for (int index = 0; index < updates.length(); index++) {
                    JSONObject update = updates.getJSONObject(index);
                    JSONObject task = tasks.get(update.getString("id"));
                    if (task != null) {
                        if (name.equals("queue-priority-updated")) task.put("priority", update.getInt("priority"));
                        task.put("queue_position", update.getLong("queue_position"));
                    }
                }
            } else if (payload instanceof JSONObject) {
                JSONObject task = ((JSONObject) payload).optJSONObject("task");
                if (task != null) {
                    String id = task.getString("id");
                    JSONObject prev = tasks.get(id);
                    String prevStatus = prev == null ? "" : prev.optString("status");
                    String status = task.optString("status");
                    if (appContext != null) DownloadDirectories.enrichTask(appContext, task);
                    tasks.put(id, task);
                    startedDownload |= "downloading".equals(status) && !"downloading".equals(prevStatus);
                    if (appContext != null && "completed".equals(status) && !"completed".equals(prevStatus)) {
                        completed.add(task);
                    }
                }
            }
        }
        if (resync) {
            java.util.Map<String, String> prevStatuses = new java.util.HashMap<>();
            for (java.util.Map.Entry<String, JSONObject> entry : tasks.entrySet()) {
                prevStatuses.put(entry.getKey(), entry.getValue().optString("status"));
            }
            reload();
            if (appContext != null) {
                for (JSONObject task : tasks.values()) {
                    String id = task.optString("id");
                    String status = task.optString("status");
                    String prevStatus = prevStatuses.getOrDefault(id, "");
                    if ("completed".equals(status) && !"completed".equals(prevStatus)) {
                        completed.add(task);
                    }
                }
            }
        }
        else countActive();
        if (startedDownload && meteredAutoPause && currentNetwork().metered) refreshNetwork();
        return resync;
    }

    private static void watch(Context context) {
        while (true) {
            try {
                JSONArray batch = (JSONArray) NativeEngine.run("events", NativeEngine.args("timeoutMs", 15000));
                if (batch.length() == 0) continue;
                List<JSONObject> completed = new ArrayList<>();
                boolean resync = apply(batch, completed);
                JSONArray snapshotTasks = resync ? snapshot() : null;
                JSONArray outgoing = resync ? new JSONArray().put(NativeEngine.args("name", "snapshot", "payload", snapshotTasks)) : batch;
                String recoveredLanguage = resync ? reloadNotificationLanguage() : null;
                main.post(() -> {
                    setNotificationLanguage(context, recoveredLanguage);
                    if (resync && snapshotTasks != null) {
                        for (int i = 0; i < snapshotTasks.length(); i++) {
                            PlannedDownload.updated(snapshotTasks.optJSONObject(i));
                        }
                    }
                    for (int i = 0; i < batch.length(); i++) {
                        JSONObject event = batch.optJSONObject(i);
                        JSONObject payload = event == null ? null : event.optJSONObject("payload");
                        if (payload == null) continue;
                        PlannedDownload.updated(payload.optJSONObject("task"));
                        String name = event.optString("name");
                        if ("settings-updated".equals(name) && !resync) {
                            setNotificationLanguage(context, payload.optString("language", null));
                        } else if ("system-notification".equals(name)) {
                            TransferNotices.post(context, payload);
                        }
                    }
                    TransferService.onQueueChanged(context);
                    Observer current = observer;
                    if (current != null) current.events(outgoing);
                    for (JSONObject task : completed) onCompleted(task.optString("id"));
                });
                fault = null;
            } catch (Exception error) {
                final String message = "下载状态暂时不可用，正在重新读取任务";
                fault = message;
                emitNotice("fault", message);
                try {
                    Thread.sleep(2000);
                    reload();
                    JSONArray recovered = new JSONArray().put(NativeEngine.args("name", "snapshot", "payload", snapshot()));
                    String recoveredLanguage = reloadNotificationLanguage();
                    fault = null;
                    main.post(() -> {
                        setNotificationLanguage(context, recoveredLanguage);
                        TransferService.onQueueChanged(context);
                        Observer current = observer;
                        if (current != null) current.events(recovered);
                    });
                }
                catch (InterruptedException interrupted) { Thread.currentThread().interrupt(); return; }
                catch (Exception reloadFailure) { continue; }
            }
        }
    }

    static void pauseTransfers() {
        commands.execute(() -> {
            JSONArray all = snapshot();
            List<String> paused = new ArrayList<>();
            for (int i = 0; i < all.length(); i++) {
                JSONObject task = all.optJSONObject(i);
                if (task == null || !transferring(task)) continue;
                try {
                    String id = task.getString("id");
                    JSONObject bt = task.optJSONObject("bt_runtime");
                    if ("completed".equals(task.optString("status")) && bt != null && bt.optBoolean("seeding"))
                        NativeEngine.run("bt_request_seeding", NativeEngine.args("id", id, "requested", false));
                    else {
                        NativeEngine.run("task_action", NativeEngine.args("id", id, "action", "pause"));
                        paused.add(id);
                    }
                }
                catch (Exception e) { fault = "部分任务暂停失败，请打开任务详情检查"; }
            }
            if (!paused.isEmpty()) {
                pausedByNotice.clear();
                pausedByNotice.addAll(paused);
            }
        });
    }

    static void resumeTransfers(Context context) {
        commands.execute(() -> {
            List<String> targets = new ArrayList<>(pausedByNotice);
            pausedByNotice.clear();
            if (targets.isEmpty()) {
                JSONArray all = snapshot();
                for (int i = 0; i < all.length(); i++) {
                    JSONObject task = all.optJSONObject(i);
                    if (task == null) continue;
                    String status = task.optString("status");
                    if ("paused".equals(status) || "paused-by-metered".equals(status) || "interrupted".equals(status)) {
                        String id = task.optString("id");
                        if (!id.isEmpty()) targets.add(id);
                    }
                }
            }
            for (String id : targets) {
                try { NativeEngine.run("task_action", NativeEngine.args("id", id, "action", "resume")); }
                catch (Exception e) { fault = "部分任务恢复失败，请打开应用查看"; }
            }
            main.post(() -> TransferService.onQueueChanged(context.getApplicationContext()));
        });
    }
}
