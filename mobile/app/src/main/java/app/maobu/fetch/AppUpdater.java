package app.maobu.fetch;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.view.DisplayCutout;
import android.view.TextureView;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import app.maobu.fetch.media.OfficialPage;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.time.Instant;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Set;

/** Mobile app info, same-origin APK update handoff, whitelisted links, and site session status. */
final class AppUpdater {
    static final String KEY_AUTO_CHECK_UPDATE = "auto_check_update";
    static final String KEY_LAST_UPDATE_CHECK = "last_update_check_at";
    private static final String REPO_PREFIX = "https://github.com/maobukeai/maobu-fetch";

    private static final class SiteDef {
        final String id;
        final String name;
        final String category;
        final String host;
        final String loginUrl;
        final String[] cookieUrls;

        SiteDef(String id, String name, String category, String host, String loginUrl, String... cookieUrls) {
            this.id = id;
            this.name = name;
            this.category = category;
            this.host = host;
            this.loginUrl = loginUrl;
            this.cookieUrls = cookieUrls;
        }
    }

    private static final SiteDef[] SITES = new SiteDef[]{
            new SiteDef("douyin", "抖音", "media", "douyin.com", "https://www.douyin.com/",
                    "https://www.douyin.com", "https://live.douyin.com"),
            new SiteDef("tiktok", "TikTok", "media", "tiktok.com", "https://www.tiktok.com/login",
                    "https://www.tiktok.com", "https://m.tiktok.com"),
            new SiteDef("x", "X / Twitter", "media", "x.com", "https://x.com/i/flow/login",
                    "https://x.com", "https://twitter.com"),
            new SiteDef("bilibili", "B站", "media", "bilibili.com", "https://m.bilibili.com/",
                    "https://www.bilibili.com", "https://api.bilibili.com", "https://live.bilibili.com"),
            new SiteDef("youtube", "YouTube", "media", "youtube.com", "https://m.youtube.com/",
                    "https://www.youtube.com", "https://m.youtube.com"),
            new SiteDef("weibo", "微博", "media", "weibo.com", "https://m.weibo.cn/",
                    "https://weibo.com", "https://m.weibo.cn"),
            new SiteDef("xiaohongshu", "小红书", "media", "xiaohongshu.com", "https://www.xiaohongshu.com/",
                    "https://www.xiaohongshu.com", "https://www.rednote.com"),
            new SiteDef("kuaishou", "快手", "media", "kuaishou.com", "https://www.kuaishou.com/",
                    "https://www.kuaishou.com"),
            new SiteDef("xigua", "西瓜视频", "media", "ixigua.com", "https://www.ixigua.com/",
                    "https://www.ixigua.com"),
            new SiteDef("baidupan", "百度网盘", "drive", "pan.baidu.com", "https://pan.baidu.com/",
                    "https://pan.baidu.com", "https://passport.baidu.com"),
            new SiteDef("quark", "夸克网盘", "drive", "pan.quark.cn", "https://pan.quark.cn/",
                    "https://pan.quark.cn", "https://drive.quark.cn", "https://drive-pc.quark.cn"),
            new SiteDef("pan123", "123云盘", "drive", "123pan.com", "https://www.123684.com/",
                    "https://www.123684.com", "https://www.123pan.com", "https://www.123pan.cn"),
            new SiteDef("pikpak", "PikPak", "drive", "mypikpak.com", "https://mypikpak.com/",
                    "https://mypikpak.com", "https://api-drive.mypikpak.com"),
            new SiteDef("lanzou", "蓝奏云", "drive", "lanzoux.com", "https://up.woozooo.com/",
                    "https://up.woozooo.com", "https://www.lanzoux.com", "https://www.lanzoui.com"),
    };

    private AppUpdater() {}

    static String primaryAbi() {
        String[] abis = Build.SUPPORTED_ABIS;
        return (abis != null && abis.length > 0 && abis[0] != null && !abis[0].isEmpty()) ? abis[0] : "arm64-v8a";
    }

    static JSONObject updatePrefsGet(Context context) throws Exception {
        SharedPreferences prefs = context.getSharedPreferences(MobileCommands.PREFS, Context.MODE_PRIVATE);
        boolean auto = prefs.getBoolean(KEY_AUTO_CHECK_UPDATE, true);
        long lastMs = prefs.getLong(KEY_LAST_UPDATE_CHECK, 0L);
        String iso = lastMs > 0 ? Instant.ofEpochMilli(lastMs).toString() : "";
        return NativeEngine.args("auto_check_update", auto, "last_check_at", lastMs, "last_checked_at", iso);
    }

    static JSONObject updatePrefsSet(Context context, JSONObject args) throws Exception {
        SharedPreferences prefs = context.getSharedPreferences(MobileCommands.PREFS, Context.MODE_PRIVATE);
        if (args.has("auto_check_update")) {
            prefs.edit().putBoolean(KEY_AUTO_CHECK_UPDATE, args.optBoolean("auto_check_update", true)).apply();
        }
        return updatePrefsGet(context);
    }

    static JSONObject checkUpdate(MainActivity activity, JSONObject args) throws Exception {
        PackageInfo pkg = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0);
        String current = args.optString("current_version");
        if (current.isEmpty()) current = pkg.versionName == null ? "" : pkg.versionName;
        String abi = args.optString("abi");
        if (abi.isEmpty()) abi = primaryAbi();
        JSONObject req = NativeEngine.args("current_version", current, "abi", abi);
        JSONObject result = (JSONObject) NativeEngine.run("app_check_update", req);
        if (result != null && result.isNull("error")) {
            activity.getSharedPreferences(MobileCommands.PREFS, Context.MODE_PRIVATE)
                    .edit().putLong(KEY_LAST_UPDATE_CHECK, System.currentTimeMillis()).apply();
        }
        return result;
    }

    static JSONObject appInfo(MainActivity activity, JSONObject storage) throws Exception {
        PackageInfo pkg = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0);
        long code = Build.VERSION.SDK_INT >= 28 ? pkg.getLongVersionCode() : pkg.versionCode;
        JSONObject stats = (JSONObject) NativeEngine.run("app_stats", new JSONObject());
        JSONArray abis = new JSONArray();
        if (Build.SUPPORTED_ABIS != null) {
            for (String item : Build.SUPPORTED_ABIS) abis.put(item);
        }
        JSONArray engines = new JSONArray()
                .put("Rust HTTP Range")
                .put("librqbit BT")
                .put("原生 HLS/DASH/FLV 混流");
        long used = storage.optLong("used_bytes", 0L);
        long avail = storage.optLong("available_bytes", 0L);
        long completed = stats.optLong("completed_tasks", 0L);
        long downloaded = stats.optLong("total_downloaded_bytes", 0L);
        return NativeEngine.args(
                "version", pkg.versionName == null ? "" : pkg.versionName,
                "core_version", stats.optString("core_version", ""),
                "version_code", code,
                "abi", primaryAbi(),
                "supported_abis", abis,
                "android_sdk", Build.VERSION.SDK_INT,
                "engine", "Rust HTTP Range / librqbit BT / 原生混流",
                "engines", engines,
                "used_bytes", used,
                "available_bytes", avail,
                "storage_used_bytes", used,
                "storage_available_bytes", avail,
                "file_count", storage.optLong("file_count", 0L),
                "total_tasks", stats.optLong("total_tasks", 0L),
                "completed_tasks", completed,
                "total_completed_count", completed,
                "total_downloaded_bytes", downloaded);
    }

    private static volatile String verifiedApkCanonicalPath;

    static void rememberVerifiedApk(String rawPath) {
        if (rawPath == null || rawPath.trim().isEmpty()) return;
        try {
            verifiedApkCanonicalPath = new File(rawPath.trim()).getCanonicalPath();
        } catch (IOException ignored) {}
    }

    static JSONObject installApk(MainActivity activity, String rawPath) throws Exception {
        if (rawPath == null || rawPath.trim().isEmpty()) throw new IOException("缺少安装包路径");
        File updatesRoot = new File(DownloadProvider.directory(activity), "updates").getCanonicalFile();
        File rawFile = new File(rawPath.trim());
        if (!Files.isRegularFile(rawFile.toPath(), LinkOption.NOFOLLOW_LINKS)) {
            throw new IOException("更新包不存在或不是常规文件，请重新下载");
        }
        File canonical = rawFile.getCanonicalFile();
        String prefix = updatesRoot.getPath() + File.separator;
        String lowerName = canonical.getName().toLowerCase(Locale.ROOT);
        boolean matchesVerified = verifiedApkCanonicalPath != null
                && verifiedApkCanonicalPath.equals(canonical.getPath());
        if (!canonical.getPath().startsWith(prefix)
                || !lowerName.endsWith(".apk")
                || (!matchesVerified && !lowerName.startsWith("maobu-fetch-"))
                || canonical.length() <= 0) {
            throw new IOException("仅允许安装经校验的猫步下载器更新 APK");
        }
        if (!activity.getPackageManager().canRequestPackageInstalls()) {
            Intent perm = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + activity.getPackageName()))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            if (perm.resolveActivity(activity.getPackageManager()) == null) {
                throw new IOException("无法打开系统安装未知应用设置，请手动前往系统设置开启");
            }
            activity.runOnUiThread(() -> {
                try { activity.startActivity(perm); }
                catch (RuntimeException e) { activity.documentNotice("无法打开系统安装权限设置页面"); }
            });
            return NativeEngine.args("started", false, "launched", false, "needs_permission", true,
                    "message", "请先在系统设置中允许猫步下载器安装未知应用，返回后再次点击安装");
        }
        Uri contentUri = DownloadProvider.uriFor(activity, canonical);
        Intent install = new Intent(Intent.ACTION_VIEW)
                .setDataAndType(contentUri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        if (install.resolveActivity(activity.getPackageManager()) == null) {
            throw new IOException("未检测到系统应用安装器，请前往下载目录手动安装 APK");
        }
        activity.runOnUiThread(() -> {
            try { activity.startActivity(install); }
            catch (RuntimeException e) { activity.documentNotice("无法调起系统安装器，请稍后重试"); }
        });
        return NativeEngine.args("started", true, "launched", true, "needs_permission", false);
    }

    static boolean openExternalUrl(MainActivity activity, String rawUrl) throws Exception {
        String trimmed = rawUrl == null ? "" : rawUrl.trim();
        if (!(trimmed.equals(REPO_PREFIX) || trimmed.startsWith(REPO_PREFIX + "/"))
                || trimmed.contains("@") || trimmed.contains("\n") || trimmed.contains("\r")) {
            throw new IOException("仅允许打开猫步下载器官方 GitHub 仓库页面");
        }
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(trimmed))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (intent.resolveActivity(activity.getPackageManager()) == null) {
            throw new IOException("未找到可用的系统浏览器打开该链接");
        }
        activity.runOnUiThread(() -> {
            try { activity.startActivity(intent); }
            catch (RuntimeException e) { activity.documentNotice("无法打开系统浏览器"); }
        });
        return true;
    }

    /** Returns login status booleans ONLY — never exposes raw cookie names or values. */
    static JSONArray siteSessionsList() throws Exception {
        CookieManager cookies = CookieManager.getInstance();
        JSONArray list = new JSONArray();
        for (SiteDef site : SITES) {
            boolean loggedIn = false;
            for (String url : site.cookieUrls) {
                String raw = cookies.getCookie(url);
                if (raw != null && !raw.trim().isEmpty()) {
                    loggedIn = true;
                    break;
                }
            }
            list.put(NativeEngine.args(
                    "id", site.id,
                    "key", site.id,
                    "name", site.name,
                    "category", site.category,
                    "domain", site.host,
                    "host", site.host,
                    "login_url", site.loginUrl,
                    "logged_in", loggedIn));
        }
        return list;
    }

    static JSONObject siteSessionClear(JSONObject args) throws Exception {
        CookieManager cookies = CookieManager.getInstance();
        boolean all = args.optBoolean("all", false);
        String key = args.optString("key");
        if (key.isEmpty()) key = args.optString("site");
        if (key.isEmpty()) key = args.optString("id");
        if (all || "all".equalsIgnoreCase(key)) {
            cookies.removeAllCookies(null);
            cookies.flush();
            return NativeEngine.args("cleared", true, "sites", siteSessionsList());
        }
        SiteDef site = findSite(key);
        if (site == null) throw new IOException("未找到对应的站点会话配置");
        for (String url : site.cookieUrls) {
            expireCookiesForUrl(cookies, url, site.host);
        }
        cookies.flush();
        return NativeEngine.args("cleared", true, "sites", siteSessionsList());
    }

    static void siteSessionOpen(MainActivity activity, JSONObject args, int replyId) {
        String key = args.optString("key");
        if (key.isEmpty()) key = args.optString("site");
        if (key.isEmpty()) key = args.optString("id");
        SiteDef site = findSite(key);
        if (site == null) {
            activity.fail(replyId, "未找到对应的站点官方登录入口");
            return;
        }
        OfficialPage.open(activity, site.loginUrl, ignored -> {
            try { activity.done(replyId, siteSessionsList()); }
            catch (Exception e) { activity.fail(replyId, "刷新站点登录态失败"); }
        });
    }

    private static final String[][] DOMAIN_ALIASES = new String[][]{
            {"twitter.com", "x"},
            {"tiktok.com", "tiktok"},
            {"vm.tiktok.com", "tiktok"},
            {"vt.tiktok.com", "tiktok"},
            {"rednote.com", "xiaohongshu"},
            {"redbook.com", "xiaohongshu"},
            {"xhslink.com", "xiaohongshu"},
            {"xhslink.cn", "xiaohongshu"},
            {"123684.com", "pan123"},
            {"123685.com", "pan123"},
            {"123865.com", "pan123"},
            {"123912.com", "pan123"},
            {"123952.com", "pan123"},
            {"123592.com", "pan123"},
            {"123pan.cn", "pan123"},
            {"iesdouyin.com", "douyin"},
            {"douyinliving.com", "douyin"},
            {"amemv.com", "douyin"},
            {"weibo.cn", "weibo"},
            {"baidu.com", "baidupan"},
            {"quark.cn", "quark"},
            {"bilibili.com", "bilibili"},
            {"b23.tv", "bilibili"},
            {"bili2233.cn", "bilibili"},
            {"youtube.com", "youtube"},
            {"youtu.be", "youtube"},
            {"kuaishou.com", "kuaishou"},
            {"gifshow.com", "kuaishou"},
            {"kwai.com", "kuaishou"},
            {"chenzhongtech.com", "kuaishou"},
            {"ixigua.com", "xigua"},
            {"mypikpak.com", "pikpak"},
            {"mypikpak.net", "pikpak"},
            {"pikpak.me", "pikpak"},
            {"pikpakdrive.com", "pikpak"},
            {"lanzou.com", "lanzou"},
            {"lanzoux.com", "lanzou"},
            {"lanzoui.com", "lanzou"},
            {"lanzouy.com", "lanzou"},
            {"lanzouv.com", "lanzou"},
            {"lanzoup.com", "lanzou"},
            {"lanzouq.com", "lanzou"},
            {"lanzouw.com", "lanzou"},
            {"lanzoul.com", "lanzou"},
            {"lanzouo.com", "lanzou"},
            {"lanzoum.com", "lanzou"},
            {"lanzoun.com", "lanzou"},
            {"ilanzou.com", "lanzou"},
            {"ilanzou.cn", "lanzou"},
            {"woozooo.com", "lanzou"},
    };

    /**
     * Imports decrypted site login cookies synced from PC LAN Drop into Android CookieManager.
     * Returns only sanitized site metadata (count, site_ids, site_names) — NEVER raw cookie values.
     */
    static JSONObject importSyncedSiteCredentials(JSONArray rawCreds) throws Exception {
        JSONArray siteIds = new JSONArray();
        JSONArray siteNames = new JSONArray();
        if (rawCreds == null || rawCreds.length() == 0) {
            return NativeEngine.args("count", 0, "site_ids", siteIds, "site_names", siteNames);
        }
        CookieManager cookies = CookieManager.getInstance();
        Set<String> syncedIds = new LinkedHashSet<>();
        boolean wroteAny = false;
        int limit = Math.min(rawCreds.length(), 64);
        for (int i = 0; i < limit; i++) {
            JSONObject item = rawCreds.optJSONObject(i);
            if (item == null) continue;
            String domain = normalizeCredentialDomain(item.optString("domain", ""));
            String rawCookie = item.optString("cookie", "");
            if (domain == null || rawCookie.isEmpty() || hasControlChars(rawCookie)) continue;
            SiteDef site = matchSiteForDomain(domain);
            if (site == null) continue;
            if (applySiteCookies(cookies, site, rawCookie)) {
                wroteAny = true;
                if (syncedIds.add(site.id)) {
                    siteIds.put(site.id);
                    siteNames.put(site.name);
                }
            }
        }
        if (wroteAny) {
            cookies.flush();
        }
        return NativeEngine.args("count", siteIds.length(), "site_ids", siteIds, "site_names", siteNames);
    }

    private static boolean hasControlChars(String value) {
        return value.indexOf('\r') >= 0 || value.indexOf('\n') >= 0 || value.indexOf('\0') >= 0;
    }

    private static String normalizeCredentialDomain(String raw) {
        if (raw == null || hasControlChars(raw)) return null;
        String d = raw.trim().toLowerCase(Locale.ROOT);
        while (d.startsWith(".")) d = d.substring(1);
        if (d.startsWith("www.")) d = d.substring(4);
        while (d.endsWith(".")) d = d.substring(0, d.length() - 1);
        return d.isEmpty() ? null : d;
    }

    private static boolean matchesDomain(String domain, String suffix) {
        return domain.equals(suffix) || domain.endsWith("." + suffix);
    }

    private static SiteDef matchSiteForDomain(String domain) {
        for (SiteDef site : SITES) {
            if (matchesDomain(domain, site.host)) return site;
        }
        for (String[] alias : DOMAIN_ALIASES) {
            if (matchesDomain(domain, alias[0])) return findSite(alias[1]);
        }
        return null;
    }

    private static String cookieDomainForHost(String host) {
        if (host == null) return "";
        String d = host.trim().toLowerCase(Locale.ROOT);
        if (d.startsWith("www.")) d = d.substring(4);
        else if (d.startsWith("m.")) d = d.substring(2);
        return d;
    }

    private static boolean applySiteCookies(CookieManager cookies, SiteDef site, String rawCookie) {
        String baseDomain = cookieDomainForHost(site.host);
        String trimmed = rawCookie.trim();
        if ("pan123".equals(site.id) && !trimmed.isEmpty()
                && (!trimmed.contains("=") || trimmed.startsWith("Bearer ") || trimmed.startsWith("bearer "))) {
            String tok = trimmed.replaceFirst("(?i)^Bearer\\s+", "").trim();
            if (!tok.isEmpty() && !hasControlChars(tok) && tok.indexOf(';') < 0) {
                for (String cookieUrl : site.cookieUrls) {
                    cookies.setCookie(cookieUrl, "token=" + tok + "; Path=/; Secure");
                }
                return true;
            }
            return false;
        }
        boolean wrote = false;
        for (String part : rawCookie.split(";")) {
            if (hasControlChars(part)) continue;
            String pair = part.trim();
            int eq = pair.indexOf('=');
            if (eq <= 0) continue;
            String name = pair.substring(0, eq).trim();
            if (name.isEmpty()) continue;
            boolean hostOnlyPrefixed = name.startsWith("__Host-");
            if (!hostOnlyPrefixed && !baseDomain.isEmpty()) {
                cookies.setCookie("https://" + baseDomain, pair + "; Domain=." + baseDomain + "; Path=/; Secure");
                for (String cookieUrl : site.cookieUrls) {
                    String urlHost = Uri.parse(cookieUrl).getHost();
                    if (urlHost == null || !matchesDomain(urlHost.toLowerCase(Locale.ROOT), baseDomain)) {
                        cookies.setCookie(cookieUrl, pair + "; Path=/; Secure");
                    }
                }
            } else {
                for (String cookieUrl : site.cookieUrls) {
                    cookies.setCookie(cookieUrl, pair + "; Path=/; Secure");
                }
            }
            wrote = true;
        }
        return wrote;
    }

    private static SiteDef findSite(String key) {
        if (key == null || key.trim().isEmpty()) return null;
        String normalized = "twitter".equalsIgnoreCase(key.trim()) ? "x" : key.trim();
        for (SiteDef site : SITES) {
            if (site.id.equalsIgnoreCase(normalized)) return site;
        }
        return null;
    }

    private static void expireCookiesForUrl(CookieManager cookies, String url, String baseHost) {
        String raw = cookies.getCookie(url);
        if (raw == null || raw.trim().isEmpty()) return;
        String host = Uri.parse(url).getHost();
        for (String part : raw.split(";")) {
            int eq = part.indexOf('=');
            String name = (eq > 0 ? part.substring(0, eq) : part).trim();
            if (name.isEmpty()) continue;
            String expired = name + "=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/";
            cookies.setCookie(url, expired);
            if (host != null && !host.isEmpty()) {
                cookies.setCookie(url, expired + "; Domain=" + host);
                cookies.setCookie(url, expired + "; Domain=." + host);
            }
            if (baseHost != null && !baseHost.isEmpty()) {
                cookies.setCookie(url, expired + "; Domain=" + baseHost);
                cookies.setCookie(url, expired + "; Domain=." + baseHost);
                int firstDot = baseHost.indexOf('.');
                if (firstDot > 0) {
                    String parent = baseHost.substring(firstDot + 1);
                    if (parent.indexOf('.') > 0) {
                        cookies.setCookie(url, expired + "; Domain=" + parent);
                        cookies.setCookie(url, expired + "; Domain=." + parent);
                    }
                }
            }
        }
    }

    static int statusBarFloorPx(Activity activity) {
        if (activity == null || activity.isInMultiWindowMode()) return 0;
        int id = activity.getResources().getIdentifier("status_bar_height", "dimen", "android");
        return id > 0 ? Math.max(0, activity.getResources().getDimensionPixelSize(id))
                : Math.round(24f * activity.getResources().getDisplayMetrics().density);
    }

    static LocalPage.SafeShell mountSafeRoot(Activity activity, WebView web, java.util.function.BooleanSupplier isImmersive) {
        Window window = activity.getWindow();
        if (window != null) {
            if (Build.VERSION.SDK_INT >= 28) {
                WindowManager.LayoutParams lp = window.getAttributes();
                lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                window.setAttributes(lp);
            }
            if (Build.VERSION.SDK_INT >= 30) window.setDecorFitsSystemWindows(false);
            if (Build.VERSION.SDK_INT >= 29) {
                window.setStatusBarContrastEnforced(false);
                window.setNavigationBarContrastEnforced(false);
            }
        }
        int match = LinearLayout.LayoutParams.MATCH_PARENT, floorTop = statusBarFloorPx(activity);
        LinearLayout root = new LinearLayout(activity);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setLayoutParams(new LinearLayout.LayoutParams(match, match));
        View statusSpacer = new View(activity), leftSpacer = new View(activity),
                rightSpacer = new View(activity), bottomSpacer = new View(activity);
        TextureView videoSurface = new TextureView(activity);
        videoSurface.setVisibility(View.GONE);
        FrameLayout contentStage = new FrameLayout(activity);
        contentStage.addView(videoSurface, new FrameLayout.LayoutParams(match, match));
        contentStage.addView(web, new FrameLayout.LayoutParams(match, match));
        LinearLayout middleRow = new LinearLayout(activity);
        middleRow.setOrientation(LinearLayout.HORIZONTAL);
        middleRow.addView(leftSpacer, new LinearLayout.LayoutParams(0, match));
        middleRow.addView(contentStage, new LinearLayout.LayoutParams(0, match, 1f));
        middleRow.addView(rightSpacer, new LinearLayout.LayoutParams(0, match));
        root.addView(statusSpacer, new LinearLayout.LayoutParams(match, floorTop));
        root.addView(middleRow, new LinearLayout.LayoutParams(match, 0, 1f));
        root.addView(bottomSpacer, new LinearLayout.LayoutParams(match, 0));
        activity.setContentView(root);
        LocalPage.SafeShell shell = new LocalPage.SafeShell(
                root, contentStage, videoSurface, statusSpacer, leftSpacer, rightSpacer, bottomSpacer, floorTop);
        attachRequestInsets(root);
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (isImmersive.getAsBoolean()) setSpacers(shell, 0, 0, 0, 0);
            else { int[] s = computeSafeInsets(activity, insets); setSpacers(shell, s[0], s[1], s[2], s[3]); }
            return consumeInsets(insets);
        });
        return shell;
    }

    static void applyDialogSafeInsets(Activity activity, View dialogRoot) {
        if (activity == null || dialogRoot == null) return;
        dialogRoot.setPadding(0, statusBarFloorPx(activity), 0, 0);
        attachRequestInsets(dialogRoot);
        dialogRoot.setOnApplyWindowInsetsListener((v, insets) -> {
            int[] s = computeSafeInsets(activity, insets);
            v.setPadding(s[0], s[1], s[2], s[3]);
            return consumeInsets(insets);
        });
    }

    private static void attachRequestInsets(View view) {
        view.addOnAttachStateChangeListener(new View.OnAttachStateChangeListener() {
            @Override public void onViewAttachedToWindow(View v) { v.requestApplyInsets(); }
            @Override public void onViewDetachedFromWindow(View v) {}
        });
    }

    static void setSpacers(LocalPage.SafeShell shell, int left, int top, int right, int bottom) {
        shell.topPx = top; shell.bottomPx = bottom;
        updateSize(shell.statusSpacer, -1, top); updateSize(shell.bottomSpacer, -1, bottom);
        updateSize(shell.leftSpacer, left, -1); updateSize(shell.rightSpacer, right, -1);
    }

    static void updateSize(View spacer, int width, int height) {
        LinearLayout.LayoutParams lp = (LinearLayout.LayoutParams) spacer.getLayoutParams();
        boolean changed = false;
        if (width >= 0 && lp.width != width) { lp.width = width; changed = true; }
        if (height >= 0 && lp.height != height) { lp.height = height; changed = true; }
        if (changed) spacer.setLayoutParams(lp);
    }

    @SuppressWarnings("deprecation")
    private static int[] computeSafeInsets(Activity activity, WindowInsets insets) {
        int floorTop = statusBarFloorPx(activity);
        if (Build.VERSION.SDK_INT >= 30) {
            int topMask = WindowInsets.Type.statusBars() | WindowInsets.Type.displayCutout();
            int botMask = WindowInsets.Type.navigationBars() | WindowInsets.Type.displayCutout();
            int sideMask = WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout();
            android.graphics.Insets vTop = insets.getInsets(topMask), iTop = insets.getInsetsIgnoringVisibility(topMask);
            android.graphics.Insets vBot = insets.getInsets(botMask | WindowInsets.Type.ime()), iBot = insets.getInsetsIgnoringVisibility(botMask);
            android.graphics.Insets vSide = insets.getInsets(sideMask), iSide = insets.getInsetsIgnoringVisibility(sideMask);
            return new int[]{ Math.max(vSide.left, iSide.left), Math.max(Math.max(vTop.top, iTop.top), floorTop),
                    Math.max(vSide.right, iSide.right), Math.max(vBot.bottom, iBot.bottom) };
        }
        int l = insets.getSystemWindowInsetLeft(), t = insets.getSystemWindowInsetTop(),
                r = insets.getSystemWindowInsetRight(), b = insets.getSystemWindowInsetBottom();
        if (Build.VERSION.SDK_INT >= 28 && insets.getDisplayCutout() != null) {
            DisplayCutout c = insets.getDisplayCutout();
            l = Math.max(l, c.getSafeInsetLeft()); t = Math.max(t, c.getSafeInsetTop());
            r = Math.max(r, c.getSafeInsetRight()); b = Math.max(b, c.getSafeInsetBottom());
        }
        return new int[]{ l, Math.max(t, floorTop), r, b };
    }

    @SuppressWarnings("deprecation")
    private static WindowInsets consumeInsets(WindowInsets insets) {
        if (Build.VERSION.SDK_INT >= 30) return WindowInsets.CONSUMED;
        WindowInsets consumed = insets.consumeSystemWindowInsets();
        return Build.VERSION.SDK_INT >= 28 ? consumed.consumeDisplayCutout() : consumed;
    }
}
