package app.maobu.fetch.media;

import android.webkit.CookieManager;
import java.net.URI;
import org.json.JSONException;
import org.json.JSONObject;

/** Access to the user's own WebView session is limited to known first-party HTTPS hosts. */
final class PlatformSession {
    private static final String[][] HOSTS = {
        {"bilibili.com", "www.bilibili.com", "m.bilibili.com", "t.bilibili.com", "api.bilibili.com", "api.live.bilibili.com", "live.bilibili.com"},
        {"douyin.com", "www.douyin.com", "m.douyin.com", "live.douyin.com", "douyinliving.com", "iesdouyin.com", "www.iesdouyin.com", "webcast.amemv.com"},
        {"x.com", "www.x.com", "twitter.com", "www.twitter.com", "api.x.com"},
        {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"},
        {"tiktok.com", "www.tiktok.com", "m.tiktok.com"},
        {"weibo.com", "www.weibo.com", "video.weibo.com", "weibo.cn", "m.weibo.cn"},
        {"xiaohongshu.com", "www.xiaohongshu.com"},
        {"kuaishou.com", "www.kuaishou.com", "m.kuaishou.com", "v.kuaishou.com", "gifshow.com", "www.gifshow.com", "kwai.com", "www.kwai.com"},
        {"ixigua.com", "www.ixigua.com", "m.ixigua.com"},
        {"rednote.com", "www.rednote.com", "redbook.com", "www.redbook.com"}
    };
    private static final String[][] SHORT_HOSTS = {
        {"b23.tv", "bili2233.cn"}, {"v.douyin.com", "iesdouyin.com", "www.iesdouyin.com"},
        {"t.co", "m.x.com", "mobile.x.com", "m.twitter.com", "mobile.twitter.com",
         "fxtwitter.com", "vxtwitter.com", "fixupx.com", "fixvx.com", "twittpr.com"},
        {"youtu.be"}, {"vm.tiktok.com", "vt.tiktok.com"}, {"t.cn"},
        {"xhslink.com", "www.xhslink.com", "xhslink.cn", "www.xhslink.cn"},
        {"chenzhongtech.com", "www.chenzhongtech.com", "v.m.chenzhongtech.com", "m.gifshow.com", "gifshow.com", "www.gifshow.com", "kwai.com"},
        {"v.ixigua.com"}, {}
    };

    private PlatformSession() {}

    private static int platform(String page) {
        URI uri = MediaLinks.web(page);
        if (uri == null || uri.getHost() == null) return -1;
        boolean https = "https".equalsIgnoreCase(uri.getScheme()) && (uri.getPort() == -1 || uri.getPort() == 443);
        boolean http = "http".equalsIgnoreCase(uri.getScheme()) && (uri.getPort() == -1 || uri.getPort() == 80);
        if (!https && !http) return -1;
        String hostLower = uri.getHost().toLowerCase(java.util.Locale.ROOT);
        for (int i = 0; i < HOSTS.length; i++) {
            if (https) {
                for (String host : HOSTS[i]) if (host.equalsIgnoreCase(hostLower)) return i;
            }
            for (String host : SHORT_HOSTS[i]) {
                if (host.equalsIgnoreCase(hostLower) || hostLower.endsWith("." + host)) return i;
            }
        }
        return -1;
    }

    static boolean supports(String page) {
        return platform(page) >= 0;
    }

    static String snapshot(String page) throws JSONException {
        JSONObject cookies = new JSONObject();
        int index = platform(page);
        if (index < 0) return cookies.toString();
        CookieManager jar = CookieManager.getInstance();
        for (String host : HOSTS[index]) {
            String header = jar.getCookie("https://" + host + "/");
            if (header != null && !header.isEmpty() && header.length() <= 16384)
                cookies.put(host, header);
        }
        return cookies.toString();
    }
}
