package app.maobu.fetch;

import android.webkit.CookieManager;
import java.net.URI;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/** Export only cookies the WebView would send to the provider's HTTPS API. */
final class DriveCookies {
    static String forShare(String provider, String share) {
        URI uri = secureShare(share);
        if (uri == null) return null;
        String host = uri.getHost().toLowerCase(Locale.ROOT);
        if (provider.equals("baidupan") && (host.equals("pan.baidu.com") || host.equals("yun.baidu.com"))) {
            return CookieManager.getInstance().getCookie("https://pan.baidu.com/");
        }
        if (provider.equals("pan123") && isPan123Host(host)) {
            // Merge API session cookies across 123Pan mirror hosts so login/LAN-sync on any mirror works.
            CookieManager cm = CookieManager.getInstance();
            java.util.LinkedHashMap<String, String> merged = new java.util.LinkedHashMap<>();
            String[] origins = new String[]{
                    "https://www.123684.com/api/share/download/info",
                    "https://www.123pan.com/",
                    "https://www.123pan.cn/",
                    "https://" + host + "/"
            };
            for (String origin : origins) {
                String raw = cm.getCookie(origin);
                if (raw == null || raw.trim().isEmpty()) continue;
                for (String part : raw.split(";")) {
                    int eq = part.indexOf('=');
                    if (eq <= 0) continue;
                    String name = part.substring(0, eq).trim();
                    if (!name.isEmpty() && !merged.containsKey(name)) {
                        merged.put(name, part.trim());
                    }
                }
            }
            if (merged.isEmpty()) return null;
            return String.join("; ", merged.values());
        }
        if (provider.equals("quark") && (host.equals("pan.quark.cn") || host.equals("drive.quark.cn"))) {
            StringBuilder jar = new StringBuilder();
            String shares = "/1/clouddrive/share/sharepage/";
            appendApiCookies(jar, "drive.quark.cn", shares + "token", shares + "detail", shares + "save", "/1/clouddrive/task");
            appendApiCookies(jar, "drive-pc.quark.cn", "/1/clouddrive/file/download");
            return jar.length() > 0 ? jar.toString() : null;
        }
        if (provider.equals("lanzou") && isLanzouHost(host)) {
            return CookieManager.getInstance().getCookie(share);
        }
        return null;
    }

    static boolean isLanzouShare(String share) {
        URI uri = secureShare(share);
        return uri != null && isLanzouHost(uri.getHost().toLowerCase(Locale.ROOT));
    }

    private static boolean isLanzouHost(String host) {
        return host.matches("(?:[a-z0-9-]+\\.)*(?:i?lanzou[a-z]?|lanzo[a-z]?)\\.(?:com|cn|net)");
    }

    static String pan123PassCode(String share) {
        URI secure = secureShare(share);
        if (secure == null || !isPan123Host(secure.getHost().toLowerCase(Locale.ROOT))) return "";
        android.net.Uri uri = android.net.Uri.parse(share);
        for (String name : uri.getQueryParameterNames()) {
            if (!isPan123PassParam(name)) continue;
            String code = uri.getQueryParameter(name);
            if (code != null && !code.trim().isEmpty()) return code;
        }
        return "";
    }

    private static boolean isPan123PassParam(String name) {
        return "pwd".equalsIgnoreCase(name) || "p".equalsIgnoreCase(name)
                || "passcode".equalsIgnoreCase(name) || "pass_code".equalsIgnoreCase(name)
                || "sharepwd".equalsIgnoreCase(name) || "code".equalsIgnoreCase(name);
    }

    private static URI secureShare(String share) {
        try {
            URI uri = URI.create(share);
            if ("https".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null && uri.getUserInfo() == null
                    && (uri.getPort() == -1 || uri.getPort() == 443)) return uri;
        } catch (IllegalArgumentException malformed) { return null; }
        return null;
    }

    private static boolean isPan123Host(String host) {
        return host.matches("(?:[a-z0-9-]+\\.)*(?:123pan\\.(?:com|cn)|123(?:592|684|685|865|912|952)\\.com)");
    }

    private static void appendApiCookies(StringBuilder jar, String host, String... paths) {
        CookieManager cookies = CookieManager.getInstance();
        String origin = "https://" + host;
        List<String> root = cookiePairs(cookies.getCookie(origin + "/"));
        appendCookies(jar, host, "/", root);
        for (String path : paths) {
            List<String> additional = cookiePairs(cookies.getCookie(origin + path));
            // The browser lists applicable root cookies at the endpoint too.
            for (String pair : root) additional.remove(pair);
            appendCookies(jar, host, path, additional);
        }
    }

    private static List<String> cookiePairs(String cookies) {
        List<String> pairs = new ArrayList<>();
        if (cookies == null) return pairs;
        for (String pair : cookies.split(";")) {
            int separator = pair.indexOf('=');
            if (separator < 1 || pair.chars().anyMatch(Character::isISOControl)) continue;
            String name = pair.substring(0, separator).trim();
            if (!name.isEmpty()) pairs.add(name + '\t' + pair.substring(separator + 1).trim());
        }
        return pairs;
    }

    private static void appendCookies(StringBuilder jar, String host, String path, List<String> pairs) {
        for (String pair : pairs)
            jar.append(host).append("\tFALSE\t").append(path).append("\tTRUE\t0\t").append(pair).append('\n');
    }
}
