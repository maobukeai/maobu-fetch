package app.maobu.fetch;

import android.Manifest;
import android.app.Activity;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends Activity implements TransferRuntime.Observer {
    final ExecutorService io = Executors.newCachedThreadPool();
    static volatile boolean visible;
    private LocalPage.SafeShell shell;
    private WebView web;
    private boolean ready;
    private boolean destroyed;
    private boolean handledTelegramShare;
    private boolean handledLaunchIntent;
    private final java.util.List<android.app.Dialog> activeDialogs = new java.util.ArrayList<>();
    private String themeMode = "system";
    private boolean immersiveMode;
    private boolean externalIntentPending;
    static final int REQ_LAN_QR_SCAN = 4401;
    private int pendingQrScanId = -1;
    private final PendingIncoming incoming = new PendingIncoming();
    DocumentActions documents;
    DownloadDirectories directories;
    NativeMediaPlayer nativePlayer;
    TelegramAttachmentImports telegramImports;
    ClipboardLinks clipLinks;
    private MobileCommands commands;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        clipLinks = new ClipboardLinks(this);
        documents = new DocumentActions(this);
        documents.restore(state);
        directories = new DownloadDirectories(this);
        telegramImports = new TelegramAttachmentImports(this);
        telegramImports.restore(state);
        commands = new MobileCommands(this);
        try {
            web = LocalPage.create(this, new Bridge());
        } catch (android.util.AndroidRuntimeException unavailable) {
            NativePlayerExtras.showWebViewUnavailable(this);
            return;
        }
        shell = LocalPage.mountSafeRoot(this, web,
                () -> immersiveMode || (Build.VERSION.SDK_INT >= 26 && isInPictureInPictureMode()));
        nativePlayer = new NativeMediaPlayer(this, shell, web);
        themeMode = MobileCommands.normalizeTheme(getSharedPreferences(MobileCommands.PREFS, MODE_PRIVATE)
                .getString(MobileCommands.KEY_THEME_MODE, "system"));
        colors();
        shell.root.requestApplyInsets();
        handledTelegramShare = state != null && state.getBoolean("handledTelegramShare");
        handledLaunchIntent = state != null && state.getBoolean("handledLaunchIntent");
        if (state != null && state.containsKey("incomingLanDrop")) onLanDropUri(state.getString("incomingLanDrop"));
        else if (state != null && state.containsKey("incomingText")) onSharedText(state.getString("incomingText"));
        else if (!handledTelegramShare && !handledLaunchIntent) {
            acceptIntent(getIntent());
            handledLaunchIntent = true;
        }
        web.loadUrl(LocalPage.HOME);
    }

    public void trackDialog(android.app.Dialog dialog) {
        if (dialog == null) return;
        synchronized (activeDialogs) {
            activeDialogs.add(dialog);
        }
    }

    public void untrackDialog(android.app.Dialog dialog) {
        if (dialog == null) return;
        synchronized (activeDialogs) {
            activeDialogs.remove(dialog);
        }
    }

    public WebView primaryWebView() { return web; }
    public JSONObject nativePlayerState() { return nativePlayer == null ? new JSONObject() : nativePlayer.stateSnapshot(); }
    boolean isImmersiveMode() { return immersiveMode; }
    boolean isExternalIntentPending() { return externalIntentPending; }
    void markExternalIntentPending() {
        externalIntentPending = true;
        if (nativePlayer != null) nativePlayer.syncPipParams();
    }
    void clearExternalIntentPending() {
        if (!externalIntentPending) return;
        externalIntentPending = false;
        if (nativePlayer != null) nativePlayer.syncPipParams();
    }
    void refreshSystemBars() { colors(); }

    public int[] safeInsetsSnapshot() {
        int top = shell == null ? 0 : shell.topPx;
        int bottom = shell == null ? 0 : shell.bottomPx;
        int webTop = top;
        if (web != null && web.isAttachedToWindow()) {
            int[] loc = new int[2];
            web.getLocationOnScreen(loc);
            if (loc[1] > 0 || web.getHeight() > 0) webTop = loc[1];
        }
        return new int[]{ top, bottom, webTop };
    }

    void applyThemeMode(String mode) {
        themeMode = MobileCommands.normalizeTheme(mode);
        colors();
    }

    void applyOrientation(String mode, boolean immersive) {
        immersiveMode = immersive;
        NativePlayerExtras.applyWindowOrientation(this, mode, immersive);
        colors();
        if (shell != null) { shell.root.requestApplyInsets(); shell.root.post(shell.root::requestApplyInsets); }
        if (nativePlayer != null) nativePlayer.onViewportChanged();
        if ("landscape".equals(mode) || "portrait".equals(mode)) emitOrientation("landscape".equals(mode));
    }

    private void emitEvent(String name, JSONObject payload) {
        if (!ready || destroyed) return;
        try { events(new JSONArray().put(NativeEngine.args("name", name, "payload", payload))); }
        catch (Exception ignored) {}
    }

    private void emitOrientation(boolean landscape) {
        try { emitEvent("orientation-changed", NativeEngine.args("landscape", landscape)); }
        catch (Exception ignored) {}
    }

    private void colors() {
        LocalPage.applySystemBars(this, shell, web, themeMode, immersiveMode,
                nativePlayer != null && nativePlayer.isActive());
    }

    @Override public void onConfigurationChanged(Configuration next) {
        super.onConfigurationChanged(next);
        colors();
        if (shell != null) { shell.root.requestApplyInsets(); shell.root.post(shell.root::requestApplyInsets); }
        if (nativePlayer != null) nativePlayer.onViewportChanged();
        emitOrientation(next.orientation == Configuration.ORIENTATION_LANDSCAPE);
    }

    @Override protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (externalIntentPending) return;
        if (nativePlayer != null && nativePlayer.canAutoEnterPip() && !isInPictureInPictureMode()) {
            nativePlayer.enterPipInternal();
        }
    }

    @Override public void onPictureInPictureModeChanged(boolean isInPip, Configuration next) {
        super.onPictureInPictureModeChanged(isInPip, next);
        if (isInPip) {
            if (shell != null) AppUpdater.setSpacers(shell, 0, 0, 0, 0);
        } else if (!isFinishing() && !destroyed) {
            colors();
            if (shell != null) { shell.root.requestApplyInsets(); shell.root.post(shell.root::requestApplyInsets); }
        }
        try { emitEvent("pip-changed", NativeEngine.args("active", isInPip)); } catch (Exception ignored) {}
        if (nativePlayer != null) {
            nativePlayer.scheduleViewportRefresh();
            if (!isInPip && shell != null) {
                shell.root.post(() -> {
                    if (!visible && nativePlayer != null) nativePlayer.onActivityPause();
                });
            }
        }
    }

    @Override public void onNewIntent(Intent intent) { super.onNewIntent(intent); setIntent(intent); acceptIntent(intent); }
    @Override protected void onStart() {
        super.onStart();
        visible = true;
        if (ready) {
            TransferRuntime.observer = this;
            try { events(new JSONArray().put(NativeEngine.args("name", "snapshot", "payload", TransferRuntime.snapshot()))); }
            catch (org.json.JSONException impossible) { throw new IllegalStateException(impossible); }
            TransferRuntime.refreshNetwork();
            if (clipLinks != null) clipLinks.focus(hasWindowFocus());
        }
        TransferService.onQueueChanged(this);
    }

    @Override protected void onResume() {
        super.onResume();
        clearExternalIntentPending();
        if (ready && !destroyed) {
            evaluate("window.dispatchEvent(new Event('maobu-notification-resumed'))");
            if (clipLinks != null) clipLinks.focus(hasWindowFocus());
        }
    }

    @Override protected void onPause() {
        if (nativePlayer != null && !isInPictureInPictureMode()) nativePlayer.onActivityPause();
        super.onPause();
    }

    @Override protected void onStop() {
        visible = false;
        if (nativePlayer != null) nativePlayer.onActivityPause();
        clipLinks.stopped();
        if (TransferRuntime.observer == this) TransferRuntime.observer = null;
        super.onStop();
    }

    @Override public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused && immersiveMode) colors();
        if (clipLinks != null) clipLinks.focus(focused);
    }

    boolean canReadClipboard() { return ready && visible && !destroyed; }
    void onClipboardLinks(String links) {
        try { deliver(NativeEngine.args("clipboard", true, "text", links)); }
        catch (org.json.JSONException impossible) { throw new IllegalStateException(impossible); }
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        documents.save(state);
        telegramImports.save(state);
        if (handledTelegramShare) state.putBoolean("handledTelegramShare", true);
        if (handledLaunchIntent) state.putBoolean("handledLaunchIntent", true);
        JSONObject entry = incoming.restorable();
        if (entry != null && entry.has("lanDrop")) state.putString("incomingLanDrop", entry.optString("lanDrop"));
        else if (entry != null && entry.has("text")) state.putString("incomingText", entry.optString("text"));
    }
    @Override protected void onDestroy() {
        destroyed = true;
        java.util.List<android.app.Dialog> toDismiss;
        synchronized (activeDialogs) {
            toDismiss = new java.util.ArrayList<>(activeDialogs);
            activeDialogs.clear();
        }
        for (android.app.Dialog dialog : toDismiss) {
            try { if (dialog.isShowing()) dialog.dismiss(); } catch (Exception ignored) {}
        }
        if (nativePlayer != null) nativePlayer.releaseImmediate();
        documents.close();
        LocalPage.clearPreviews();
        commands.close();
        if (TransferRuntime.observer == this) TransferRuntime.observer = null;
        io.shutdown();
        if (web != null) {
            web.removeJavascriptInterface("Maobu");
            web.destroy();
        }
        super.onDestroy();
    }

    private void acceptIntent(Intent intent) {
        if (intent == null) return;
        if (NativePlayerExtras.handleNotificationAction(this, intent)) return;
        String action = intent.getAction();
        if (TransferNotices.ACTION_DETAILS.equals(action)) {
            clipLinks.sharedIntent();
            try { deliver(NativeEngine.args("taskId", intent.getStringExtra(TransferService.EXTRA_TASK_ID))); }
            catch (org.json.JSONException impossible) { throw new IllegalStateException(impossible); }
            setIntent(new Intent(this, MainActivity.class));
            return;
        }
        boolean send = Intent.ACTION_SEND.equals(action);
        boolean sendMultiple = Intent.ACTION_SEND_MULTIPLE.equals(action);
        boolean processText = Intent.ACTION_PROCESS_TEXT.equals(action);
        if (!send && !sendMultiple && !processText && !Intent.ACTION_VIEW.equals(action)) return;
        clipLinks.sharedIntent();
        if (processText) {
            acceptSharedText(SharedDownloadText.read(intent));
            setIntent(new Intent(this, MainActivity.class));
            return;
        }
        if (Intent.ACTION_VIEW.equals(action)) {
            Uri viewData = intent.getData();
            if (viewData != null && "maobu-lan".equalsIgnoreCase(viewData.getScheme())) {
                onLanDropUri(viewData.toString());
                setIntent(new Intent(this, MainActivity.class));
                return;
            }
        }
        if (!sendMultiple && "application/x-bittorrent".equals(intent.getType())) {
            Uri uri = send ? intent.getParcelableExtra(Intent.EXTRA_STREAM) : intent.getData();
            if (uri != null) io.execute(() -> {
                try { deliver(NativeEngine.args("torrent", documents.stage(documents.torrent(uri)))); }
                catch (Exception e) { shareError(); }
            });
        } else if (send || sendMultiple) {
            acceptSharedContent(intent);
        } else {
            String text = intent.getDataString();
            if (text != null) onSharedText(text);
        }
        setIntent(new Intent(this, MainActivity.class));
    }

    private void acceptSharedContent(Intent intent) {
        SharedDownloadText.Result shared = SharedDownloadText.read(intent);
        if (TelegramSharedAttachments.accept(this, intent, shared.hasContent())) {
            handledTelegramShare = true;
            return;
        }
        acceptSharedText(shared);
    }

    private void acceptSharedText(SharedDownloadText.Result shared) {
        if (shared.error != null) {
            try { deliver(NativeEngine.args("error", shared.error)); }
            catch (org.json.JSONException impossible) { throw new IllegalStateException(impossible); }
        } else if (!shared.text.isEmpty()) {
            onSharedText(shared.text);
        }
    }

    private void onLanDropUri(String uri) {
        try { if (uri != null) deliver(NativeEngine.args("lanDrop", uri.substring(0, Math.min(2048, uri.length())))); }
        catch (Exception e) { shareError(); }
    }

    private void onSharedText(String text) {
        try { if (text != null) deliver(NativeEngine.args("text", text.substring(0, Math.min(65536, text.length())))); }
        catch (Exception e) { shareError(); }
    }

    private void shareError() {
        try { deliver(NativeEngine.args("error", "分享文件不可读取，请从新建下载中选择种子")); }
        catch (org.json.JSONException impossible) { throw new IllegalStateException(impossible); }
    }

    void deliver(JSONObject input) {
        runOnUiThread(() -> {
            if (destroyed) return;
            if (!ready) incoming.add(input);
            else evaluate("window.maobuIncoming(" + input + ")");
        });
    }

    private void evaluate(String javascript) {
        runOnUiThread(() -> { if (!destroyed) web.evaluateJavascript(javascript, null); });
    }

    void done(int id, Object value) { reply(id, true, value); }
    void fail(int id, String error) { reply(id, false, error); }
    void documentNotice(String message) {
        runOnUiThread(() -> android.widget.Toast.makeText(getApplicationContext(), message,
                android.widget.Toast.LENGTH_LONG).show());
    }
    private void reply(int id, boolean ok, Object value) {
        if (id < 0) { if (!ok && value != null) documentNotice(String.valueOf(value)); return; }
        try {
            JSONObject result = NativeEngine.args("ok", ok, ok ? "value" : "error", value == null ? JSONObject.NULL : value);
            evaluate("window.maobuReply(" + id + "," + result + ")");
        } catch (Exception e) {
            evaluate("window.maobuReply(" + id + ",{ok:false,error:'返回结果无效'})");
        }
    }

    @Override public void events(JSONArray events) {
        if (ready) evaluate("window.maobuEvents(" + events + ")");
    }

    @Override public void previewCompleted(String taskId) {
        if (!visible || !hasWindowFocus() || isInPictureInPictureMode()) return;
        try { emitEvent("preview-completed", NativeEngine.args("id", taskId)); }
        catch (org.json.JSONException impossible) { throw new IllegalStateException(impossible); }
    }

    void startTransfer() {
        if (!visible || isFinishing() || destroyed) return;
        TransferService.ensure(this);
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED &&
                !getPreferences(0).getBoolean("notificationAsked", false)) {
            getPreferences(0).edit().putBoolean("notificationAsked", true).apply();
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 10);
        }
    }

    void bootstrap(int id) {
        TransferRuntime.commands.execute(() -> {
            try {
                TransferRuntime.init(getApplicationContext());
                JSONObject recovery = TransferRuntime.startupRecovery();
                JSONObject settings = (JSONObject) NativeEngine.run("settings_get", new JSONObject());
                String openFileAction = "system".equals(settings.optString("open_file_action")) ? "system" : "builtin";
                String language = "en".equals(settings.optString("language")) ? "en" : "zh-CN";
                runOnUiThread(() -> {
                    try {
                        TransferRuntime.observer = this;
                        String version = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
                        JSONObject entry = incoming.first();
                        if (entry == null) entry = telegramImports.resume();
                        TransferNetwork.State network = TransferRuntime.currentNetwork();
                        int[] snap = safeInsetsSnapshot();
                        JSONObject safeInsets = NativeEngine.args("topPx", snap[0], "bottomPx", snap[1], "webTopPx", snap[2]);
                        done(id, NativeEngine.args("tasks", TransferRuntime.snapshot(), "incoming", entry,
                                "incomingQueue", incoming.afterFirst(), "version", version,
                                "online", network.online, "metered", network.metered, "theme_mode", themeMode,
                                "openFileAction", openFileAction, "language", language,
                                "safeInsets", safeInsets, "warning", TransferRuntime.fault, "startup_recovery", recovery));
                        ready = true;
                        incoming.clear();
                        clipLinks.focus(hasWindowFocus());
                        TransferRuntime.refreshNetwork();
                        TransferService.onQueueChanged(this);
                    } catch (Exception e) { fail(id, "无法读取应用信息"); }
                });
            } catch (LinkageError e) { fail(id, "设备无法加载下载内核，请重新安装匹配架构的 APK"); }
            catch (Exception e) { fail(id, e.getMessage()); }
        });
    }

    @Override public void onBackPressed() {
        if (web == null) { super.onBackPressed(); return; }
        web.evaluateJavascript("typeof window.maobuBack === 'function' && window.maobuBack()", value -> {
            if (!"true".equals(value)) super.onBackPressed();
        });
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        clearExternalIntentPending();
        super.onActivityResult(request, result, data);
        if (request == DocumentActions.PICK || request == DocumentActions.SAVE
                || request == DocumentActions.PICK_JSON || request == DocumentActions.SAVE_JSON
                || request == DocumentActions.SAVE_PNG || request == DocumentActions.PICK_VIDEOS || request == DocumentActions.PICK_IMAGES
                || request == DocumentActions.PICK_SUBTITLE || request == DocumentActions.SAVE_DIAGNOSTICS) {
            documents.result(request, result, data);
        } else if (request == DownloadDirectories.PICK_GLOBAL || request == DownloadDirectories.PICK_TASK) {
            directories.onResult(request, result, data);
        } else if (request == TelegramAttachmentImports.PICK) {
            telegramImports.result(result, data);
        } else if (request == REQ_LAN_QR_SCAN) {
            finishLanDropQrScan(result, data);
        }
    }

    void startLanDropQrScan(int id) {
        if (!getPackageManager().hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) {
            fail(id, "当前设备未检测到可用相机，请改为粘贴二维码链接");
            return;
        }
        if (pendingQrScanId >= 0) {
            try { done(pendingQrScanId, NativeEngine.args("uri", "", "cancelled", true)); }
            catch (Exception ignored) {}
        }
        pendingQrScanId = id;
        markExternalIntentPending();
        startActivityForResult(new Intent(this, LanDropScannerActivity.class), REQ_LAN_QR_SCAN);
    }

    private void finishLanDropQrScan(int result, Intent data) {
        int reqId = pendingQrScanId;
        pendingQrScanId = -1;
        if (reqId < 0) return;
        try {
            if (result == RESULT_OK && data != null) {
                String uri = data.getStringExtra(LanDropScannerActivity.EXTRA_URI);
                if (uri != null && !uri.trim().isEmpty()) {
                    done(reqId, NativeEngine.args("uri", uri.trim(), "cancelled", false));
                    return;
                }
            }
            String err = data != null ? data.getStringExtra(LanDropScannerActivity.EXTRA_ERROR) : null;
            if (err != null && !err.trim().isEmpty()) {
                fail(reqId, err.trim());
                return;
            }
            done(reqId, NativeEngine.args("uri", "", "cancelled", true));
        } catch (Exception e) {
            fail(reqId, "解析扫码结果失败，请重试");
        }
    }

    private final class Bridge {
        @JavascriptInterface public void request(int id, String name, String args) {
            try { commands.submit(id, name, new JSONObject(args)); }
            catch (Exception e) { fail(id, "请求无效，请重新操作"); }
        }
    }

    String clipboardText() {
        try {
            ClipboardManager manager = getSystemService(ClipboardManager.class);
            if (manager == null) return "";
            android.content.ClipData data = manager.getPrimaryClip();
            if (data == null || data.getItemCount() == 0) return "";
            CharSequence text = data.getItemAt(0).getText();
            return text == null ? "" : text.toString();
        } catch (SecurityException denied) {
            return "";
        }
    }

    void copyText(String label, String text) {
        if (clipLinks != null) clipLinks.ignoreCopiedText(text);
        ClipboardManager manager = getSystemService(ClipboardManager.class);
        if (manager != null) manager.setPrimaryClip(android.content.ClipData.newPlainText(label, text));
    }
}
