package app.maobu.fetch;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import app.maobu.fetch.media.PlatformMedia;
import app.maobu.fetch.media.PublicPostFormats;
import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;
import org.json.JSONObject;

/** Routes exact Telegram message URLs to the public parser or the system's official link handler. */
final class TelegramPosts {
    static final String PLATFORM = "Telegram";
    static final String SOURCE = "telegram";
    private static final Pattern USERNAME = Pattern.compile("[a-zA-Z][a-zA-Z0-9_]{0,31}");
    private static final Pattern RESERVED = Pattern.compile("addemoji|addlist|addstickers|addstyle|addtheme|auction|auth"
            + "|boost|c|call|confirmphone|contact|giftcode|invoice|joinchat|login|msg|nft|oauth|proxy|s|setlanguage|share|socks|web",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern TIMESTAMP = Pattern.compile("[0-9hms:]{1,32}", Pattern.CASE_INSENSITIVE);
    private static final Pattern TRAILING = Pattern.compile("[，。；、！,;!）)\\]】'\"]+$");

    private static final Pattern BARE_SITE = Pattern.compile("^(?:www\\.)?(?:t\\.me|telegram\\.me|telegram\\.dog)/.+", Pattern.CASE_INSENSITIVE);

    private TelegramPosts() {}

    static String normalize(String raw) {
        if (raw == null) return "";
        String cleaned = TRAILING.matcher(raw.trim()).replaceAll("");
        if (cleaned.isEmpty() || cleaned.length() > 8192) return "";
        if (cleaned.regionMatches(true, 0, "tg://", 0, 5)) return normalizeTgScheme(cleaned);
        if (BARE_SITE.matcher(cleaned).matches()) cleaned = "https://" + cleaned;
        URI url = parse(cleaned);
        if (url == null || url.getHost() == null || url.getRawUserInfo() != null) return cleaned;
        String host = url.getHost().toLowerCase(Locale.ROOT);
        String bare = host.startsWith("www.") ? host.substring(4) : host;
        if (!isSiteHost(bare)) return cleaned;
        boolean https = "https".equalsIgnoreCase(url.getScheme()) && (url.getPort() == -1 || url.getPort() == 443);
        boolean http = "http".equalsIgnoreCase(url.getScheme()) && (url.getPort() == -1 || url.getPort() == 80);
        if (!https && !http) return cleaned;
        String path = url.getRawPath() == null ? "" : url.getRawPath();
        String query = url.getRawQuery();
        return "https://" + bare + path + (query == null || query.isEmpty() ? "" : "?" + query);
    }

    private static String normalizeTgScheme(String raw) {
        URI uri = parse(raw);
        if (uri == null || uri.getHost() == null) return raw;
        Map<String, String> params = queryParams(uri.getRawQuery());
        String host = uri.getHost().toLowerCase(Locale.ROOT);
        StringBuilder out = new StringBuilder("https://t.me/");
        if ("resolve".equals(host)) {
            String domain = params.get("domain");
            if (domain == null || !username(domain)) return raw;
            out.append(domain);
            String post = params.get("post");
            String thread = params.get("thread");
            if (post != null && id(post, Integer.MAX_VALUE)) {
                if (thread != null && id(thread, Integer.MAX_VALUE)) out.append('/').append(thread);
                out.append('/').append(post);
            }
        } else if ("privatepost".equals(host)) {
            String channel = params.get("channel");
            String post = params.get("post");
            if (channel == null || post == null || !id(channel, Long.MAX_VALUE) || !id(post, Integer.MAX_VALUE)) return raw;
            out.append("c/").append(channel);
            String thread = params.get("thread");
            if (thread != null && id(thread, Integer.MAX_VALUE)) out.append('/').append(thread);
            out.append('/').append(post);
        } else {
            return raw;
        }
        StringBuilder query = new StringBuilder();
        for (String key : new String[]{"single", "comment", "thread", "t"}) {
            if (!params.containsKey(key)) continue;
            String value = params.get(key);
            if ("single".equals(key)) {
                if (query.length() > 0) query.append('&');
                query.append("1".equals(value) ? "single=1" : "single");
                continue;
            }
            if (value == null || value.isEmpty()) continue;
            boolean valid = "t".equals(key)
                    ? TIMESTAMP.matcher(value).matches()
                    : id(value, Integer.MAX_VALUE);
            if (!valid) continue;
            if (query.length() > 0) query.append('&');
            query.append(key).append('=').append(value);
        }
        if (query.length() > 0) out.append('?').append(query);
        return out.toString();
    }

    private static Map<String, String> queryParams(String raw) {
        Map<String, String> out = new LinkedHashMap<>();
        if (raw == null || raw.isEmpty()) return out;
        for (String pair : raw.split("&")) {
            int eq = pair.indexOf('=');
            String key = eq >= 0 ? pair.substring(0, eq) : pair;
            String val = eq >= 0 ? pair.substring(eq + 1) : "";
            try {
                out.put(URLDecoder.decode(key, StandardCharsets.UTF_8.name()).toLowerCase(Locale.ROOT),
                        URLDecoder.decode(val, StandardCharsets.UTF_8.name()));
            } catch (Exception ignored) { /* Skip malformed query token. */ }
        }
        return out;
    }

    static boolean isSite(String value) {
        URI url = parse(normalize(value));
        return isSite(url);
    }

    private static boolean isSite(URI url) {
        return url != null && url.getHost() != null && isSiteHost(url.getHost().toLowerCase(Locale.ROOT));
    }

    private static boolean isSiteHost(String host) {
        switch (host) {
            case "t.me": case "telegram.me": case "telegram.dog": return true;
            default: return false;
        }
    }

    static boolean isMessage(String value) {
        URI url = parse(normalize(value));
        if (!isSite(url) || !"https".equalsIgnoreCase(url.getScheme()) || url.getRawUserInfo() != null
                || (url.getPort() != -1 && url.getPort() != 443) || url.getRawPath() == null) return false;
        String[] path = url.getRawPath().replaceFirst("^/", "").replaceFirst("/$", "").split("/", -1);
        if (path.length < 2 || path.length > 4 || !id(path[path.length - 1], Integer.MAX_VALUE)) return false;
        if (path[0].equals("c")) {
            return (path.length == 3 || path.length == 4) && id(path[1], Long.MAX_VALUE)
                    && (path.length == 3 || id(path[2], Integer.MAX_VALUE));
        }
        if (path[0].equals("s")) {
            return (path.length == 3 && username(path[1]))
                    || (path.length == 4 && username(path[1]) && id(path[2], Integer.MAX_VALUE));
        }
        return username(path[0]) && (path.length == 2 || (path.length == 3 && id(path[1], Integer.MAX_VALUE)));
    }

    static boolean open(Activity activity, String value) {
        Intent nativeTg = tgSchemeIntent(value);
        if (nativeTg != null) {
            try {
                activity.startActivity(nativeTg);
                return true;
            } catch (ActivityNotFoundException | SecurityException ignored) {
                // Fall back to HTTPS browser/app-link intent when no Telegram client handles tg://.
            }
        }
        Intent intent = originalMessageIntent(value);
        if (intent == null) return false;
        try {
            activity.startActivity(intent);
            return true;
        } catch (ActivityNotFoundException | SecurityException unavailable) {
            return false;
        }
    }

    static Intent tgSchemeIntent(String value) {
        String target = normalize(value);
        if (!isMessage(target) && !isChannel(target)) return null;
        URI url = parse(target);
        if (url == null || url.getRawPath() == null) return null;
        String[] path = url.getRawPath().replaceFirst("^/", "").replaceFirst("/$", "").split("/", -1);
        Map<String, String> params = queryParams(url.getRawQuery());
        StringBuilder out = new StringBuilder();
        if (path.length >= 3 && "c".equals(path[0])) {
            out.append("tg://privatepost?channel=").append(path[1]);
            if (path.length == 4) out.append("&thread=").append(path[2]).append("&post=").append(path[3]);
            else out.append("&post=").append(path[2]);
        } else {
            int offset = "s".equals(path[0]) ? 1 : 0;
            out.append("tg://resolve?domain=").append(path[offset]);
            if (path.length - offset == 2) out.append("&post=").append(path[offset + 1]);
            else if (path.length - offset == 3) out.append("&thread=").append(path[offset + 1]).append("&post=").append(path[offset + 2]);
        }
        for (String key : new String[]{"single", "comment", "thread", "t"}) {
            if (!params.containsKey(key)) continue;
            if ("thread".equals(key) && out.indexOf("&thread=") >= 0) continue;
            String val = params.get(key);
            if ("single".equals(key)) {
                out.append("&single=1");
                continue;
            }
            if (val == null || val.isEmpty()) continue;
            boolean valid = "t".equals(key) ? TIMESTAMP.matcher(val).matches() : id(val, Integer.MAX_VALUE);
            if (valid) out.append('&').append(key).append('=').append(val);
        }
        return new Intent(Intent.ACTION_VIEW, Uri.parse(out.toString()));
    }

    static Intent originalMessageIntent(String value) {
        String target = normalize(value);
        return (isMessage(target) || isChannel(target))
                ? new Intent(Intent.ACTION_VIEW, Uri.parse(target)).addCategory(Intent.CATEGORY_BROWSABLE)
                : null;
    }

    static boolean isChannel(String value) {
        URI url = parse(normalize(value));
        if (!isSite(url) || !"https".equalsIgnoreCase(url.getScheme()) || url.getRawUserInfo() != null
                || (url.getPort() != -1 && url.getPort() != 443) || url.getRawPath() == null) return false;
        String[] path = url.getRawPath().replaceFirst("^/", "").replaceFirst("/$", "").split("/", -1);
        return (path.length == 1 && username(path[0]))
                || (path.length == 2 && path[0].equals("s") && username(path[1]));
    }

    static PlatformMedia.Result result(JSONObject info) {
        PlatformMedia.Result result = PublicPostFormats.result(info);
        result.source = PLATFORM;
        return result;
    }

    private static boolean username(String value) {
        return USERNAME.matcher(value).matches() && !RESERVED.matcher(value).matches();
    }

    private static boolean id(String value, long max) {
        if (value.isEmpty() || !value.chars().allMatch(digit -> digit >= '0' && digit <= '9')) return false;
        try {
            long id = Long.parseLong(value);
            return id > 0 && id <= max;
        } catch (NumberFormatException invalid) { return false; }
    }

    private static URI parse(String value) {
        if (value == null || value.length() > 8192) return null;
        try { return URI.create(value); }
        catch (IllegalArgumentException invalid) { return null; }
    }
}
