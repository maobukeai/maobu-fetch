package app.maobu.fetch;

import android.app.Dialog;
import android.app.Instrumentation;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.DisplayCutout;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.webkit.WebView;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import static app.maobu.fetch.EngineSmokeRunner.check;

/** Proves on real screen pixel coordinates that WebView and full-screen Dialogs sit strictly below status bar & cutout. */
final class SafeAreaChecks {
    static void run(Instrumentation test, Bundle result) throws Exception {
        Intent launch = new Intent(test.getTargetContext(), MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        MainActivity activity = (MainActivity) test.startActivitySync(launch);
        try {
            int statusBarPx = statusBarHeight(activity);
            check(statusBarPx > 0, "系统 status_bar_height 必须大于 0，实测=" + statusBarPx);

            int[] initial = awaitPositioned(test, activity, statusBarPx);
            int expectedFloor = Math.max(statusBarPx, initial[1]);
            check(initial[0] >= expectedFloor,
                    "初始 WebView 物理顶边落入状态栏/挖孔区：webTop=" + initial[0] + " < floor=" + expectedFloor);
            int[] snap = snapshot(test, activity);
            check(snap[0] >= expectedFloor && snap[2] >= expectedFloor,
                    "safeInsetsSnapshot 顶边不足：topPx=" + snap[0] + ", webTopPx=" + snap[2] + ", floor=" + expectedFloor);

            // Enter landscape immersive fullscreen, then return to portrait and assert physical restoration.
            test.runOnMainSync(() -> activity.applyOrientation("landscape", true));
            SystemClock.sleep(900);
            test.runOnMainSync(() -> activity.applyOrientation("portrait", false));
            int[] restored = awaitPortraitPositioned(test, activity, statusBarPx);
            int restoredFloor = Math.max(statusBarHeight(activity), restored[1]);
            check(restored[0] >= restoredFloor && restoredFloor > 0,
                    "横屏沉浸切回竖屏后 WebView 物理顶边未复位：webTop=" + restored[0] + " < floor=" + restoredFloor);

            // Verify full-screen official page Dialog also respects status bar & cutout safe area.
            int dialogHeadingTop = measureFullScreenDialog(test, activity, expectedFloor);
            check(dialogHeadingTop >= expectedFloor,
                    "全屏官方弹窗标题落入状态栏/挖孔区：headingTop=" + dialogHeadingTop + " < floor=" + expectedFloor);

            result.putInt("statusBarPx", statusBarPx);
            result.putInt("insetsTopPx", initial[1]);
            result.putInt("expectedFloorPx", expectedFloor);
            result.putInt("webTopOnScreenPx", initial[0]);
            result.putInt("returnedWebTopOnScreenPx", restored[0]);
            result.putInt("dialogHeadingTopOnScreenPx", dialogHeadingTop);
            result.putInt("snapshotTopPx", snap[0]);
            result.putInt("snapshotBottomPx", snap[1]);
            result.putString("result",
                    "Physical safe-area verified: webTop=" + initial[0]
                            + "px, restored=" + restored[0]
                            + "px, dialogTop=" + dialogHeadingTop
                            + "px >= floor=" + expectedFloor + "px (statusBar=" + statusBarPx
                            + "px, insetsTop=" + initial[1] + "px)");
        } finally {
            test.runOnMainSync(activity::finish);
        }
    }

    private static int statusBarHeight(MainActivity activity) {
        int id = activity.getResources().getIdentifier("status_bar_height", "dimen", "android");
        return id > 0 ? activity.getResources().getDimensionPixelSize(id) : 0;
    }

    private static int[] snapshot(Instrumentation test, MainActivity activity) {
        AtomicReference<int[]> ref = new AtomicReference<>(new int[]{0, 0, 0});
        test.runOnMainSync(() -> ref.set(activity.safeInsetsSnapshot()));
        return ref.get();
    }

    private static int[] awaitPortraitPositioned(Instrumentation test, MainActivity activity, int minFloor) {
        long deadline = SystemClock.elapsedRealtime() + 8000;
        int webTop = 0;
        int insetsTop = 0;
        while (SystemClock.elapsedRealtime() < deadline) {
            AtomicInteger topRef = new AtomicInteger();
            AtomicInteger insetRef = new AtomicInteger();
            AtomicInteger portraitRef = new AtomicInteger();
            test.runOnMainSync(() -> {
                WebView web = activity.primaryWebView();
                if (web != null && web.getHeight() > web.getWidth()) {
                    int[] loc = new int[2];
                    web.getLocationOnScreen(loc);
                    topRef.set(loc[1]);
                    portraitRef.set(1);
                }
                insetRef.set(readTopInset(activity.getWindow().getDecorView()));
            });
            webTop = topRef.get();
            insetsTop = insetRef.get();
            int floor = Math.max(minFloor, insetsTop);
            if (portraitRef.get() == 1 && floor > 0 && webTop >= floor) {
                return new int[]{webTop, insetsTop};
            }
            SystemClock.sleep(150);
        }
        return new int[]{webTop, insetsTop};
    }

    private static int[] awaitPositioned(Instrumentation test, MainActivity activity, int minFloor) {
        long deadline = SystemClock.elapsedRealtime() + 8000;
        int webTop = 0;
        int insetsTop = 0;
        while (SystemClock.elapsedRealtime() < deadline) {
            AtomicInteger topRef = new AtomicInteger();
            AtomicInteger insetRef = new AtomicInteger();
            AtomicInteger heightRef = new AtomicInteger();
            test.runOnMainSync(() -> {
                WebView web = activity.primaryWebView();
                if (web != null && web.getHeight() > 0) {
                    int[] loc = new int[2];
                    web.getLocationOnScreen(loc);
                    topRef.set(loc[1]);
                    heightRef.set(web.getHeight());
                }
                insetRef.set(readTopInset(activity.getWindow().getDecorView()));
            });
            webTop = topRef.get();
            insetsTop = insetRef.get();
            if (heightRef.get() > 0 && webTop >= Math.max(minFloor, insetsTop)) {
                return new int[]{webTop, insetsTop};
            }
            SystemClock.sleep(150);
        }
        return new int[]{webTop, insetsTop};
    }

    private static int measureFullScreenDialog(Instrumentation test, MainActivity activity, int minFloor) {
        AtomicReference<Dialog> dialogRef = new AtomicReference<>();
        AtomicReference<TextView> headingRef = new AtomicReference<>();
        test.runOnMainSync(() -> {
            LinearLayout layout = new LinearLayout(activity);
            layout.setOrientation(LinearLayout.VERTICAL);
            TextView heading = new TextView(activity);
            heading.setText("官方安全区实测弹窗");
            layout.addView(heading, new LinearLayout.LayoutParams(-1, -2));
            Dialog dialog = new Dialog(activity);
            dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
            dialog.setContentView(layout, new ViewGroup.LayoutParams(-1, -1));
            dialog.show();
            if (dialog.getWindow() != null) dialog.getWindow().setLayout(-1, -1);
            LocalPage.applyDialogSafeInsets(activity, layout);
            dialogRef.set(dialog);
            headingRef.set(heading);
        });
        try {
            long deadline = SystemClock.elapsedRealtime() + 4000;
            int top = 0;
            while (SystemClock.elapsedRealtime() < deadline) {
                AtomicInteger ref = new AtomicInteger();
                test.runOnMainSync(() -> {
                    TextView h = headingRef.get();
                    if (h != null && h.getHeight() > 0) {
                        int[] loc = new int[2];
                        h.getLocationOnScreen(loc);
                        ref.set(loc[1]);
                    }
                });
                top = ref.get();
                if (top >= minFloor) return top;
                SystemClock.sleep(120);
            }
            return top;
        } finally {
            test.runOnMainSync(() -> {
                Dialog d = dialogRef.get();
                if (d != null && d.isShowing()) d.dismiss();
            });
        }
    }

    @SuppressWarnings("deprecation")
    private static int readTopInset(View decor) {
        if (decor == null) return 0;
        WindowInsets insets = decor.getRootWindowInsets();
        if (insets == null) return 0;
        if (Build.VERSION.SDK_INT >= 30) {
            int mask = WindowInsets.Type.statusBars() | WindowInsets.Type.displayCutout();
            return Math.max(insets.getInsets(mask).top, insets.getInsetsIgnoringVisibility(mask).top);
        }
        int top = insets.getSystemWindowInsetTop();
        if (Build.VERSION.SDK_INT >= 28) {
            DisplayCutout cutout = insets.getDisplayCutout();
            if (cutout != null) top = Math.max(top, cutout.getSafeInsetTop());
        }
        return top;
    }
}
