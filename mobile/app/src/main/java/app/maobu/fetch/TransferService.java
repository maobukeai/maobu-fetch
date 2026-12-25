package app.maobu.fetch;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.res.Resources;
import android.graphics.drawable.Icon;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import java.util.Locale;

public final class TransferService extends Service {
    private static final int NOTICE = 100;
    private static final int REQ_OPEN = 0;
    private static final int REQ_PAUSE = 101;
    private static final int REQ_RESUME = 102;
    private static final String CHANNEL = "transfers";
    private static final String ACTION_PAUSE_ALL = "app.maobu.fetch.ACTION_PAUSE_ALL";
    private static final String ACTION_RESUME_ALL = "app.maobu.fetch.ACTION_RESUME_ALL";
    static final String ACTION_OPEN_TASK = "app.maobu.fetch.OPEN_TASK";
    static final String ACTION_SHARE_TASK = "app.maobu.fetch.SHARE_TASK";
    static final String EXTRA_TASK_ID = "task";
    private static final long WAKE_LOCK_TIMEOUT_MS = 10 * 60 * 1000L;
    private static TransferService running;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private PowerManager.WakeLock wakeLock;
    private int lastCount = -1;
    private int lastPaused = -1;
    private long lastNotifyAt;
    private long pauseGraceUntil;
    private boolean stopping;
    private static long nextStartAttempt;
    static boolean isRunning() { return running != null && !running.stopping; }
    private final Runnable idle = () -> {
        if (TransferRuntime.active == 0) {
            stopping = true;
            stopSelf();
        }
    };

    static void ensure(Context context) {
        long now = SystemClock.elapsedRealtime();
        if ((running != null && !running.stopping) || now < nextStartAttempt) return;
        try {
            context.startForegroundService(new Intent(context, TransferService.class));
        } catch (IllegalStateException | SecurityException denied) {
            nextStartAttempt = now + 5000;
            String message = "系统暂未允许后台下载，请保持猫步下载器在前台";
            TransferRuntime.fault = message;
            if (MainActivity.visible) {
                String warning = AndroidUiLanguage.resources(context).getString(R.string.transfer_background_denied);
                android.widget.Toast.makeText(context, warning, android.widget.Toast.LENGTH_LONG).show();
            }
        }
    }

    static void onQueueChanged(Context context) {
        if (running != null && !running.stopping) running.refresh(false);
        else if (TransferRuntime.active > 0 && MainActivity.visible) ensure(context);
    }

    static void onLanguageChanged(Context context) {
        syncChannel(context, false);
        if (running != null) {
            running.getSystemService(NotificationManager.class).notify(NOTICE, running.notification());
        }
    }

    private static void syncChannel(Context context, boolean create) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        String label = AndroidUiLanguage.resources(context).getString(R.string.transfer_channel);
        TransferNotices.syncChannel(manager, CHANNEL, label, NotificationManager.IMPORTANCE_LOW, create);
    }

    @Override public void onCreate() {
        super.onCreate();
        running = this;
        syncChannel(this, true);
        startForeground(NOTICE, notification());
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        stopping = false;
        handler.removeCallbacks(idle);
        String action = intent == null ? null : intent.getAction();
        if (ACTION_PAUSE_ALL.equals(action)) {
            pauseGraceUntil = SystemClock.elapsedRealtime() + 20_000L;
            TransferRuntime.pauseTransfers();
        } else if (ACTION_RESUME_ALL.equals(action)) {
            pauseGraceUntil = 0L;
            TransferRuntime.resumeTransfers(this);
        }
        refresh(true);
        return START_NOT_STICKY;
    }

    private Notification notification() {
        PendingIntent open = PendingIntent.getActivity(this, REQ_OPEN, new Intent(this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        int count = TransferRuntime.active;
        int live = TransferRuntime.liveActive;
        long speed = TransferRuntime.totalSpeed;
        long done = TransferRuntime.activeDownloaded;
        long total = TransferRuntime.activeTotal;
        int paused = TransferRuntime.resumablePaused;

        Resources strings = AndroidUiLanguage.resources(this);
        String title = strings.getString(live > 0 ? R.string.transfer_live_title : R.string.transfer_brand);
        String body;
        Notification.Builder builder = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.stat_sys_download)
                .setContentTitle(title)
                .setOnlyAlertOnce(true)
                .setOngoing(count > 0)
                .setContentIntent(open);

        if (count > 0) {
            if (total > 0) {
                int percent = (int) Math.max(0L, Math.min(100L, (done * 100L) / total));
                builder.setProgress(100, percent, false);
                body = strings.getQuantityString(R.plurals.transfer_progress, count, count, formatRate(speed), percent);
            } else {
                builder.setProgress(0, 0, true);
                body = strings.getQuantityString(live > 0 ? R.plurals.transfer_recordings : R.plurals.transfer_active, count, count)
                        + (speed > 0 ? " · " + formatRate(speed) : "")
                        + (done > 0 ? " · " + formatSize(done) : "");
            }
            PendingIntent pauseIntent = PendingIntent.getService(this, REQ_PAUSE,
                    new Intent(this, TransferService.class).setAction(ACTION_PAUSE_ALL),
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            builder.addAction(new Notification.Action.Builder(
                    Icon.createWithResource(this, android.R.drawable.ic_media_pause),
                    strings.getString(R.string.transfer_pause_all), pauseIntent).build());
        } else if (paused > 0) {
            builder.setProgress(0, 0, false);
            body = strings.getQuantityString(R.plurals.transfer_paused, paused, paused);
            PendingIntent resumeIntent = PendingIntent.getService(this, REQ_RESUME,
                    new Intent(this, TransferService.class).setAction(ACTION_RESUME_ALL),
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            builder.addAction(new Notification.Action.Builder(
                    Icon.createWithResource(this, android.R.drawable.ic_media_play),
                    strings.getString(R.string.transfer_resume), resumeIntent).build());
        } else {
            builder.setProgress(0, 0, false);
            body = strings.getString(R.string.transfer_preparing);
        }
        return builder.setContentText(body).build();
    }

    private void syncWakeLock(boolean active) {
        try {
            if (active) {
                if (wakeLock == null) {
                    PowerManager pm = getSystemService(PowerManager.class);
                    if (pm != null) {
                        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MaobuFetch:Transfer");
                        wakeLock.setReferenceCounted(false);
                    }
                }
                if (wakeLock != null) wakeLock.acquire(WAKE_LOCK_TIMEOUT_MS);
            } else if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (RuntimeException ignored) { /* OEM power restrictions must not crash active transfers. */ }
    }

    private void refresh(boolean force) {
        handler.removeCallbacks(idle);
        int count = TransferRuntime.active;
        int paused = TransferRuntime.resumablePaused;
        long now = SystemClock.elapsedRealtime();
        syncWakeLock(count > 0);
        if (count == 0) {
            long delay = pauseGraceUntil > now && paused > 0 ? (pauseGraceUntil - now) : 5000L;
            handler.postDelayed(idle, delay);
        } else {
            pauseGraceUntil = 0L;
        }
        boolean stateChanged = count != lastCount || paused != lastPaused;
        if (force || stateChanged || (count > 0 && now - lastNotifyAt >= 900L)) {
            getSystemService(NotificationManager.class).notify(NOTICE, notification());
            lastCount = count;
            lastPaused = paused;
            lastNotifyAt = now;
        }
    }

    private static String formatRate(long bytesPerSecond) {
        return formatSize(bytesPerSecond) + "/s";
    }

    private static String formatSize(long bytes) {
        if (bytes <= 0) return "0 B";
        String[] units = {"B", "KB", "MB", "GB"};
        double value = bytes;
        int unit = 0;
        while (value >= 1024.0 && unit < units.length - 1) { value /= 1024.0; unit++; }
        return String.format(Locale.ROOT, unit == 0 ? "%.0f %s" : "%.1f %s", value, units[unit]);
    }

    @Override public void onTimeout(int startId, int type) {
        stopping = true;
        syncWakeLock(false);
        TransferRuntime.pauseTransfers();
        stopSelf();
    }

    @Override public void onDestroy() {
        handler.removeCallbacks(idle);
        syncWakeLock(false);
        running = null;
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
