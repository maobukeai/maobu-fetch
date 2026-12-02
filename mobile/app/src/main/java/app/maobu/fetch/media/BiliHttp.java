package app.maobu.fetch.media;

import android.webkit.CookieManager;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.util.zip.GZIPInputStream;

/** Requests metadata only from Bilibili. Cookies are always selected for the exact request URL. */
final class BiliHttp {
    static final String API = "https://api.bilibili.com";
    static final String LIVE = "https://api.live.bilibili.com";
    static final class Access extends IOException {
        Access(String message) { super(message); }
    }
    private final String ua;
    private boolean account;
    private volatile boolean cancelled;
    private volatile HttpURLConnection active;

    BiliHttp(String ua) { this.ua = ua; }

    void useAccount(boolean value) { account = value; }
    boolean usingAccount() { return account; }
    boolean hasAccount() {
        String cookies = CookieManager.getInstance().getCookie(API + "/");
        if (cookies == null) return false;
        for (String pair : cookies.split(";")) {
            String value=pair.trim();
            if (value.startsWith("SESSDATA=") && value.length()>9) return true;
        }
        return false;
    }

    void cancel() {
        cancelled = true;
        HttpURLConnection current = active;
        if (current != null) current.disconnect();
    }
    boolean cancelled() { return cancelled; }

    static boolean official(URI uri) {
        return uri != null && uri.getUserInfo() == null && uri.getHost() != null
                && ("https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme()))
                && (uri.getPort() == -1 || uri.getPort() == 443)
                && (MediaLinks.domain(uri,"bilibili.com") || shortLink(uri));
    }
    private static boolean shortLink(URI uri) {
        return MediaLinks.domain(uri,"b23.tv") || MediaLinks.domain(uri,"bili2233.cn");
    }
    private HttpURLConnection connect(URI uri, String referer) throws IOException {
        if (!official(uri) || cancelled) throw new IOException("B 站链接无效或解析已取消");
        HttpURLConnection conn = (HttpURLConnection)uri.toURL().openConnection();
        conn.setInstanceFollowRedirects(false);
        conn.setConnectTimeout(9000);
        conn.setReadTimeout(12000);
        conn.setRequestProperty("User-Agent", ua);
        conn.setRequestProperty("Accept", "application/json,text/html;q=0.8");
        conn.setRequestProperty("Referer", referer);
        if (account && "https".equalsIgnoreCase(uri.getScheme()) && MediaLinks.domain(uri,"bilibili.com")) {
            String cookies = CookieManager.getInstance().getCookie(uri.toString());
            if (cookies != null && !cookies.isEmpty()) conn.setRequestProperty("Cookie",cookies);
        }
        active = conn;
        if (cancelled) { conn.disconnect(); throw new IOException("解析已取消"); }
        return conn;
    }

    URI expand(URI uri) throws IOException {
        if (!official(uri)) throw new IOException("请输入 B 站官方作品链接");
        for (int i=0; i<5 && shortLink(uri); i++) {
            HttpURLConnection conn=connect(uri,"https://www.bilibili.com/");
            try {
                int status = conn.getResponseCode();
                String next = conn.getHeaderField("Location");
                if (status<300 || status>=400 || next==null) throw new IOException("B 站短链未返回作品地址，请复制作品链接重试");
                uri=uri.resolve(next);
                if (!official(uri)) throw new IOException("短链未指向 B 站作品");
            } finally {conn.disconnect();}
        }
        return uri;
    }

    JSONObject data(String url, String page) throws IOException, JSONException {
        HttpURLConnection conn=connect(URI.create(url),page);
        try {
            int status=conn.getResponseCode();
            if (status==401 || status==403)
                throw new Access("B 站要求确认账号或访问状态，请打开官方页面处理后重试");
            if (status!=200) throw new IOException("B 站接口暂时无法访问（HTTP "+status+"）");
            try (InputStream raw=conn.getInputStream();
                 InputStream in="gzip".equalsIgnoreCase(conn.getContentEncoding())?new GZIPInputStream(raw):raw) {
                JSONObject response=new JSONObject(MediaResolver.text(in,8*1024*1024));
                int code=response.optInt("code",-1);
                if (code!=0) throw problem(code);
                JSONObject data=response.optJSONObject("data");
                if (data==null) data=response.optJSONObject("result");
                if (data==null) throw new IOException("B 站尚未返回作品或直播信息");
                return data;
            }
        } finally {conn.disconnect();}
    }
    private static IOException problem(int code) {
        if (code==-101 || code==-10403 || code==-403 || code==-352 || code==-412 || code==6002003 || code==87007)
            return new Access("B 站当前账号或地区无法获取该作品，请在官方页面确认权限后重试");
        if (code==-404 || code==62002) return new IOException("B 站作品已删除、未公开或链接无效");
        return new IOException("B 站暂未提供该作品（代码 "+code+"），请稍后重试");
    }
}
