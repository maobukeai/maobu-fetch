package app.maobu.fetch.media;

import android.app.Activity;
import android.os.SystemClock;
import android.webkit.WebSettings;
import java.io.IOException;
import java.net.URI;
import java.util.Collections;
import java.util.List;
import java.util.WeakHashMap;
import org.json.JSONException;

/** Resolve a single work or selected episode through the official player API without opening a page. */
public final class BiliDirect {
    private BiliDirect() {}
    private static final WeakHashMap<Activity,Listing> listings=new WeakHashMap<>();
    private static final class Listing {
        String link;
        BiliCatalog catalog;
        long saved;
        boolean account;
        synchronized BiliCatalog reuse(String page,String selected,boolean usingAccount) {
            if (selected==null || selected.isEmpty() || !page.equals(link) || account!=usingAccount
                    || SystemClock.elapsedRealtime()-saved>300_000) return null;
            BiliCatalog.Item item=catalog==null?null:catalog.items.get(selected);
            return item!=null && !item.restricted?catalog:null;
        }
        synchronized void save(String page,BiliCatalog value,boolean usingAccount) {
            link=page;catalog=value;account=usingAccount;saved=SystemClock.elapsedRealtime();
        }
    }

    public static PlatformMedia.Cancel resolve(Activity activity,String page,String episodeId,boolean preferAccount,PlatformMedia.Callback callback) {
        BiliHttp http=new BiliHttp(WebSettings.getDefaultUserAgent(activity));
        // Only the episode listing is reused while switching parts. Each transfer obtains new player URLs and rights.
        Listing listing=listings.computeIfAbsent(activity,ignored->new Listing());
        Thread worker=new Thread(()->{
            String accessPage=page;
            Runnable outcome;
            try {
                URI uri=normalize(http.expand(MediaLinks.web(page)));
                accessPage=uri.toString();
                http.useAccount(preferAccount && http.hasAccount());
                PlatformMedia.Result result=withFallback(http,listing,page,uri,episodeId);
                outcome=()->callback.success(result);
            } catch (BiliHttp.Access access) {
                String official=accessPage;
                outcome=()->callback.access(official,access.getMessage());
            } catch (IOException problem) {
                String reason=problem.getMessage();
                if (reason==null || !(reason.startsWith("B 站") || reason.startsWith("该") || reason.startsWith("请")
                        || reason.startsWith("此") || reason.startsWith("当前") || reason.startsWith("官方") || reason.startsWith("链接")
                        || reason.startsWith("短链") || reason.startsWith("这"))) reason="读取 B 站失败，请检查网络后重试";
                String text=reason;
                outcome=()->callback.failure(text);
            } catch (JSONException | RuntimeException malformed) {
                outcome=()->callback.failure("B 站返回的作品信息无法识别，请重新解析");
            }
            Runnable complete=outcome;
            activity.runOnUiThread(()->{if (!http.cancelled() && !activity.isFinishing() && !activity.isDestroyed()) complete.run();});
        },"maobu-bilibili");
        worker.start();
        return http::cancel;
    }

    private static PlatformMedia.Result withFallback(BiliHttp http,Listing listing,String page,URI uri,String episodeId)
            throws IOException,JSONException {
        if (http.usingAccount()) return resolveChoice(http,listing,page,uri,episodeId);
        PlatformMedia.Result guest;
        try {
            guest=resolveChoice(http,listing,page,uri,episodeId).asAnonymous();
        } catch (BiliHttp.Access blocked) {
            if (http.cancelled() || !http.hasAccount()) throw blocked;
            http.useAccount(true);
            return resolveChoice(http,listing,page,uri,episodeId);
        }
        if (guest.formats.isEmpty() && !guest.accessUrl.isEmpty() && !http.cancelled() && http.hasAccount()) {
            http.useAccount(true);
            return resolveChoice(http,listing,page,uri,episodeId);
        }
        return guest;
    }

    private static PlatformMedia.Result resolveChoice(BiliHttp http,Listing listing,String page,URI uri,String id)
            throws IOException,JSONException {
        if (MediaLinks.domain(uri,"live.bilibili.com")) return BiliLive.resolve(http,uri);
        BiliCatalog catalog=listing.reuse(page,id,http.usingAccount());
        if (catalog==null) {
            catalog=BiliCatalog.load(http,uri);
            if (!http.cancelled()) listing.save(page,catalog,http.usingAccount());
        }
        return select(http,catalog,id);
    }

    static URI normalize(URI uri) {
        if (uri == null || uri.getHost() == null || uri.getRawUserInfo() != null) return uri;
        if (!("https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme()))) return uri;
        if (uri.getPort() != -1 && uri.getPort() != 443) return uri;
        String host = uri.getHost().toLowerCase(java.util.Locale.ROOT);
        if (!("bilibili.com".equals(host) || "www.bilibili.com".equals(host) || "m.bilibili.com".equals(host))) {
            return uri;
        }
        String rawPath = uri.getRawPath();
        if (rawPath == null) return uri;
        String path = stripBiliLocalePrefix(rawPath);
        boolean localized = !path.equals(rawPath);
        boolean mobileMedia = "m.bilibili.com".equals(host)
                && (path.startsWith("/video/") || path.startsWith("/bangumi/play/"));
        if (!localized && !mobileMedia) return uri;
        StringBuilder rebuilt = new StringBuilder("https://www.bilibili.com").append(path);
        if (uri.getRawQuery() != null) rebuilt.append('?').append(uri.getRawQuery());
        if (uri.getRawFragment() != null) rebuilt.append('#').append(uri.getRawFragment());
        try {
            return URI.create(rebuilt.toString());
        } catch (IllegalArgumentException malformed) {
            return uri;
        }
    }

    private static String stripBiliLocalePrefix(String path) {
        for (String prefix : new String[]{"/zh-Hans", "/zh-Hant"}) {
            if (path.startsWith(prefix + "/video/") || path.startsWith(prefix + "/bangumi/play/")) {
                return path.substring(prefix.length());
            }
        }
        return path;
    }

    static PlatformMedia.Result inspect(BiliHttp http,URI uri,String episodeId) throws IOException,JSONException {
        URI normalized = normalize(uri);
        if (MediaLinks.domain(normalized,"live.bilibili.com")) return BiliLive.resolve(http,normalized);
        return select(http,BiliCatalog.load(http,normalized),episodeId);
    }

    private static PlatformMedia.Result select(BiliHttp http,BiliCatalog catalog,String episodeId) throws IOException,JSONException {
        BiliCatalog.Item selected=catalog.select(episodeId);
        String name=catalog.title.equals(selected.label)?catalog.title:catalog.title+" · "+selected.label;
        List<PlatformMedia.Episode> choices=catalog.choices(selected);
        try {
            return BiliFormats.get(http,selected,name,choices);
        } catch (BiliHttp.Access access) {
            return new PlatformMedia.Result(selected.page,name,Collections.emptyList(),choices)
                    .withAccess(selected.page,access.getMessage());
        }
    }
}
