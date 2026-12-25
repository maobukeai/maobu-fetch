package app.maobu.fetch.media;

import android.app.Activity;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.webkit.WebSettings;
import org.json.JSONObject;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URI;
import java.net.URL;
import java.util.WeakHashMap;
import java.util.function.Consumer;
import java.util.function.IntFunction;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Queries the shared post only on demand, with the official post and account as fallbacks. */
public final class XDirect implements PlatformMedia.Cancel {
    private static final Pattern X_HOST=Pattern.compile(
            "(?i)(?:(?:www|mobile|m)\\.)?(?:x|twitter)\\.com");
    private static final Pattern MIRROR_HOST=Pattern.compile(
            "(?i)(?:(?:www|mobile|m|d|dl|g|c)\\.)?(?:fxtwitter|vxtwitter|fixupx|fixvx|twittpr)\\.com");
    private static final Pattern STATUS=Pattern.compile("^/([A-Za-z0-9_]{1,30}|i/web)/status(?:es)?/([0-9]{1,24})(?:/.*)?$");
    private static final Pattern SPACE=Pattern.compile("^/i/spaces/([A-Za-z0-9]{13,64})(?:/peek)?/?$");
    private static final Pattern META=Pattern.compile("(?i)<meta\\s+[^>]{1,2048}>");
    private static final Pattern REFRESH=Pattern.compile("(?i)\\shttp-equiv\\s*=\\s*[\"']?refresh(?:[\"']|\\s|>)");
    private static final Pattern TARGET=Pattern.compile("(?i)\\scontent\\s*=\\s*(?:\"\\s*0\\s*;\\s*url\\s*=\\s*([^\"<>]+)\"|'\\s*0\\s*;\\s*url\\s*=\\s*([^'<>]+)')");
    private static final WeakHashMap<Activity,Once> approved=new WeakHashMap<>();
    private final Activity activity;
    private final PlatformMedia.Callback cb;
    private final Handler main=new Handler(Looper.getMainLooper());
    private volatile boolean closed;
    private volatile HttpURLConnection connection;
    private XPostView session;
    private final String userAgent;
    interface Connections { HttpURLConnection open(URL target) throws IOException; }
    private final Connections connections;

    private static final class Once {
        final PlatformMedia.Result result;
        final long approvedAt=SystemClock.elapsedRealtime();
        Once(PlatformMedia.Result result) { this.result=result; }
    }

    private XDirect(Activity activity,PlatformMedia.Callback cb,Connections connections) {
        this.activity=activity;
        this.cb=cb;
        this.connections=connections;
        this.userAgent=WebSettings.getDefaultUserAgent(activity);
    }

    static boolean isMirror(URI uri) {
        return uri!=null && uri.getHost()!=null && MIRROR_HOST.matcher(uri.getHost()).matches();
    }

    public static boolean isMirrorHost(String page) {
        return isMirror(MediaLinks.web(page));
    }

    static URI canonical(URI uri) {
        if (uri==null || !("https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme()))
                || uri.getUserInfo()!=null || uri.getPort()!=-1 && uri.getPort()!=443) return null;
        String host=uri.getHost();
        if (host==null || !(X_HOST.matcher(host).matches() || MIRROR_HOST.matcher(host).matches())) return null;
        String path=uri.getPath();
        if (path==null) return null;
        Matcher m=STATUS.matcher(path);
        if (!m.matches()) return null;
        return URI.create("https://x.com/"+m.group(1)+"/status/"+m.group(2));
    }

    static String id(URI page) {
        if (page==null || page.getPath()==null) return "";
        Matcher m=STATUS.matcher(page.getPath());
        return m.matches()?m.group(2):"";
    }

    public static boolean isStatus(String page) { return canonical(MediaLinks.web(page))!=null; }

    static URI canonicalSpace(URI uri) {
        if (uri==null || !("https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme()))
                || uri.getUserInfo()!=null || uri.getPort()!=-1 && uri.getPort()!=443 || uri.getHost()==null
                || !uri.getHost().matches("(?i)(?:(?:www|mobile|m)\\.)?(?:x|twitter)\\.com")) return null;
        String path=uri.getRawPath();
        if (path==null) return null;
        Matcher space=SPACE.matcher(path);
        return space.matches()?URI.create("https://x.com/i/spaces/"+space.group(1)):null;
    }

    static URL fxEndpoint(URI official) throws IOException {
        URI page=canonical(official);
        if(page==null) throw new IOException("X 原帖链接无效");
        return new URL("https://api.fxtwitter.com/status/"+id(page));
    }

    static URL vxEndpoint(URI official) throws IOException {
        URI page=canonical(official);
        if(page==null) throw new IOException("X 原帖链接无效");
        return new URL("https://api.vxtwitter.com/Twitter/status/"+id(page));
    }

    static String syndicationToken(String statusId) {
        try {
            double num=Double.parseDouble(statusId);
            if(!Double.isFinite(num) || num<=0d) return "5";
            double scaled=(num/1e15d)*Math.PI;
            long intPart=(long)Math.floor(scaled);
            double frac=scaled-intPart;
            StringBuilder raw=new StringBuilder(Long.toString(intPart,36));
            for(int i=0;i<10 && frac>1e-12d;i++) {
                frac*=36d;
                int d=Math.min(35,(int)Math.floor(frac));
                raw.append(Character.forDigit(d,36));
                frac-=d;
            }
            String cleaned=raw.toString().replace("0","");
            return cleaned.isEmpty()?"5":cleaned;
        } catch(NumberFormatException ignored) {
            return "5";
        }
    }

    private PlatformMedia.Result readFxEmbed(URI official) throws IOException,org.json.JSONException {
        String json = readPublicJson(fxEndpoint(official), "MaobuFetch/Android", FxEmbedPost::status, 2, 4500, 6000);
        return FxEmbedPost.parse(new JSONObject(json), id(official), official.toString());
    }

    private PlatformMedia.Result readVxTwitter(URI official) throws IOException,org.json.JSONException {
        String json = readPublicJson(vxEndpoint(official), "MaobuFetch/Android", VxTwitterPost::status, 2, 5000, 9000);
        return VxTwitterPost.parse(new JSONObject(json), id(official), official.toString());
    }

    public static PlatformMedia.Cancel resolve(Activity activity,String page,String episodeId,PlatformMedia.Callback cb) {
        return resolve(activity,page,episodeId,null,cb);
    }

    public static PlatformMedia.Cancel resolve(Activity activity,String page,String episodeId,Proxy proxy,PlatformMedia.Callback cb) {
        return resolve(activity,page,cb,url->(HttpURLConnection)(proxy==null?url.openConnection():url.openConnection(proxy)));
    }

    static PlatformMedia.Cancel resolve(Activity activity,String page,PlatformMedia.Callback cb,Connections connections) {
        XDirect task=new XDirect(activity,cb,connections);
        URI source=MediaLinks.web(page);
        Once saved=approved.get(activity);
        new Thread(()->task.read(source,saved),"maobu-x-post").start();
        return task;
    }

    private void read(URI source,Once saved) {
        URI page=canonical(source);
        if (page==null && source!=null && "t.co".equalsIgnoreCase(source.getHost()) && source.getPort()==-1) {
            try { page=shortLink(source); }
            catch(IOException | IllegalArgumentException unavailable) { send(()->cb.failure("X 短链接未能展开，请检查网络或粘贴原帖链接"));return; }
        }
        URI space=canonicalSpace(page==null?source:page);
        if(space!=null) { send(()->cb.resolvedSpace(space.toString()));return; }
        if(page==null) { send(()->cb.failure("请粘贴含 status 编号的 X 帖子链接"));return; }
        URI target=page;
        String statusId=id(target);
        if(saved!=null && SystemClock.elapsedRealtime()-saved.approvedAt<60_000 &&
                statusId.equals(id(URI.create(saved.result.page)))) {
            main.post(()->{
                if(!available()) return;
                if(approved.get(activity)==saved) {
                    approved.remove(activity);
                    success(saved.result);
                } else new Thread(()->read(source,null),"maobu-x-post").start();
            });
            return;
        }
        try {
            PlatformMedia.Result result=readFxEmbed(target);
            main.post(()->success(result));
            return;
        } catch(XMediaAccess.Drm drm) {
            send(()->cb.failure(drm.getMessage()));return;
        } catch(IOException | IllegalArgumentException | org.json.JSONException unavailable) {
            // A missing or unavailable embed may still be visible directly on X.
            if(closed) return;
        }
        boolean officialRequiresAccount = false;
        try {
            JSONObject tweet=new JSONObject(publicJson(statusId));
            if(TweetMedia.blocksPublicFallback(tweet)) officialRequiresAccount = true;
            PlatformMedia.Result result=TweetMedia.publicPost(tweet,statusId,target.toString());
            if(!result.formats.isEmpty()) { main.post(()->success(result.asAnonymous()));return; }
        } catch(XMediaAccess.Drm drm) {
            send(()->cb.failure(drm.getMessage()));return;
        } catch(Exception unavailable) { /* The authenticated official page is an independent source. */ }
        if(!officialRequiresAccount && !closed) {
            try {
                PlatformMedia.Result result=readVxTwitter(target);
                main.post(()->success(result));
                return;
            } catch(XMediaAccess.Drm drm) {
                send(()->cb.failure(drm.getMessage()));return;
            } catch(IOException | IllegalArgumentException | org.json.JSONException unavailable) {
                if(closed) return;
            }
        }
        main.post(()->{
            if (!available()) return;
            session=new XPostView(activity,target,false,new XPostView.Listener() {
                public void ready(PlatformMedia.Result result) { success(result); }
                public void blocked(String reason) { finish(()->cb.access(target.toString(),reason)); }
                public void cancelled() { finish(cb::cancelled); }
            });
            session.start();
        });
    }

    private URI shortLink(URI url) throws IOException {
        URI current=URI.create("https://t.co"+url.getRawPath());
        for(int i=0;i<4 && !closed;i++) {
            String location=null;
            IOException hopError=null;
            for(int attempt=0;attempt<2 && !closed;attempt++) {
                HttpURLConnection http=open(current.toURL());
                try {
                    int status=http.getResponseCode();
                    if(status>=300 && status<400) location=http.getHeaderField("Location");
                    else if(status==200 && http.getContentType()!=null && http.getContentType().toLowerCase(java.util.Locale.ROOT).startsWith("text/html")) {
                        // t.co also serves a plain meta refresh to mobile browsers.
                        try(InputStream in=http.getInputStream()) { location=shortRefresh(MediaResolver.text(in,32768)); }
                    }
                    hopError=null;
                    break;
                } catch(IOException networkError) {
                    hopError=networkError;
                    if(attempt==0 && !closed) sleepQuietly(400);
                } finally { http.disconnect();connection=null; }
            }
            if(hopError!=null) throw hopError;
            if(location==null) return null;
            URI next=current.resolve(location);
            URI target=canonical(next);
            if(target==null) target=canonicalSpace(next);
            if(target!=null) return target;
            if(!("https".equalsIgnoreCase(next.getScheme()) || "http".equalsIgnoreCase(next.getScheme()))
                    || !"t.co".equalsIgnoreCase(next.getHost()) || next.getUserInfo()!=null || next.getPort()!=-1) return null;
            current="http".equalsIgnoreCase(next.getScheme()) ? URI.create("https://t.co"+next.getRawPath()) : next;
        }
        return null;
    }

    static String shortRefresh(String html) {
        Matcher tags=META.matcher(html);
        while(tags.find()) {
            String tag=tags.group();
            if(!REFRESH.matcher(tag).find()) continue;
            Matcher target=TARGET.matcher(tag);
            if(target.find()) {
                String raw=(target.group(1)!=null?target.group(1):target.group(2)).trim().replace("&amp;","&");
                if(raw.length()>=2 && ((raw.startsWith("'") && raw.endsWith("'")) || (raw.startsWith("\"") && raw.endsWith("\"")))) {
                    raw=raw.substring(1,raw.length()-1).trim();
                }
                return raw;
            }
        }
        return null;
    }

    private HttpURLConnection open(URL url) throws IOException {
        return open(url, 5000, 7000);
    }

    private HttpURLConnection open(URL url, int connectMs, int readMs) throws IOException {
        HttpURLConnection http=connections.open(url);
        connection=http;
        if(closed) { http.disconnect();throw new IOException("已取消"); }
        http.setConnectTimeout(connectMs);http.setReadTimeout(readMs);
        http.setInstanceFollowRedirects(false);http.setUseCaches(false);
        http.setRequestProperty("User-Agent",userAgent);
        return http;
    }

    private String publicJson(String statusId) throws IOException {
        URL endpoint = new URL("https://cdn.syndication.twimg.com/tweet-result?id=" + statusId
                + "&lang=en&token=" + syndicationToken(statusId));
        return readPublicJson(endpoint, userAgent, code -> "X 公开接口返回 HTTP " + code, 1, 3500, 4500);
    }

    private String readPublicJson(URL endpoint, String agent, IntFunction<String> statusMessage,
                                  int maxAttempts, int connectMs, int readMs) throws IOException {
        IOException lastError = new IOException("已取消 X 帖子解析");
        for (int attempt = 0; attempt < maxAttempts && !closed; attempt++) {
            HttpURLConnection http = null;
            int code = 0;
            String retryAfter = null;
            try {
                http = open(endpoint, connectMs, readMs);
                http.setRequestProperty("User-Agent", agent);
                http.setRequestProperty("Accept", "application/json");
                code = http.getResponseCode();
                if (code == 200) {
                    try (InputStream in = http.getInputStream()) {
                        return MediaResolver.text(in, 2 * 1024 * 1024);
                    }
                }
                lastError = new IOException(statusMessage.apply(code));
                if (code == 429 || code == 503) {
                    retryAfter = http.getHeaderField("Retry-After");
                }
            } catch (IOException error) {
                lastError = error;
            } finally {
                if (http != null) http.disconnect();
                connection = null;
            }
            // Give the next source a chance without sending another request to a
            // service that has explicitly asked us to wait.
            if (retryAfter != null && !retryAfter.trim().isEmpty()) throw lastError;
            // A network interruption (including an incomplete 200) can be retried once.
            if (code >= 300 && code < 500 && code != 429) throw lastError;
            if (attempt + 1 < maxAttempts && !closed) sleepQuietly(200);
        }
        throw lastError;
    }

    static java.util.List<MediaChoice> fetchPublicChoices(URI page, String statusId, String ua, Proxy proxy) {
        java.util.List<MediaChoice> choices = new java.util.ArrayList<>();
        URI official = canonical(page);
        if (official == null) return choices;
        PlatformMedia.Result parsed = fetchStaticResult(official, statusId, ua, proxy);
        if (parsed != null) {
            for (PlatformMedia.Format f : parsed.formats) {
                MediaChoice.add(choices, f.url, f.filename, f.label, "image".equals(f.kind) ? "http" : f.kind);
            }
        }
        return choices;
    }

    private static PlatformMedia.Result fetchStaticResult(URI official, String statusId, String ua, Proxy proxy) {
        try {
            String fx = fetchStaticJson(fxEndpoint(official), "MaobuFetch/Android", proxy, 4500, 6000);
            return FxEmbedPost.parse(new JSONObject(fx), statusId, official.toString());
        } catch (XMediaAccess.Drm drm) {
            throw drm;
        } catch (Exception ignored) {}
        try {
            String vx = fetchStaticJson(vxEndpoint(official), "MaobuFetch/Android", proxy, 5000, 9000);
            return VxTwitterPost.parse(new JSONObject(vx), statusId, official.toString());
        } catch (XMediaAccess.Drm drm) {
            throw drm;
        } catch (Exception ignored) {}
        try {
            URL synd = new URL("https://cdn.syndication.twimg.com/tweet-result?id=" + statusId
                    + "&lang=en&token=" + syndicationToken(statusId));
            String body = fetchStaticJson(synd, ua, proxy, 3500, 4500);
            PlatformMedia.Result res = TweetMedia.publicPost(new JSONObject(body), statusId, official.toString());
            if (!res.formats.isEmpty()) return res;
        } catch (XMediaAccess.Drm drm) {
            throw drm;
        } catch (Exception ignored) {}
        return null;
    }

    private static String fetchStaticJson(URL endpoint, String agent, Proxy proxy, int connectMs, int readMs) throws IOException {
        HttpURLConnection http = (HttpURLConnection) (proxy == null ? endpoint.openConnection() : endpoint.openConnection(proxy));
        try {
            http.setConnectTimeout(connectMs);
            http.setReadTimeout(readMs);
            http.setInstanceFollowRedirects(false);
            http.setUseCaches(false);
            http.setRequestProperty("User-Agent", agent);
            http.setRequestProperty("Accept", "application/json");
            if (http.getResponseCode() != 200) throw new IOException("HTTP " + http.getResponseCode());
            try (InputStream in = http.getInputStream()) {
                return MediaResolver.text(in, 2 * 1024 * 1024);
            }
        } finally {
            http.disconnect();
        }
    }

    private static void sleepQuietly(long millis) {
        try { Thread.sleep(millis); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
    }

    public static void authorize(Activity a,String page,Consumer<Boolean> done) {
        URI target=canonical(MediaLinks.web(page));
        if(target==null || a.isFinishing() || a.isDestroyed()) { done.accept(false);return; }
        new XPostView(a,target,true,new XPostView.Listener() {
            public void ready(PlatformMedia.Result result) {
                // X's per-post "Show" confirmation can be confined to this document. Hand the
                // already displayed choices to the immediately following retry, once, in memory.
                approved.put(a,new Once(result));
                new Handler(Looper.getMainLooper()).postDelayed(()->{
                    Once s=approved.get(a);
                    if(s!=null && s.result==result) approved.remove(a);
                },60000);
                done.accept(true);
            }
            public void blocked(String reason) {
                android.widget.Toast.makeText(a,reason,android.widget.Toast.LENGTH_LONG).show();
                done.accept(false);
            }
            public void cancelled() { done.accept(false); }
        }).start();
    }

    @Override public void cancel() {
        closed=true;
        HttpURLConnection http=connection;if(http!=null) http.disconnect();
        main.post(()->{if(session!=null) session.close();});
    }
    private boolean available() { return !closed && !activity.isFinishing() && !activity.isDestroyed(); }
    private void success(PlatformMedia.Result result) {
        if(result.source.isEmpty()) result.source="X 官方";
        finish(()->cb.success(result.withAccess(result.page,"")));
    }
    private void send(Runnable run) { main.post(()->finish(run)); }
    private void finish(Runnable run) {
        if(!available()) return;
        closed=true; if(session!=null) session.close();run.run();
    }
}
