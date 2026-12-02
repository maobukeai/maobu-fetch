package app.maobu.fetch.media;

import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class WebpageFileLinks {
    private static final int MAX_RESULTS = 200;
    private static final int MAX_URL = 4096;
    private static final int MAX_CHARS = 100_000;
    private static final Pattern BT_HASH = Pattern.compile("(?i)urn:btih:(?:[a-f0-9]{40}|[a-z2-7]{32})");

    private WebpageFileLinks() {}

    static URI page(String value) {
        URI page = MediaLinks.web(value);
        return MediaLinks.domain(page, "t.me") || MediaLinks.domain(page, "telegram.me")
                || MediaLinks.domain(page, "telegram.dog") || MediaLinks.domain(page, "telegram.org") ? null : page;
    }

    static JSONObject read(String raw) throws JSONException {
        if (raw == null || raw.length() > 220_000) throw new JSONException("Invalid link result");
        JSONObject extracted = new JSONObject(raw);
        if (extracted.optBoolean("protectedMedia")) return new JSONObject().put("blocked", true);
        JSONArray candidates = extracted.getJSONArray("links");
        Set<String> links = new LinkedHashSet<>();
        boolean truncated = extracted.optBoolean("truncated");
        int chars = 0;
        for (int i = 0; i < candidates.length(); i++) {
            Object entry = candidates.get(i);
            if (!(entry instanceof String url) || url.length() > MAX_URL || !allowed(url) || links.contains(url)) continue;
            if (links.size() == MAX_RESULTS || chars + url.length() > MAX_CHARS) {
                truncated = true;
                break;
            }
            links.add(url);
            chars += url.length();
        }
        return new JSONObject().put("links", new JSONArray(links)).put("truncated", truncated);
    }

    private static boolean allowed(String value) {
        if (value.chars().anyMatch(Character::isISOControl)) return false;
        if (!value.toLowerCase(Locale.ROOT).startsWith("magnet:?")) return page(value) != null;
        try {
            for (String param : value.substring(8).split("&")) {
                if (param.startsWith("xt=") && BT_HASH.matcher(URLDecoder.decode(param.substring(3),
                        StandardCharsets.UTF_8.name())).matches()) return true;
            }
        } catch (Exception invalid) { return false; }
        return false;
    }
}
