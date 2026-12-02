package app.maobu.fetch.media;

import android.app.Activity;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import java.net.URI;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.function.Consumer;
import org.json.JSONObject;

/** Selects the independent public reader for a specific international RedNote post. */
public final class RedNotePage {
    public static final String ORIGIN="https://www.rednote.com/";
    private static final Pattern POST=Pattern.compile("^/(?:[a-z]{2}(?:-[a-zA-Z]{2})?/)?"
            +"(?:explore|discovery/item|user/profile/[^/]+)/([a-zA-Z0-9_-]{1,96})/?$");

    private RedNotePage() {}

    static boolean allowed(URI page) {
        return page!=null && "https".equalsIgnoreCase(page.getScheme()) && page.getUserInfo()==null
                && (page.getPort()==-1 || page.getPort()==443)
                && ("rednote.com".equalsIgnoreCase(page.getHost()) || "www.rednote.com".equalsIgnoreCase(page.getHost()));
    }

    static String postId(URI page) {
        if(!allowed(page)) return "";
        Matcher match=POST.matcher(page.getRawPath());
        return match.matches()?match.group(1):"";
    }

    public static boolean isPost(String value) {return !postId(MediaLinks.web(value)).isEmpty();}

    public static PlatformMedia.Cancel read(Activity activity,String page,Consumer<JSONObject> callback) {
        String id=postId(MediaLinks.web(page));
        if(id.isEmpty() || Build.VERSION.SDK_INT<28) {
            new Handler(Looper.getMainLooper()).post(()->callback.accept(null));
            return ()->{};
        }
        return AnonymousPostReader.start(activity,"rednote",page,id,callback);
    }

    static String mediaReferer(URI media) {
        return isMedia(media) ? ORIGIN : "https://www.xiaohongshu.com/";
    }

    public static boolean isMedia(String address) {return isMedia(MediaLinks.web(address));}

    public static String imageName(String name,String extension) {
        return name.replaceFirst("(?i)\\.(?:jpe?g|png|webp|gif|avif|hei[cf])$", "")+"."+extension;
    }

    private static boolean isMedia(URI media) {
        return media!=null && "https".equalsIgnoreCase(media.getScheme()) && (media.getPort()==-1||media.getPort()==443)
                && MediaLinks.domain(media,"rednotecdn.com");
    }
}
