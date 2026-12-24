package app.maobu.fetch.media;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.res.Resources;
import android.webkit.WebSettings;
import android.widget.Toast;
import app.maobu.fetch.AndroidUiLanguage;
import app.maobu.fetch.R;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.concurrent.atomic.AtomicBoolean;

public final class MediaResolver {
    public interface Listener {
        void onMedia(String url, String filename, String referer, String userAgent, String kind);
        default void onMedia(String url, String filename, String referer, String userAgent, String kind, boolean useAccount) {
            onMedia(url,filename,referer,userAgent,kind);
        }
        default void onTracks(String video, String audio, String filename, String page, String userAgent) { onCancel(); }
        default void onTracks(String video, String audio, String filename, String page, String userAgent, boolean useAccount) {
            onTracks(video,audio,filename,page,userAgent);
        }
        void onImages(List<MediaChoice> images, String sourcePage, String userAgent);
        default void onEnhanced(String url) { onCancel(); }
        void onCancel();
    }

    private MediaResolver() {}

    public static boolean isMediaPage(String value) { return MediaLinks.page(value); }
    public static String extractLink(String value) { return MediaLinks.extract(value); }
    public static String refererFor(String page, String target) { return MediaLinks.referer(page,target); }

    public static void open(Activity activity, String url, Listener listener) {
        open(activity, url, null, listener);
    }

    public static void open(Activity activity, String url, java.net.Proxy proxy, Listener listener) {
        URI page = MediaLinks.web(url);
        if (page == null) {
            String prompt = AndroidUiLanguage.resources(activity).getString(R.string.media_web_address_required);
            Toast.makeText(activity, prompt, Toast.LENGTH_SHORT).show();
            listener.onCancel();
            return;
        }
        String id = MediaLinks.id(page);
        boolean tweet = MediaLinks.domain(page, "twitter.com") || MediaLinks.domain(page, "x.com") || XDirect.isMirror(page);
        if (tweet && !id.isEmpty()) {
            URI canonical = XDirect.canonical(page);
            resolveTweet(activity, canonical != null ? canonical : page, id, proxy, listener);
        } else new SourcePage(activity, page, listener).show();
    }

    private static void resolveTweet(Activity activity, URI page, String id, java.net.Proxy proxy, Listener listener) {
        String userAgent = WebSettings.getDefaultUserAgent(activity);
        AtomicBoolean closed = new AtomicBoolean();
        Resources strings = AndroidUiLanguage.resources(activity);
        AlertDialog dialog = new AlertDialog.Builder(activity).setTitle(strings.getString(R.string.media_x_title))
            .setMessage(strings.getString(R.string.media_x_loading))
            .setNegativeButton(strings.getString(R.string.web_cancel), (d,w) -> d.cancel()).create();
        dialog.setOnCancelListener(d -> { closed.set(true); listener.onCancel(); });
        dialog.show();
        Thread reader = new Thread(() -> {
            List<MediaChoice> choices;
            try { choices = XDirect.fetchPublicChoices(page, id, userAgent, proxy); }
            catch (XMediaAccess.Drm drm) {
                activity.runOnUiThread(() -> {
                    if (closed.get() || activity.isFinishing() || activity.isDestroyed()) return;
                    dialog.dismiss();
                    Toast.makeText(activity, drm.getMessage(), Toast.LENGTH_SHORT).show();
                    listener.onCancel();
                });
                return;
            }
            catch (Exception unavailable) { choices = java.util.Collections.emptyList(); }
            final List<MediaChoice> result = choices;
            activity.runOnUiThread(() -> {
                if (closed.get() || activity.isFinishing() || activity.isDestroyed()) return;
                dialog.dismiss();
                if (result.isEmpty()) new SourcePage(activity, page, listener).show();
                else choose(activity, result, page.toString(), userAgent, listener);
            });
        }, "maobu-read-public-tweet");
        reader.start();
    }

    static void choose(Activity activity, List<MediaChoice> items, String referer, String ua, Listener listener) {
        List<MediaChoice> images = new ArrayList<>(), singles = new ArrayList<>();
        for (MediaChoice item : items) (item.isImage() ? images : singles).add(item);
        if (images.size() < 2) { singles = items; images.clear(); }
        if (singles.isEmpty()) { chooseImages(activity,images,referer,ua,listener); return; }
        Resources strings = AndroidUiLanguage.resources(activity);
        final List<MediaChoice> formats = singles;
        String[] labels = new String[formats.size() + (images.isEmpty() ? 0 : 1)];
        for (int i = 0; i < formats.size(); i++) labels[i] = formats.get(i).label;
        if (!images.isEmpty()) labels[formats.size()] = strings.getString(R.string.media_choose_image_count, images.size());
        new AlertDialog.Builder(activity).setTitle(strings.getString(R.string.media_choose_contents))
            .setItems(labels, (d,i) -> {
                if (i == formats.size()) { chooseImages(activity,images,referer,ua,listener); return; }
                MediaChoice choice = formats.get(i);
                choice.select(listener, referer, ua);
            }).setNegativeButton(strings.getString(R.string.web_cancel), (d,w) -> listener.onCancel())
            .setOnCancelListener(d -> listener.onCancel()).show();
    }

    private static void chooseImages(Activity activity, List<MediaChoice> images, String page, String ua, Listener listener) {
        boolean[] checked = new boolean[images.size()];
        Arrays.fill(checked, true);
        String[] labels = new String[images.size()];
        for (int i = 0; i < labels.length; i++) labels[i] = images.get(i).label;
        Resources strings = AndroidUiLanguage.resources(activity);
        AlertDialog dialog = new AlertDialog.Builder(activity).setTitle(strings.getString(R.string.media_choose_images))
            .setMultiChoiceItems(labels, checked, (d, i, state) -> {
                checked[i] = state;
                boolean any = false;
                for (boolean selected : checked) any |= selected;
                ((AlertDialog)d).getButton(-1).setEnabled(any);
            }).setPositiveButton(strings.getString(R.string.web_download), (d,w) -> {
                List<MediaChoice> selected = new ArrayList<>();
                for (int i = 0; i < checked.length; i++) if (checked[i]) selected.add(images.get(i));
                listener.onImages(selected,page,ua);
            }).setNegativeButton(strings.getString(R.string.web_cancel), (d,w) -> listener.onCancel())
            .setOnCancelListener(d -> listener.onCancel()).create();
        dialog.show();
    }

    static String fetchTweet(String id, String ua) throws IOException {
        if (!id.matches("[0-9]{1,24}")) throw new IOException("帖子编号无效");
        URL url = new URL("https://cdn.syndication.twimg.com/tweet-result?id=" + id
                + "&lang=en&token=" + XDirect.syndicationToken(id));
        HttpURLConnection request = (HttpURLConnection) url.openConnection();
        try {
            request.setConnectTimeout(8000);
            request.setReadTimeout(9000);
            request.setInstanceFollowRedirects(false);
            request.setRequestProperty("User-Agent", ua);
            request.setRequestProperty("Accept", "application/json");
            if (request.getResponseCode() != 200) throw new IOException("帖子暂时无法读取");
            try (InputStream source = request.getInputStream()) { return text(source, 2 * 1024 * 1024); }
        } finally { request.disconnect(); }
    }

    static String text(InputStream source, int limit) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int size;
        while ((size = source.read(buffer)) != -1) {
            if (bytes.size() + size > limit) throw new IOException("页面内容过大");
            bytes.write(buffer, 0, size);
        }
        return bytes.toString(StandardCharsets.UTF_8.name());
    }
}
