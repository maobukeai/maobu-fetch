package app.maobu.fetch.media;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Decodes the room-scoped data that Douyin serves with its official mobile live page. */
final class DouyinLive {
    private static final Pattern FLIGHT = Pattern.compile(
            "(?:self|window)\\.__(?:rsc|pace)_f\\.push\\((\\[.*?\\])\\)\\s*;?", Pattern.DOTALL);
    private static final Pattern DIM = Pattern.compile("(\\d{2,5})[xX×](\\d{2,5})");
    private static final Pattern ROOM = Pattern.compile("/(?:reflow|share/live)/(\\d+)(?:/|$)");
    private static final Pattern WEB_RID = Pattern.compile("^/([0-9A-Za-z_]{1,64})(?:/|$)");
    private static final Set<String> RESERVED_PATHS = new HashSet<>(Arrays.asList(
            "webcast", "root", "category", "search", "follow", "hot", "square", "live"));

    static String room(String page) {
        URI uri = MediaLinks.web(page);
        if (uri == null) return "";
        Matcher match = ROOM.matcher(uri.getPath());
        return match.find() ? match.group(1) : "";
    }

    static String webRid(String page) {
        URI uri = MediaLinks.web(page);
        if (uri == null || !(MediaLinks.domain(uri, "live.douyin.com") || MediaLinks.domain(uri, "douyinliving.com"))) return "";
        String path = uri.getPath();
        if (path == null) return "";
        Matcher match = WEB_RID.matcher(path);
        if (!match.find()) return "";
        String candidate = match.group(1);
        return RESERVED_PATHS.contains(candidate.toLowerCase(java.util.Locale.ROOT)) ? "" : candidate;
    }

    static boolean isLive(String page) {
        URI uri = MediaLinks.web(page);
        return !room(page).isEmpty() || MediaLinks.domain(uri, "live.douyin.com")
                || MediaLinks.domain(uri, "douyinliving.com")
                || (uri != null && uri.getPath() != null && uri.getPath().matches("/(?:root/)?live(?:/.*)?"));
    }

    static PlatformMedia.Result parse(String page, String html) throws Exception {
        String roomId = room(page);
        String rid = roomId.isEmpty() ? webRid(page) : "";
        String expected = roomId.isEmpty() ? rid : roomId;
        if (expected.isEmpty()) return null;
        StringBuilder flight = new StringBuilder();
        Matcher matcher = FLIGHT.matcher(html);
        while (matcher.find()) {
            try {
                JSONArray packet = new JSONArray(matcher.group(1));
                if (packet.optInt(0) == 1) flight.append(packet.optString(1));
            } catch (JSONException ignored) {
                // Skip non-JSON or unrelated script push payloads.
            }
        }
        Map<String, JSONObject> texts = new HashMap<>();
        JSONObject room = roomData(
                flight.toString().getBytes(StandardCharsets.UTF_8),
                expected,
                !rid.isEmpty(),
                texts);
        if (room == null) return null;
        int status = room.optInt("status", -1);
        if (status == 0 || status == 3 || status == 4) {
            throw new IllegalStateException("这个抖音直播间已下播");
        }
        if (status != 2) return null;
        JSONObject stream = obj(room, "streamUrl", "stream_url");
        if (stream == null) return null;
        String title = room.optString("title", "").trim();
        if (title.isEmpty()) title = "抖音直播 " + expected;
        JSONObject core = obj(stream, "liveCoreSdkData", "live_core_sdk_data");
        JSONObject pull = core == null ? null : obj(core, "pullData", "pull_data");
        List<PlatformMedia.Format> formats = new ArrayList<>();
        if (pull != null) {
            Object encoded = opt(pull, "streamData", "stream_data");
            JSONObject tiers = encoded instanceof JSONObject
                    ? (JSONObject) encoded
                    : texts.get(String.valueOf(encoded));
            if (tiers == null && encoded instanceof String && ((String) encoded).startsWith("{")) {
                try {
                    tiers = new JSONObject((String) encoded);
                } catch (JSONException ignored) {
                    tiers = null;
                }
            }
            JSONObject data = tiers == null ? null : tiers.optJSONObject("data");
            JSONObject options = pull.optJSONObject("options");
            JSONArray qualities = options == null ? null : options.optJSONArray("qualities");
            if (data != null && qualities != null) {
                for (int i = 0; i < qualities.length(); i++) {
                    JSONObject q = qualities.optJSONObject(i);
                    if (q == null || flagged(q, "disable")) continue;
                    String sdkKey = str(q, "sdkKey", "sdk_key");
                    JSONObject tier = data.optJSONObject(sdkKey);
                    JSONObject main = tier == null ? null : tier.optJSONObject("main");
                    if (main == null || flagged(main, "enableEncryption") || flagged(main, "enable_encryption")) {
                        continue;
                    }
                    String name = q.optString("name", "直播");
                    String dimensions = q.optString("resolution", "");
                    Matcher dim = DIM.matcher(dimensions);
                    int height = dim.matches()
                            ? Math.min(Integer.parseInt(dim.group(1)), Integer.parseInt(dim.group(2)))
                            : 0;
                    int rank = Math.max(0, Math.min(q.optInt("level"), 1000));
                    String label = height > 0 ? name + " · " + dimensions.replace('x', '×') : name;
                    long rate = q.has("vBitRate") ? q.optLong("vBitRate") : q.optLong("v_bit_rate");
                    add(formats, title, label, main.optString("flv"), false, height, rank, rate, page);
                    add(formats, title, label, main.optString("hls"), true, height, rank, rate, page);
                }
                // When explicit per-format security metadata exists, only its clear, enabled tiers are eligible.
                return new PlatformMedia.Result(page, title, formats, Collections.emptyList());
            }
            // Unreadable per-quality settings cannot establish which of the mirror URLs are clear.
            if (qualities != null || encoded != null && encoded != JSONObject.NULL) return null;
        }
        JSONObject names = obj(stream, "resolutionName", "resolution_name");
        map(formats, obj(stream, "flvPullUrl", "flv_pull_url"), names, false, title, page);
        map(formats, obj(stream, "hlsPullUrlMap", "hls_pull_url_map"), names, true, title, page);
        if (formats.isEmpty()) {
            add(formats, title, "直播", str(stream, "hlsPullUrl", "hls_pull_url"), true, 0, 0, 0, page);
        }
        return new PlatformMedia.Result(page, title, formats, Collections.emptyList());
    }

    // A Flight T record declares its UTF-8 byte length and can span several script elements.
    private static JSONObject roomData(byte[] bytes, String expected, boolean matchWebRid,
                                       Map<String, JSONObject> texts) {
        JSONObject room = null;
        for (int cursor = 0; cursor < bytes.length;) {
            if (bytes[cursor] == '\n' || bytes[cursor] == '\r') {
                cursor++;
                continue;
            }
            int idStart = cursor;
            while (cursor < bytes.length && Character.digit(bytes[cursor], 16) >= 0) cursor++;
            if (cursor == idStart || cursor + 1 >= bytes.length || bytes[cursor] != ':') break;
            String id = new String(bytes, idStart, cursor - idStart, StandardCharsets.US_ASCII);
            cursor++;
            if (bytes[cursor] == 'T') {
                int length = 0;
                cursor++;
                while (cursor < bytes.length && Character.digit(bytes[cursor], 16) >= 0) {
                    if (length > bytes.length) return room;
                    length = length * 16 + Character.digit(bytes[cursor++], 16);
                }
                if (cursor >= bytes.length || bytes[cursor++] != ',' || length > bytes.length - cursor) break;
                if (length > 0 && bytes[cursor] == '{') {
                    try {
                        JSONObject text = new JSONObject(new String(bytes, cursor, length, StandardCharsets.UTF_8));
                        if (text.has("data")) texts.put("$" + id, text);
                    } catch (JSONException ignored) {
                        // Ignore non-JSON text payloads in Flight stream.
                    }
                }
                cursor += length;
                continue;
            }
            int start = cursor;
            while (cursor < bytes.length && bytes[cursor] != '\n') cursor++;
            if (bytes[start] != '[') continue;
            String value = new String(bytes, start, cursor - start, StandardCharsets.UTF_8);
            if (!value.contains("\"room\"")) continue;
            try {
                JSONObject props = new JSONArray(value).optJSONObject(3);
                JSONObject candidate = extractRoom(props);
                if (candidate != null && matchesRoom(candidate, props, expected, matchWebRid)) {
                    room = candidate;
                }
            } catch (JSONException ignored) {
                // Ignore unrelated arrays containing the literal token "room".
            }
        }
        return room;
    }

    private static JSONObject extractRoom(JSONObject props) {
        if (props == null) return null;
        JSONObject data = props.optJSONObject("data");
        if (data != null) {
            JSONObject room = data.optJSONObject("room");
            if (room != null) return room;
        }
        JSONObject state = props.optJSONObject("state");
        JSONObject store = state == null ? null : obj(state, "roomStore", "room_store");
        JSONObject info = store == null ? null : obj(store, "roomInfo", "room_info");
        return info == null ? null : info.optJSONObject("room");
    }

    private static boolean matchesRoom(JSONObject room, JSONObject props, String expected, boolean matchWebRid) {
        String id = str(room, "idStr", "id_str");
        if (expected.equals(id)) return true;
        if (!matchWebRid) return false;
        if (expected.equals(str(room, "webRid", "web_rid"))) return true;
        JSONObject data = props == null ? null : props.optJSONObject("data");
        if (data != null && expected.equals(str(data, "webRid", "web_rid"))) return true;
        JSONObject state = props == null ? null : props.optJSONObject("state");
        JSONObject store = state == null ? null : obj(state, "roomStore", "room_store");
        JSONObject info = store == null ? null : obj(store, "roomInfo", "room_info");
        return info != null && expected.equals(str(info, "webRid", "web_rid"));
    }

    private static JSONObject obj(JSONObject parent, String camel, String snake) {
        JSONObject first = parent.optJSONObject(camel);
        return first != null ? first : parent.optJSONObject(snake);
    }

    private static Object opt(JSONObject parent, String camel, String snake) {
        return parent.has(camel) ? parent.opt(camel) : parent.opt(snake);
    }

    private static String str(JSONObject parent, String camel, String snake) {
        String first = parent.optString(camel, "");
        return !first.isEmpty() ? first : parent.optString(snake, "");
    }

    private static void map(List<PlatformMedia.Format> formats, JSONObject map, JSONObject names,
                            boolean hls, String title, String page) {
        if (map == null) return;
        for (Iterator<String> keys = map.keys(); keys.hasNext();) {
            String key = keys.next();
            int rank = key.equals("ORIGION") || key.equals("ORIGIN") ? 5
                    : key.equals("FULL_HD1") ? 4
                    : key.equals("HD1") ? 3
                    : key.equals("SD2") ? 2 : 1;
            add(formats, title, names == null ? key : names.optString(key, key), map.optString(key), hls, 0, rank, 0, page);
        }
    }

    private static boolean flagged(JSONObject object, String key) {
        Object flag = object.opt(key);
        if (flag == null || flag == JSONObject.NULL || Boolean.FALSE.equals(flag)) return false;
        if (flag instanceof Number) return ((Number) flag).doubleValue() != 0;
        return !"false".equalsIgnoreCase(String.valueOf(flag)) && !"0".equals(flag);
    }

    static String streamUrl(String raw) {
        if (raw == null || raw.length() > 16384) return null;
        URI uri = MediaLinks.web(raw);
        if (uri == null || uri.getRawFragment() != null) return null;
        if ("http".equalsIgnoreCase(uri.getScheme())) {
            if (uri.getPort() != -1 || !(MediaLinks.domain(uri, "douyinliving.com") || MediaLinks.domain(uri, "douyincdn.com"))) {
                return null;
            }
            return "https" + raw.substring(raw.indexOf(':'));
        }
        if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getPort() != -1 && uri.getPort() != 443) return null;
        for (String root : new String[]{"douyin.com", "iesdouyin.com", "douyinvod.com", "douyincdn.com", "douyinliving.com",
                "douyinpic.com", "byteimg.com", "bytecdn.cn", "amemv.com", "pstatp.com"}) {
            if (MediaLinks.domain(uri, root)) return raw;
        }
        return null;
    }

    private static void add(List<PlatformMedia.Format> formats, String title, String label, String raw,
                            boolean hls, int height, int rank, long rate, String page) {
        String url = streamUrl(raw);
        if (url == null) return;
        for (PlatformMedia.Format f : formats) if (f.url.equals(url)) return;
        formats.add(new PlatformMedia.Format(label + (hls ? " · HLS" : " · FLV"),
                MediaLinks.filename(title, hls ? "ts" : "flv"), url, "", hls ? "hls" : "live-flv", height, rate)
                .asLive().withReferer(MediaLinks.referer(page, url)).withQuality(rank * 2 + (hls ? 0 : 1)));
    }
}
