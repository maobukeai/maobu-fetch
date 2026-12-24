package app.maobu.fetch.media;

import android.app.Activity;
import android.os.Build;
import android.webkit.CookieManager;
import android.webkit.WebSettings;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URI;
import java.util.List;
import java.util.Map;
import org.json.JSONObject;

/** Expands official share links and resolves works or live rooms without opening a dialog. */
public final class DouyinDirect implements PlatformMedia.Cancel {
    private final Activity activity;
    private final PlatformMedia.Callback callback;
    private final String ua;
    private final boolean account;
    private final Proxy proxy;
    private volatile boolean done;
    private volatile HttpURLConnection active;
    private volatile PlatformMedia.Result shareFallback;
    private DouyinPlayer player;
    private PlatformMedia.Cancel isolated;

    private DouyinDirect(Activity activity, PlatformMedia.Callback callback, boolean account, Proxy proxy) {
        this.activity = activity;
        this.callback = callback;
        this.ua = WebSettings.getDefaultUserAgent(activity);
        this.account = account;
        this.proxy = proxy;
    }

    public static PlatformMedia.Cancel resolve(Activity activity, String page, String episodeId, PlatformMedia.Callback callback) {
        return resolve(activity, page, episodeId, false, null, callback);
    }
    public static PlatformMedia.Cancel resolve(Activity activity, String page, String episodeId, boolean confirmed, PlatformMedia.Callback callback) {
        return resolve(activity, page, episodeId, confirmed, null, callback);
    }
    public static PlatformMedia.Cancel resolve(Activity activity, String page, String episodeId, boolean confirmed, Proxy proxy, PlatformMedia.Callback callback) {
        DouyinDirect resolver = new DouyinDirect(activity, callback, confirmed, proxy);
        new Thread(() -> resolver.expand(page), "抖音作品解析").start();
        return resolver;
    }

    private HttpURLConnection openConnection(URI uri) throws IOException {
        java.net.URL url = uri.toURL();
        return (HttpURLConnection) (proxy == null ? url.openConnection() : url.openConnection(proxy));
    }

    public static boolean isMediaUrl(String url) { return DouyinGuestSession.publicMedia(url); }

    static boolean official(URI uri) {
        return uri != null && uri.getUserInfo()==null && "https".equalsIgnoreCase(uri.getScheme()) && (uri.getPort() < 0 || uri.getPort() == 443)
            && (MediaLinks.domain(uri, "douyin.com") || MediaLinks.domain(uri, "iesdouyin.com")
            || MediaLinks.domain(uri, "douyinliving.com")
            || "webcast.amemv.com".equalsIgnoreCase(uri.getHost()));
    }

    private void expand(String original) {
        String page = original != null && original.regionMatches(true, 0, "http://", 0, 7)
                ? "https://" + original.substring(7) : original;
        try {
            for (int i = 0; i < 9 && !done; i++) {
                URI uri = MediaLinks.web(page);
                if (!official(uri)) throw new IOException("请输入抖音官方作品或直播分享链接");
                String id = MediaLinks.id(uri);
                if (!id.isEmpty() && !DouyinLive.isLive(page)) {
                    boolean gallery = MediaLinks.gallery(uri);
                    if (!account) {
                        PlatformMedia.Result share = fetchGuestShare(page, id, gallery);
                        if (done) return;
                        if (share != null && !share.formats.isEmpty()) {
                            if (gallery || share.formats.size() > 1 || !DouyinPlayer.supportsGuest()) {
                                success(share);
                                return;
                            }
                            shareFallback = share;
                        }
                    }
                    if (!done) startPlayer(page, id, gallery);
                    return;
                }
                HttpURLConnection conn = null;
                IOException hopError = null;
                int code = -1;
                String location = null;
                Map<String, List<String>> responseHeaders = null;
                String liveHtml = null;
                String cookie = account ? CookieManager.getInstance().getCookie(page) : null;
                for (int attempt = 0; attempt < 2 && !done; attempt++) {
                    conn = openConnection(uri);
                    active = conn;
                    try {
                        if (done) return;
                        conn.setConnectTimeout(8000);
                        conn.setReadTimeout(10000);
                        conn.setInstanceFollowRedirects(false);
                        conn.setRequestProperty("User-Agent", ua);
                        conn.setRequestProperty("Accept", "text/html,application/xhtml+xml");
                        if (cookie != null && !cookie.isEmpty()) conn.setRequestProperty("Cookie", cookie);
                        code = conn.getResponseCode();
                        responseHeaders = conn.getHeaderFields();
                        location = conn.getHeaderField("Location");
                        if (code == 200 && DouyinLive.isLive(page)) {
                            try (InputStream input = conn.getInputStream()) {
                                liveHtml = MediaResolver.text(input, 4 * 1024 * 1024);
                            }
                        }
                        hopError = null;
                        break;
                    } catch (IOException networkError) {
                        hopError = networkError;
                        if (attempt == 0 && !done) {
                            try { Thread.sleep(400); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
                        }
                    } finally {
                        conn.disconnect();
                        active = null;
                    }
                }
                if (done) return;
                if (hopError != null) throw hopError;
                if (account && responseHeaders != null) for (Map.Entry<String,List<String>> entry : responseHeaders.entrySet()) {
                    if ("Set-Cookie".equalsIgnoreCase(entry.getKey())) for (String value : entry.getValue())
                        CookieManager.getInstance().setCookie(page, value);
                }
                if (code >= 300 && code < 400 && location != null) {
                    String next = uri.resolve(location).toString();
                    page = next.regionMatches(true, 0, "http://", 0, 7) ? "https://" + next.substring(7) : next;
                    continue;
                }
                if (code == 401 || code == 403) { access(page); return; }
                if (code == 429) { fail("抖音请求过于频繁，请稍后重试"); return; }
                if (code != 200) throw new IOException("抖音来源返回 HTTP " + code);
                if (DouyinLive.isLive(page) && liveHtml != null) {
                    PlatformMedia.Result result = DouyinLive.parse(page, liveHtml);
                    if (result != null && !result.formats.isEmpty()) { success(result); return; }
                    String ephemeral = extractEphemeralCookies(responseHeaders);
                    if (!ephemeral.isEmpty() && !done) {
                        String merged = (cookie != null && !cookie.isEmpty()) ? cookie + "; " + ephemeral : ephemeral;
                        PlatformMedia.Result retried = retryLiveWithCookies(uri, page, merged);
                        if (retried != null && !retried.formats.isEmpty()) { success(retried); return; }
                    }
                }
                fail("抖音未提供这个链接的可下载内容，请检查作品或直播间地址");
                return;
            }
            if (!done) fail("抖音短链跳转次数过多，请复制作品或直播间地址重试");
        } catch (IllegalStateException e) {
            fail("这个抖音直播间已下播".equals(e.getMessage()) ? e.getMessage() : "抖音来源信息暂不可用");
        } catch (IOException | RuntimeException e) {
            fail("无法连接抖音来源，请检查网络后重新解析");
        } catch (Exception e) {
            fail("无法读取抖音来源返回的媒体信息，请重试");
        }
    }

    private static String extractEphemeralCookies(Map<String,List<String>> headers) {
        if (headers == null) return "";
        StringBuilder pairs = new StringBuilder();
        for (Map.Entry<String,List<String>> entry : headers.entrySet()) {
            if (!"Set-Cookie".equalsIgnoreCase(entry.getKey()) || entry.getValue() == null) continue;
            for (String raw : entry.getValue()) {
                if (raw == null) continue;
                int semi = raw.indexOf(';');
                String pair = (semi >= 0 ? raw.substring(0, semi) : raw).trim();
                int eq = pair.indexOf('=');
                if (eq <= 0 || pair.chars().anyMatch(Character::isISOControl)) continue;
                if (pairs.length() > 0) pairs.append("; ");
                pairs.append(pair);
            }
        }
        return pairs.toString();
    }

    private PlatformMedia.Result retryLiveWithCookies(URI uri, String page, String cookieHeader) throws Exception {
        if (!official(uri) || done) return null;
        HttpURLConnection retry = openConnection(uri);
        active = retry;
        try {
            if (done) return null;
            retry.setConnectTimeout(8000);
            retry.setReadTimeout(10000);
            retry.setInstanceFollowRedirects(false);
            retry.setRequestProperty("User-Agent", ua);
            retry.setRequestProperty("Accept", "text/html,application/xhtml+xml");
            retry.setRequestProperty("Referer", uri.getScheme() + "://" + uri.getRawAuthority() + "/");
            retry.setRequestProperty("Cookie", cookieHeader);
            if (retry.getResponseCode() != 200) return null;
            try (InputStream input = retry.getInputStream()) {
                return DouyinLive.parse(page, MediaResolver.text(input, 4 * 1024 * 1024));
            }
        } finally {
            retry.disconnect();
            active = null;
        }
    }

    private void startPlayer(String page, String id, boolean gallery) {
        activity.runOnUiThread(() -> {
            if (done) return;
            try {
                if (!account && !DouyinPlayer.supportsGuest()) {
                    new Thread(()->legacyPlayer(page,id,gallery),"抖音公开分享页").start();
                    return;
                }
                player = new DouyinPlayer(activity, page, id, gallery, this,account);
                player.start();
            } catch (Exception e) { fail("无法启动抖音官方播放器，请检查 Android 系统 WebView 后重试"); }
        });
    }

    void success(PlatformMedia.Result result) {
        if (!account) result.asAnonymous();
        for (PlatformMedia.Format f : result.formats) f.withUserAgent(ua);
        finish(() -> callback.success(result));
    }
    boolean hasShareFallback() {
        PlatformMedia.Result fallback = shareFallback;
        return fallback != null && !fallback.formats.isEmpty();
    }

    void access(String page) {
        PlatformMedia.Result fallback = shareFallback;
        if (fallback != null && !fallback.formats.isEmpty()) {
            success(fallback);
            return;
        }
        finish(() -> callback.access(page, "抖音暂未向当前会话提供可下载媒体，请在官方页面确认作品和访问权限后重试"));
    }

    void failOrFallback(String message) {
        PlatformMedia.Result fallback = shareFallback;
        if (fallback != null && !fallback.formats.isEmpty()) {
            success(fallback);
            return;
        }
        fail(message);
    }

    private PlatformMedia.Result fetchGuestShare(String page, String id, boolean gallery) {
        String kind = gallery ? "note/" : "video/";
        String[] endpoints = {
                "https://www.iesdouyin.com/share/" + kind + id + "/",
                "https://www.douyin.com/share/" + kind + id + "/"
        };
        for (String endpoint : endpoints) {
            if (done) return null;
            try {
                URI url = URI.create(endpoint);
                for (int hop = 0; hop < 6 && !done; hop++) {
                    if (!official(url)) break;
                    HttpURLConnection c = openConnection(url);
                    active = c;
                    try {
                        if (done) return null;
                        c.setConnectTimeout(8000);
                        c.setReadTimeout(10000);
                        c.setInstanceFollowRedirects(false);
                        c.setRequestProperty("User-Agent", ua);
                        c.setRequestProperty("Accept", "text/html,application/xhtml+xml");
                        int status = c.getResponseCode();
                        if (status >= 300 && status < 400 && c.getHeaderField("Location") != null) {
                            String next = url.resolve(c.getHeaderField("Location")).toString();
                            url = URI.create(next.regionMatches(true, 0, "http://", 0, 7) ? "https://" + next.substring(7) : next);
                            continue;
                        }
                        if (status != 200) break;
                        try (InputStream in = c.getInputStream()) {
                            PlatformMedia.Result r = DouyinGuestSession.share(page, id, MediaResolver.text(in, 4 * 1024 * 1024));
                            if (r != null && !r.formats.isEmpty()) {
                                return r;
                            }
                        }
                        break;
                    } finally {
                        c.disconnect();
                        active = null;
                    }
                }
            } catch (SecurityException policy) {
                fail(policy.getMessage());
                return null;
            } catch (Exception ignored) {
                // Fall back to the next share endpoint or the WebView player.
            }
        }
        return null;
    }

    private void legacyPlayer(String page,String id,boolean gallery) {
        PlatformMedia.Result r = fetchGuestShare(page, id, gallery);
        if (done) return;
        if (r != null && !r.formats.isEmpty()) {
            success(r);
            return;
        }
        activity.runOnUiThread(()->startIsolatedPlayer(page,id,gallery));
    }
    private void startIsolatedPlayer(String page,String id,boolean gallery) {
        if(done)return;
        if(Build.VERSION.SDK_INT<28){
            finish(()->callback.access(page,"当前 Android 系统缺少独立游客播放器。请在抖音官方页面确认后解析"));
            return;
        }
        String source=DouyinPlayer.isolatedPage(id,gallery);
        isolated=AnonymousPostReader.start(activity,"douyin",source,id,data->isolatedResult(page,id,data));
    }
    private void isolatedResult(String page,String id,JSONObject data) {
        if(done)return;
        if(data!=null) {
            if(data.optBoolean("drm")) {fail("这部抖音作品受 DRM 保护，无法下载");return;}
            if(data.optBoolean("denied")) {fail("作者已关闭这部抖音作品的下载权限");return;}
            if(!data.optBoolean("access"))try{
                String referer=data.optString("referer");
                if(PublicReaderDisplay.startAllowed("douyin",referer,id)){
                    PlatformMedia.Result result=DouyinPlayer.formats(page,id,data,referer,true);
                    if(!result.formats.isEmpty()){success(result);return;}
                }
            }catch(Exception ignored){ /* An incomplete result cannot start a download. */ }
        }
        access(page);
    }
    void fail(String message) { finish(() -> callback.failure(message)); }
    @Override public void cancel() { finish(callback::cancelled); }

    private void finish(Runnable action) {
        activity.runOnUiThread(() -> {
            if (done) return;
            done = true;
            HttpURLConnection conn = active;
            if (conn != null) conn.disconnect();
            if (player != null) player.close();
            if (isolated != null) isolated.cancel();
            action.run();
        });
    }
}
