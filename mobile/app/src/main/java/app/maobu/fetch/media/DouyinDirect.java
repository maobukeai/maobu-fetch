package app.maobu.fetch.media;

import android.app.Activity;
import android.os.Build;
import android.webkit.CookieManager;
import android.webkit.WebSettings;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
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
    private volatile boolean done;
    private volatile HttpURLConnection active;
    private DouyinPlayer player;
    private PlatformMedia.Cancel isolated;

    private DouyinDirect(Activity activity, PlatformMedia.Callback callback,boolean account) {
        this.activity = activity;
        this.callback = callback;
        this.ua = WebSettings.getDefaultUserAgent(activity);
        this.account=account;
    }

    public static PlatformMedia.Cancel resolve(Activity activity, String page, String episodeId, PlatformMedia.Callback callback) {
        return resolve(activity,page,episodeId,false,callback);
    }
    public static PlatformMedia.Cancel resolve(Activity activity,String page,String episodeId,boolean confirmed,PlatformMedia.Callback callback) {
        DouyinDirect resolver = new DouyinDirect(activity, callback,confirmed);
        new Thread(() -> resolver.expand(page), "抖音作品解析").start();
        return resolver;
    }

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
                    startPlayer(page, id, MediaLinks.gallery(uri));
                    return;
                }
                HttpURLConnection conn = (HttpURLConnection) uri.toURL().openConnection();
                active = conn;
                try {
                    if (done) return;
                    conn.setConnectTimeout(8000);
                    conn.setReadTimeout(10000);
                    conn.setInstanceFollowRedirects(false);
                    conn.setRequestProperty("User-Agent", ua);
                    conn.setRequestProperty("Accept", "text/html,application/xhtml+xml");
                    String cookie = account ? CookieManager.getInstance().getCookie(page) : null;
                    if (cookie != null && !cookie.isEmpty()) conn.setRequestProperty("Cookie", cookie);
                    int code = conn.getResponseCode();
                    if (account) for (Map.Entry<String,List<String>> entry : conn.getHeaderFields().entrySet()) {
                        if ("Set-Cookie".equalsIgnoreCase(entry.getKey())) for (String value : entry.getValue())
                            CookieManager.getInstance().setCookie(page, value);
                    }
                    if (code >= 300 && code < 400 && conn.getHeaderField("Location") != null) {
                        String next = uri.resolve(conn.getHeaderField("Location")).toString();
                        page = next.regionMatches(true, 0, "http://", 0, 7) ? "https://" + next.substring(7) : next;
                        continue;
                    }
                    if (code == 401 || code == 403) { access(page); return; }
                    if (code == 429) { fail("抖音请求过于频繁，请稍后重试"); return; }
                    if (code != 200) throw new IOException("抖音来源返回 HTTP " + code);
                    if (DouyinLive.isLive(page)) {
                        String liveHtml;
                        try (InputStream input = conn.getInputStream()) {
                            liveHtml = MediaResolver.text(input, 4 * 1024 * 1024);
                        }
                        PlatformMedia.Result result = DouyinLive.parse(page, liveHtml);
                        if (result != null && !result.formats.isEmpty()) { success(result); return; }
                        String ephemeral = extractEphemeralCookies(conn.getHeaderFields());
                        if (!ephemeral.isEmpty() && !done) {
                            String merged = (cookie != null && !cookie.isEmpty()) ? cookie + "; " + ephemeral : ephemeral;
                            PlatformMedia.Result retried = retryLiveWithCookies(uri, page, merged);
                            if (retried != null && !retried.formats.isEmpty()) { success(retried); return; }
                        }
                    }
                    fail("抖音未提供这个链接的可下载内容，请检查作品或直播间地址");
                    return;
                } finally {
                    conn.disconnect();
                    active = null;
                }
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
        HttpURLConnection retry = (HttpURLConnection) uri.toURL().openConnection();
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
    void access(String page) { finish(() -> callback.access(page, "抖音暂未向当前会话提供可下载媒体，请在官方页面确认作品和访问权限后重试")); }
    private void legacyPlayer(String page,String id,boolean gallery) {
        try {
            URI url=URI.create("https://www.iesdouyin.com/share/"+(gallery?"note/":"video/")+id+"/");
            for(int hop=0;hop<6 && !done;hop++) {
                if(!official(url)) break;
                HttpURLConnection c=(HttpURLConnection)url.toURL().openConnection();
                active=c;
                try {
                    if(done) return;
                    c.setConnectTimeout(8000); c.setReadTimeout(10000); c.setInstanceFollowRedirects(false);
                    c.setRequestProperty("User-Agent",ua);
                    int status=c.getResponseCode();
                    if(status>=300 && status<400 && c.getHeaderField("Location")!=null) {url=url.resolve(c.getHeaderField("Location"));continue;}
                    if(status==401 || status==403) {access(page);return;}
                    if(status==429) {fail("抖音请求过于频繁，请稍后重试");return;}
                    if(status!=200) break;
                    try(InputStream in=c.getInputStream()) {
                        PlatformMedia.Result r=DouyinGuestSession.share(page,id,MediaResolver.text(in,4*1024*1024));
                        if(r!=null) {success(r);return;}
                    }
                    break;
                } finally {c.disconnect();active=null;}
            }
        } catch(SecurityException policy) {fail(policy.getMessage());return;}
          catch(Exception e){ /* The official public player can still provide the same work. */ }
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
