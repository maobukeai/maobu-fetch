package app.maobu.fetch.media;

import java.net.URI;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** The older linked share authorities are valid only for a specific work and a guest reader. */
final class KuaishouPage {
    private static final Set<String> HOSTS=new HashSet<>(Arrays.asList("www.kuaishou.com","kuaishou.com",
            "m.kuaishou.com","v.kuaishou.com","m.gifshow.com","kwai.com","www.kwai.com","m.kwai.com","s.kwai.com",
            "chenzhongtech.com","v.m.chenzhongtech.com","captcha.zt.kuaishou.com"));
    private static final Pattern SHARE_HOST=Pattern.compile("kph[a-z0-9]{5}\\.m\\.chenzhongtech\\.com");
    private static final Pattern SHARE_WORK=Pattern.compile("/fw/photo/([A-Za-z0-9_-]{5,64})/?");
    private static final Pattern WORK=Pattern.compile("/(?:short-video|fw/photo)/([A-Za-z0-9_-]{5,64})/?");

    private KuaishouPage() {}

    static boolean shareAlias(String host) {
        return host!=null && SHARE_HOST.matcher(host.toLowerCase(Locale.ROOT)).matches();
    }

    static boolean allowed(URI page,boolean guest) {
        if(page==null || !"https".equalsIgnoreCase(page.getScheme()) || page.getRawUserInfo()!=null
                || page.getPort()!=-1 && page.getPort()!=443 || page.getHost()==null)return false;
        String host=page.getHost().toLowerCase(Locale.ROOT);
        return HOSTS.contains(host) || guest && shareAlias(host) && page.getRawFragment()==null
                && SHARE_WORK.matcher(page.getRawPath()).matches();
    }

    static String workId(URI page) {
        Matcher work=(shareAlias(page.getHost())?SHARE_WORK:WORK).matcher(page.getRawPath());
        return work.matches()?work.group(1):"";
    }
}
