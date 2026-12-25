package app.maobu.fetch;

import java.util.Calendar;
import org.json.JSONException;
import org.json.JSONObject;

final class NativeEngine {
    static { System.loadLibrary("maobu_mobile"); }

    static native String call(String command, String payloadJson);
    static native void initTrust(android.content.Context applicationContext);

    private static String encryptSecret(String value) throws Exception { return DeviceSecrets.encrypt(value); }
    private static String decryptSecret(String value) throws Exception { return DeviceSecrets.decrypt(value); }
    private static String localMinuteOfDay(String unused) {
        Calendar local = Calendar.getInstance();
        return Integer.toString(local.get(Calendar.HOUR_OF_DAY) * 60 + local.get(Calendar.MINUTE));
    }
    private static String quarkShareCookie(String id) {
        if (!id.matches("[A-Za-z0-9_-]{1,256}")) return "";
        String cookie = DriveCookies.forShare("quark", "https://pan.quark.cn/s/" + id);
        return cookie == null ? "" : cookie;
    }
    private static String muxHlsTracks(String value) { return HlsTrackMuxer.combine(value); }
    static java.net.URI proxyLookupUri(String raw) throws Exception {
        java.net.URL parsed = new java.net.URL(raw);
        String scheme = parsed.getProtocol();
        String host = parsed.getHost();
        if (scheme == null || host == null || host.isEmpty()) {
            throw new java.net.URISyntaxException(raw, "missing host");
        }
        return new java.net.URI(scheme, null, host, parsed.getPort(), "/", null, null);
    }

    private static String proxyFor(String url) throws Exception {
        java.net.ProxySelector selector = java.net.ProxySelector.getDefault();
        if (selector == null) return "";
        for (java.net.Proxy proxy : selector.select(proxyLookupUri(url))) {
            if (proxy.type() == java.net.Proxy.Type.DIRECT) return "";
            if (!(proxy.address() instanceof java.net.InetSocketAddress)) continue;
            java.net.InetSocketAddress host = (java.net.InetSocketAddress)proxy.address();
            if (host.getHostString() == null || host.getHostString().isEmpty() || host.getPort() <= 0) continue;
            String scheme = proxy.type() == java.net.Proxy.Type.SOCKS ? "socks5h" : "http";
            return new java.net.URI(scheme, null, host.getHostString(), host.getPort(), null, null, null).toString();
        }
        return "";
    }

    static Object run(String command, JSONObject payload) throws Exception {
        JSONObject response = new JSONObject(call(command, payload.toString()));
        if (!response.getBoolean("ok")) {
            throw new Exception(response.optString("error", "操作失败，请重试"));
        }
        return response.opt("value");
    }

    static JSONObject args(Object... pairs) throws JSONException {
        JSONObject result = new JSONObject();
        for (int i = 0; i < pairs.length; i += 2) {
            result.put((String) pairs[i], pairs[i + 1]);
        }
        return result;
    }
}
