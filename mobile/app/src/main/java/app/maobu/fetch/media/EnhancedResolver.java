package app.maobu.fetch.media;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.content.res.Resources;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import android.webkit.WebSettings;
import app.maobu.fetch.AndroidUiLanguage;
import app.maobu.fetch.R;
import org.json.JSONArray;
import org.json.JSONObject;

public final class EnhancedResolver {
    private final Activity activity;
    private final Resources strings;
    private final String page, proxyMode, proxyUrl, ua;
    private final MediaResolver.Listener listener;
    private PlatformMedia.Callback direct;
    private AlertDialog confirmation;
    private AlertDialog progress;
    private Messenger receiver, remote;
    private boolean bound, finished, accountTried;

    private EnhancedResolver(Activity activity, String page, String mode, String proxy, MediaResolver.Listener listener) {
        this.activity = activity; this.page = page; this.proxyMode = mode; this.proxyUrl = proxy; this.listener = listener;
        this.strings = AndroidUiLanguage.resources(activity);
        this.ua = WebSettings.getDefaultUserAgent(activity);
    }

    public static void open(Activity activity, String page, String mode, String proxy, MediaResolver.Listener listener) {
        EnhancedResolver flow = new EnhancedResolver(activity, page, mode, proxy, listener);
        if (MediaLinks.web(page) == null) { listener.onCancel(); return; }
        if (new ExtractorPackage(activity.getFilesDir()).installed()) flow.start(false);
        else flow.consent();
    }

    public static PlatformMedia.Cancel inspect(Activity activity, String page, String mode, String proxy, PlatformMedia.Callback callback) {
        EnhancedResolver flow = new EnhancedResolver(activity, page, mode, proxy, null);
        flow.direct = callback;
        if (MediaLinks.web(page) == null) callback.failure("请输入有效的网页链接");
        else if (new ExtractorPackage(activity.getFilesDir()).installed()) flow.start(false);
        else flow.consent();
        return flow::cancel;
    }

    private void consent() {
        finished = false;
        confirmation = new AlertDialog.Builder(activity).setTitle(strings.getString(R.string.media_extractor_install_title))
                .setMessage(strings.getString(R.string.media_extractor_install_message, ExtractorPackage.VERSION))
                .setPositiveButton(strings.getString(R.string.media_extractor_install_start), (d,w) -> start(true))
                .setNegativeButton(strings.getString(R.string.web_cancel), (d,w) -> cancel())
                .setOnCancelListener(d -> cancel()).show();
    }

    private void start(boolean install) {
        finished = false;
        accountTried = false;
        if (direct == null || install) {
            progress = new AlertDialog.Builder(activity).setTitle(strings.getString(R.string.media_extractor_progress_title))
                .setMessage(strings.getString(install ? R.string.media_extractor_preparing : R.string.media_extractor_parsing))
                .setNegativeButton(strings.getString(R.string.web_cancel), (d,w) -> cancel()).create();
            progress.setOnCancelListener(d -> cancel());
            progress.show();
        }
        receiver = new Messenger(new Handler(Looper.getMainLooper(), msg -> {
            if (finished) return true;
            String value = msg.getData().getString("value", "");
            if (msg.what == ProbeService.PROGRESS && progress != null) {
                progress.setMessage("parse".equals(value)
                        ? strings.getString(R.string.media_extractor_parsing)
                        : strings.getString(R.string.media_extractor_installing, value));
            }
            else if (msg.what == ProbeService.FAILED) fail(value, true);
            else if (msg.what == ProbeService.RESULT) handleResult(value);
            return true;
        }));
        connection = new ServiceConnection() {
            @Override public void onServiceConnected(ComponentName name, IBinder service) {
                if (finished) return;
                remote = new Messenger(service);
                request(install, null);
            }
            @Override public void onServiceDisconnected(ComponentName name) {
                if (!finished) failLocal(R.string.media_extractor_disconnected);
            }
        };
        bound = activity.bindService(new Intent(activity, ProbeService.class), connection, Context.BIND_AUTO_CREATE);
        if (!bound) failLocal(R.string.media_extractor_start_failed);
    }

    private ServiceConnection connection;

    private void request(boolean install, String account) {
        Message start = Message.obtain(null, ProbeService.START);
        Bundle input = new Bundle();
        input.putString("url", page); input.putString("ua", ua); input.putBoolean("install", install);
        input.putString("proxyMode", proxyMode); input.putString("proxyUrl", proxyUrl);
        if (account != null) input.putString("localSession", account);
        start.setData(input); start.replyTo = receiver;
        try { remote.send(start); }
        catch (android.os.RemoteException e) { failLocal(R.string.media_extractor_no_response); }
    }

    private boolean retryWithAccount() {
        if (accountTried || remote == null || !PlatformSession.supports(page)) return false;
        accountTried = true;
        try {
            String snapshot = PlatformSession.snapshot(page);
            if ("{}".equals(snapshot)) return false;
            if (progress != null) progress.setMessage(strings.getString(R.string.media_extractor_retry_session));
            request(false, snapshot);
            return true;
        } catch (org.json.JSONException | RuntimeException invalid) {
            return false;
        }
    }

    private void finish() {
        finished = true;
        remote = null; receiver = null;
        if (bound) { activity.unbindService(connection); bound = false; }
        if (progress != null) progress.dismiss();
        if (confirmation != null) confirmation.dismiss();
    }

    private void cancel() { if (!finished) { finish(); if (direct != null) direct.cancelled(); else listener.onCancel(); } }

    private void failLocal(int reason) {
        Resources messages = direct == null ? strings : AndroidUiLanguage.defaultResources(activity);
        fail(messages.getString(reason), false);
    }

    private void fail(String message, boolean offerRepair) {
        finish();
        if (direct != null) { direct.failure(message); return; }
        if (activity.isDestroyed() || activity.isFinishing()) return;
        new AlertDialog.Builder(activity).setTitle(strings.getString(R.string.media_extractor_failed)).setMessage(message)
                .setPositiveButton(strings.getString(R.string.media_extractor_retry), (d,w) -> { if (offerRepair) consent(); else start(false); })
                .setNeutralButton(strings.getString(R.string.media_extractor_open_source), (d,w) -> MediaResolver.open(activity, page, listener))
                .setNegativeButton(strings.getString(R.string.web_cancel), (d,w) -> listener.onCancel())
                .setOnCancelListener(d -> listener.onCancel()).show();
    }

    private void handleResult(String value) {
        try {
            JSONObject response = new JSONObject(value);
            if (response.has("error")) {
                String message = response.getString("error");
                if ("access".equals(response.optString("state")) && retryWithAccount()) return;
                if (direct != null && "access".equals(response.optString("state")) && PlatformSession.supports(page)) {
                    finish();
                    direct.access(page, message);
                } else fail(message, false);
                return;
            }
            JSONArray choices = response.getJSONArray("items");
            if (choices.length() == 0) { failLocal(R.string.media_extractor_no_formats); return; }
            if (direct != null) {
                java.util.List<PlatformMedia.Format> formats = new java.util.ArrayList<>();
                for (int i=0; i<choices.length(); i++) {
                    JSONObject item=choices.getJSONObject(i);
                    String url=item.optString("url"), audio=item.optString("audioUrl"), kind=item.optString("kind","http");
                    if (MediaLinks.web(url)==null || ("tracks".equals(kind) && MediaLinks.web(audio)==null)) continue;
                    PlatformMedia.Format format=new PlatformMedia.Format(item.optString("label"),
                        MediaLinks.filename(item.optString("title"),item.optInt("ordinal"),item.optString("ext")),url,audio,kind,
                        item.optInt("height"),item.optLong("bitrate")).withQuality(item.optInt("rank"))
                        .withGroup(item.optString("group")).withReferer(item.optString("referer")).withUserAgent(item.optString("ua"))
                        .withNamingMetadata(item.optJSONObject("naming"));
                    formats.add(item.optBoolean("live") ? format.asLive() : format);
                }
                finish();
                PlatformMedia.Result result = new PlatformMedia.Result(page,
                        choices.getJSONObject(0).optString("title"),formats,java.util.Collections.emptyList());
                if ("guest".equals(response.optString("source"))) result.asAnonymous();
                direct.success(result);
                return;
            }
            String[] labels = new String[choices.length()];
            boolean useAccount="account".equals(response.optString("source"));
            for (int i=0; i<labels.length; i++) labels[i] = choices.getJSONObject(i).getString("label");
            finish();
            if (choices.length() == 1) select(choices.getJSONObject(0),useAccount);
            else new AlertDialog.Builder(activity).setTitle(strings.getString(R.string.media_extractor_choose_format))
                    .setItems(labels, (d,i) -> select(choices.optJSONObject(i),useAccount))
                    .setNegativeButton(strings.getString(R.string.web_cancel), (d,w) -> listener.onCancel())
                    .setOnCancelListener(d -> listener.onCancel()).show();
        } catch (Exception e) { failLocal(R.string.media_extractor_read_formats_failed); }
    }

    private void select(JSONObject item,boolean useAccount) {
        String url = item.optString("url");
        if (MediaLinks.web(url) == null) { failLocal(R.string.media_extractor_no_download_url); return; }
        String referer = item.optString("referer");
        if (referer.isEmpty()) referer = MediaLinks.referer(page, url);
        String userAgent = item.optString("ua");
        if ("tracks".equals(item.optString("kind"))) {
            String audio = item.optString("audioUrl");
            if (MediaLinks.web(audio) == null || url.equals(audio)) { failLocal(R.string.media_extractor_no_audio_track); return; }
            listener.onTracks(url,audio,MediaLinks.filename(item.optString("title"),"mp4"),
                    referer.isEmpty() ? page : referer,userAgent.isEmpty() ? ua : userAgent,useAccount);
            return;
        }
        String kind=item.optString("kind","http");
        listener.onMedia(url, MediaLinks.filename(item.optString("title"),item.optInt("ordinal"),item.optString("ext")),
                referer,userAgent.isEmpty()?ua:userAgent,"image".equals(kind)?"http":kind,useAccount);
    }
}
