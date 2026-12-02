package app.maobu.fetch.media;

import java.net.URI;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class MediaLinks {
    private static final Pattern LINK = Pattern.compile("(?i)(?:https?://|magnet:\\?|tg://)[^\\s<>\"，。；、【】《》]+");
    private static final Pattern WORK = Pattern.compile("/(?:video|note|slides|status)/(\\d+)(?:/|$)");
    private static final Pattern MODAL = Pattern.compile("(?:^|&)modal_id=(\\d+)(?:&|$)");
    private static final Pattern LANZOU_HOST = Pattern.compile("(?i)(?:[a-z0-9-]+\\.)*lanzou[a-z]?\\.com");
    private static final String[] PLATFORMS = {"douyin.com", "iesdouyin.com", "amemv.com", "x.com", "twitter.com",
        "t.co", "tiktok.com", "bilibili.com", "b23.tv", "bili2233.cn", "youtube.com", "youtu.be", "weibo.com",
        "weibo.cn", "t.cn", "xiaohongshu.com", "rednote.com", "xhslink.com", "xhslink.cn", "kuaishou.com", "gifshow.com", "kwai.com", "chenzhongtech.com", "ixigua.com",
        "t.me", "telegram.me", "telegram.dog",
        "pan.baidu.com", "yun.baidu.com", "pan.quark.cn", "drive.quark.cn", "mypikpak.com", "mypikpak.net",
        "123pan.com", "123pan.cn", "123865.com", "123684.com", "123952.com"};

    static String extract(String value) {
        Matcher link = LINK.matcher(value == null ? "" : value);
        return link.find() ? link.group().replaceAll("[.,;!！)）』”’]+$", "") : "";
    }

    static URI web(String value) {
        try {
            URI uri = URI.create(value);
            if (uri.getUserInfo() != null || uri.getHost() == null) return null;
            return ("https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme())) ? uri : null;
        } catch (RuntimeException ignored) {
            return null;
        }
    }

    static boolean domain(URI uri, String domain) {
        if (uri == null || uri.getHost() == null) return false;
        String host = uri.getHost().toLowerCase(Locale.ROOT);
        return host.equals(domain) || host.endsWith("." + domain);
    }

    static boolean page(String url) {
        URI uri = web(url);
        if (uri == null || uri.getPath().matches("(?i).*\\.(mp4|m4a|webm|m3u8|mpd|zip|apk|pdf|torrent|jpg|png|webp)$")) return false;
        if (LANZOU_HOST.matcher(uri.getHost()).matches()) return true;
        for (String platform : PLATFORMS) if (domain(uri, platform)) return true;
        return false;
    }

    static String id(URI uri) {
        if (uri == null) return "";
        Matcher work = WORK.matcher(uri.getPath());
        if (work.find()) return work.group(1);
        Matcher modal = MODAL.matcher(uri.getQuery() == null ? "" : uri.getQuery());
        return modal.find() ? modal.group(1) : "";
    }

    static boolean gallery(URI uri) {
        return uri != null && (uri.getPath().contains("/note/") || uri.getPath().contains("/slides/"));
    }

    static String filename(String title, String suffix) {
        return filename(title, 0, suffix);
    }

    static String filename(String title, int index, String suffix) {
        String cleaned = title.replaceAll("[\\p{Cntrl}/\\\\:*?\"<>|]", " ").replaceAll("\\s+", " ").trim();
        String ordinal = index > 0 ? "-" + index : "";
        // Bound by code points, reserving space for an album item's distinguishing ordinal.
        int maxTitle = 52 - ordinal.length();
        if (cleaned.codePointCount(0, cleaned.length()) > maxTitle) {
            cleaned = cleaned.substring(0, cleaned.offsetByCodePoints(0, maxTitle));
        }
        return (cleaned.isEmpty() ? "媒体文件" : cleaned) + ordinal + "." + suffix;
    }

    static String referer(String page, String target) {
        URI from = web(page), to = web(target);
        if (from == null || to == null || ("https".equalsIgnoreCase(from.getScheme()) && !"https".equalsIgnoreCase(to.getScheme()))) return "";
        String origin = from.getScheme() + "://" + from.getRawAuthority();
        if (from.getScheme().equalsIgnoreCase(to.getScheme()) && from.getRawAuthority().equalsIgnoreCase(to.getRawAuthority())) {
            return origin + from.getRawPath();
        }
        return origin + "/";
    }
}
