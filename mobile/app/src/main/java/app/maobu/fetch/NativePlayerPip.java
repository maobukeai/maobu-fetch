package app.maobu.fetch;

import android.app.PendingIntent;
import android.app.PictureInPictureParams;
import android.app.RemoteAction;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.graphics.Rect;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.util.Rational;
import android.view.View;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** Manages Android Picture-in-Picture RemoteActions, auto-enter params, and broadcast handling. */
final class NativePlayerPip {
    static final String ACTION_CONTROL = "app.maobu.fetch.PIP_CONTROL";
    static final String EXTRA_CMD = "cmd";
    static final String CMD_REW = "rew";
    static final String CMD_TOGGLE = "toggle";
    static final String CMD_FWD = "fwd";

    private static final int REQ_REW = 9101;
    private static final int REQ_TOGGLE = 9102;
    private static final int REQ_FWD = 9103;

    interface Listener {
        void onPipAction(String cmd);
    }

    private BroadcastReceiver receiver;
    private boolean registered;

    void register(MainActivity activity, Listener listener) {
        if (registered || activity == null) return;
        receiver = new BroadcastReceiver() {
            @Override public void onReceive(Context context, Intent intent) {
                if (intent == null || !ACTION_CONTROL.equals(intent.getAction())) return;
                String cmd = intent.getStringExtra(EXTRA_CMD);
                if (cmd != null && listener != null) listener.onPipAction(cmd);
            }
        };
        IntentFilter filter = new IntentFilter(ACTION_CONTROL);
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                activity.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                activity.registerReceiver(receiver, filter);
            }
            registered = true;
        } catch (RuntimeException ignored) {
            receiver = null;
        }
    }

    void unregister(MainActivity activity) {
        if (!registered || receiver == null || activity == null) return;
        try {
            activity.unregisterReceiver(receiver);
        } catch (RuntimeException ignored) {
        } finally {
            receiver = null;
            registered = false;
        }
    }

    boolean enterPip(
            MainActivity activity,
            View sourceView,
            int videoWidth,
            int videoHeight,
            boolean playing,
            boolean autoEnterAllowed
    ) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
        if (!canSupportPip(activity)) return false;
        try {
            PictureInPictureParams params = buildParams(
                    activity, sourceView, videoWidth, videoHeight, playing, autoEnterAllowed, true
            );
            return activity.enterPictureInPictureMode(params);
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    void updateParams(
            MainActivity activity,
            View sourceView,
            boolean hasVideo,
            int videoWidth,
            int videoHeight,
            boolean playing,
            boolean autoEnterAllowed
    ) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        if (!canSupportPip(activity)) return;
        try {
            PictureInPictureParams params = buildParams(
                    activity, sourceView, videoWidth, videoHeight, playing, hasVideo && autoEnterAllowed, hasVideo
            );
            activity.setPictureInPictureParams(params);
        } catch (RuntimeException ignored) {
        }
    }

    private static boolean canSupportPip(MainActivity activity) {
        if (activity == null || activity.isDestroyed() || activity.isFinishing()) return false;
        return activity.getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE);
    }

    private static PictureInPictureParams buildParams(
            MainActivity activity,
            View sourceView,
            int videoWidth,
            int videoHeight,
            boolean playing,
            boolean autoEnterAllowed,
            boolean includeActions
    ) {
        double ratio = (videoWidth > 0 && videoHeight > 0)
                ? ((double) videoWidth / (double) videoHeight)
                : (16.0 / 9.0);
        double clamped = Math.max(0.42, Math.min(2.38, ratio));
        Rational rational = new Rational((int) Math.round(clamped * 1000.0), 1000);
        PictureInPictureParams.Builder builder = new PictureInPictureParams.Builder()
                .setAspectRatio(rational);
        if (includeActions) {
            builder.setActions(buildActions(activity, playing));
        } else {
            builder.setActions(Collections.emptyList());
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            builder.setAutoEnterEnabled(autoEnterAllowed);
            if (includeActions && sourceView != null && sourceView.isAttachedToWindow()) {
                Rect hint = new Rect();
                if (sourceView.getGlobalVisibleRect(hint) && !hint.isEmpty()) {
                    builder.setSourceRectHint(hint);
                }
            }
        }
        return builder.build();
    }

    private static List<RemoteAction> buildActions(MainActivity activity, boolean playing) {
        List<RemoteAction> actions = new ArrayList<>(3);
        actions.add(makeAction(activity, REQ_REW, CMD_REW, android.R.drawable.ic_media_rew, "快退 10 秒"));
        actions.add(makeAction(
                activity,
                REQ_TOGGLE,
                CMD_TOGGLE,
                playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                playing ? "暂停" : "播放"
        ));
        actions.add(makeAction(activity, REQ_FWD, CMD_FWD, android.R.drawable.ic_media_ff, "快进 10 秒"));
        return actions;
    }

    private static RemoteAction makeAction(
            MainActivity activity,
            int requestCode,
            String cmd,
            int iconRes,
            String title
    ) {
        Intent intent = new Intent(ACTION_CONTROL)
                .setPackage(activity.getPackageName())
                .putExtra(EXTRA_CMD, cmd);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pending = PendingIntent.getBroadcast(activity, requestCode, intent, flags);
        Icon icon = Icon.createWithResource(activity, iconRes);
        return new RemoteAction(icon, title, title, pending);
    }
}
