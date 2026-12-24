package app.maobu.fetch.media;

import org.json.JSONObject;
import java.net.URI;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class FxEmbedLinks {
    private static final Pattern VIDEO=Pattern.compile("^/(?:ext_tw_video|amplify_video)/([0-9]+)/.+");
    private static final Pattern IMAGE_FORMAT=Pattern.compile("(?:^|&)format=(jpg|jpeg|png|webp|gif|avif)(?:&|$)");

    static URI video(JSONObject item,String raw) {
        URI uri=cdn(raw,"video.twimg.com");
        if(uri==null) return null;
        Matcher m=VIDEO.matcher(uri.getRawPath());
        if(m.matches()) {
            String expected=numericId(item);
            return !expected.isEmpty() && m.group(1).equals(expected) ? uri : null;
        }
        if(!uri.getRawPath().startsWith("/tweet_video/")) return null;
        URI primary=cdn(item.optString("url",""),"video.twimg.com");
        return primary!=null && uri.getRawPath().equals(primary.getRawPath()) ? uri : null;
    }

    private static String numericId(JSONObject item) {
        String raw=item.optString("id","");
        if(raw.isEmpty()) raw=item.optString("id_str","");
        raw=raw.trim();
        int sep=raw.lastIndexOf('_');
        String tail=sep>=0?raw.substring(sep+1):raw;
        return tail.matches("[0-9]+")?tail:"";
    }

    static boolean photo(String raw) {
        URI uri=cdn(raw,"pbs.twimg.com");
        if(uri==null || !uri.getRawPath().startsWith("/media/") || uri.getRawPath().endsWith("/")) return false;
        return uri.getRawPath().toLowerCase(Locale.ROOT).matches(".+\\.(?:jpe?g|png|webp|gif|avif)")
                || uri.getRawQuery()!=null && IMAGE_FORMAT.matcher(uri.getRawQuery()).find();
    }

    private static URI cdn(String raw,String host) {
        if(raw.length()>16384) return null;
        URI uri=MediaLinks.web(raw);
        if(uri==null || !"https".equalsIgnoreCase(uri.getScheme()) || !host.equalsIgnoreCase(uri.getHost())
                || uri.getPort()!=-1 && uri.getPort()!=443 || uri.getRawFragment()!=null) return null;
        // Only canonical CDN paths carry a media identity. Queries may contain signed parameters.
        String path=uri.getRawPath();
        return path.indexOf('%')<0 && path.equals(uri.normalize().getRawPath()) ? uri : null;
    }
}
