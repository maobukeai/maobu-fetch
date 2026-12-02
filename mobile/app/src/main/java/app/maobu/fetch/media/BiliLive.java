package app.maobu.fetch.media;

import org.json.JSONException;
import org.json.JSONObject;
import java.io.IOException;
import java.net.URI;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class BiliLive {
    private static final Pattern ROOM = Pattern.compile("^/(?:blanc/|h5/|mobile/)?([0-9]+)(?:/|$)");

    private static final class Source {
        final PlatformMedia.Format format;
        final int quality;
        final boolean flv;
        final int preference;

        Source(PlatformMedia.Format format, int quality, boolean flv, int preference) {
            this.format = format;
            this.quality = quality;
            this.flv = flv;
            this.preference = preference;
        }
    }

    static PlatformMedia.Result resolve(BiliHttp http, URI uri) throws IOException, JSONException {
        Matcher m = ROOM.matcher(uri.getPath());
        if (!m.find()) throw new IOException("请复制 B 站直播间的房间链接");
        String room = m.group(1);
        String page = "https://live.bilibili.com/" + room;
        String base = BiliHttp.LIVE + "/xlive/web-room/v2/index/getRoomPlayInfo?room_id=" + room
                + "&protocol=0,1&format=0,1,2&codec=0,1&platform=web&qn=";
        JSONObject first = http.data(base + 30000, page);
        int status = first.optInt("live_status");
        if (status != 1 && status != 2) throw new IOException("该 B 站直播间尚未开播");
        if (first.optBoolean("is_locked") || first.optBoolean("encrypted") && !first.optBoolean("pwd_verified")) {
            throw new BiliHttp.Access("此直播间需要权限，可在 B 站官方页面确认后重试");
        }
        String realRoom = first.optString("room_id", room);
        if (realRoom.isEmpty() || "0".equals(realRoom)) realRoom = room;
        String title = "B站直播 " + realRoom;
        try {
            String name = http.data(BiliHttp.LIVE + "/room/v1/Room/get_info?id=" + realRoom, page).optString("title");
            if (!name.isEmpty()) title = name;
        } catch (IOException | JSONException unavailableTitle) {
            if (http.cancelled()) throw new IOException("解析已取消");
        }
        Map<String, Source> selected = new LinkedHashMap<>();
        LinkedHashSet<Integer> requested = new LinkedHashSet<>();
        LinkedHashSet<Integer> fetchedQualities = new LinkedHashSet<>();
        read(first, selected, requested, fetchedQualities, title, page);
        // Some accounts are offered high quality names but the official endpoint returns a lower current_qn.
        for (int q : new ArrayList<>(requested)) {
            if (q == 30000 || fetchedQualities.contains(q)) continue;
            try {
                read(http.data(base + q, page), selected, new LinkedHashSet<>(), fetchedQualities, title, page);
            } catch (IOException | JSONException unavailable) {
                if (selected.isEmpty() || http.cancelled()) throw unavailable;
            }
        }
        if (selected.isEmpty()) {
            if (status == 2) throw new IOException("该 B 站直播间正在轮播，尚未开播");
            throw new BiliHttp.Access("当前账号没有取得此直播的可录制地址，请检查房间权限");
        }
        List<Source> ordered = new ArrayList<>(selected.values());
        ordered.sort(Comparator.comparingInt((Source s) -> s.quality)
                .thenComparingInt(s -> s.flv ? 1 : 0)
                .thenComparingInt(s -> s.preference)
                .reversed());
        ArrayList<PlatformMedia.Format> formats = new ArrayList<>(ordered.size());
        for (Source source : ordered) formats.add(source.format);
        return BiliFormats.withQualityNotice(
                new PlatformMedia.Result(page, title, formats, Collections.emptyList(), false),
                requested);
    }

    private static void read(JSONObject data, Map<String, Source> choices, LinkedHashSet<Integer> requested,
                             LinkedHashSet<Integer> fetchedQualities, String title, String page) {
        JSONObject info = data.optJSONObject("playurl_info");
        JSONObject play = info == null ? null : info.optJSONObject("playurl");
        for (JSONObject stream : BiliCatalog.objects(play, "stream")) {
            for (JSONObject fmt : BiliCatalog.objects(stream, "format")) {
                String container = fmt.optString("format_name");
                boolean hls = "http_hls".equals(stream.optString("protocol_name"))
                        && ("ts".equals(container) || "fmp4".equals(container));
                boolean flv = "http_stream".equals(stream.optString("protocol_name")) && "flv".equals(container);
                if (!hls && !flv) continue;
                for (JSONObject codec : BiliCatalog.objects(fmt, "codec")) {
                    int q = codec.optInt("current_qn");
                    if (q <= 0 || codec.optInt("drm_tech_type") > 0 || codec.optBoolean("is_drm")) continue;
                    requested.addAll(BiliFormats.qualityIds(codec.optJSONArray("accept_qn")));
                    String source = source(codec);
                    if (source == null) continue;
                    fetchedQualities.add(q);
                    boolean avc = "avc".equals(codec.optString("codec_name"));
                    int score = (avc ? 8 : 0) + ("ts".equals(container) ? 2 : 0);
                    String key = q + ":" + (flv ? "flv" : "hls");
                    Source prior = choices.get(key);
                    if (prior != null && prior.preference >= score) continue;
                    String codecLabel = avc ? "H.264" : codec.optString("codec_name");
                    String protoLabel = flv ? "FLV" : ("ts".equals(container) ? "HLS" : "HLS-fMP4");
                    String label = label(play, q) + " · " + codecLabel + " · " + protoLabel;
                    String ext = flv ? "flv" : "fmp4".equals(container) ? "mp4" : "ts";
                    PlatformMedia.Format choice = new PlatformMedia.Format(
                            label, MediaLinks.filename(title, ext), source, "",
                            hls ? "hls" : "live-flv", 0, 0)
                            .asLive().withQuality(q).withReferer(page);
                    choices.put(key, new Source(choice, q, flv, score));
                }
            }
        }
    }

    private static String label(JSONObject play, int q) {
        for (JSONObject d : BiliCatalog.objects(play, "g_qn_desc")) {
            if (d.optInt("qn") == q) {
                JSONObject detail = d.optJSONObject("media_base_desc");
                if (detail != null) detail = detail.optJSONObject("detail_desc");
                String desc = detail == null ? "" : detail.optString("desc");
                if (!desc.isEmpty()) return desc;
                if (!d.optString("desc").isEmpty()) return d.optString("desc");
            }
        }
        return "画质 " + q;
    }

    private static String source(JSONObject codec) {
        String path = codec.optString("base_url");
        if (path.isEmpty() || !path.startsWith("/")) return null;
        String fallback = null;
        for (JSONObject cdn : BiliCatalog.objects(codec, "url_info")) {
            String host = cdn.optString("host");
            String extra = cdn.optString("extra");
            if (host.startsWith("https://")) {
                String address = host + path + extra;
                if (MediaLinks.web(address) != null) return address;
            } else if (fallback == null && host.startsWith("http://")) {
                String upgraded = "https://" + host.substring("http://".length()) + path + extra;
                URI uri = MediaLinks.web(upgraded);
                if (uri != null && (uri.getPort() == -1 || uri.getPort() == 443)
                        && (MediaLinks.domain(uri, "bilivideo.com")
                        || MediaLinks.domain(uri, "bilivideo.cn")
                        || MediaLinks.domain(uri, "hdslb.com"))) {
                    fallback = upgraded;
                }
            }
        }
        return fallback;
    }
}
