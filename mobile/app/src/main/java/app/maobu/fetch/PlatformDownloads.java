package app.maobu.fetch;

import android.webkit.WebSettings;
import app.maobu.fetch.media.*;
import org.json.JSONArray;
import org.json.JSONObject;
import java.net.URI;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/** Owns cancellable probes and the native, scoped media addresses offered by each probe. */
final class PlatformDownloads {
    private final MainActivity activity;
    private final LinkedHashMap<String,Session> sessions = new LinkedHashMap<>();
    private final LinkedHashMap<String,Operation> operations = new LinkedHashMap<>();
    private static final class Session {
        final String source;
        PlatformMedia.Result result;
        String official;
        boolean accountConfirmed;
        final Set<Integer> added = new HashSet<>();
        Session(String source) { this.source=source; }
    }
    private static final class Operation {
        PlatformMedia.Cancel cancel;
        final int reply;
        Operation(int reply) { this.reply=reply; }
    }

    PlatformDownloads(MainActivity activity) { this.activity=activity; }

    private static boolean domain(String url, String suffix) {
        try {
            String host = URI.create(url).getHost();
            return host!=null && (host.equalsIgnoreCase(suffix) || host.toLowerCase(java.util.Locale.ROOT).endsWith("." + suffix));
        } catch (IllegalArgumentException ignored) { return false; }
    }
    private static boolean x(String url) {
        return domain(url,"twitter.com") || domain(url,"x.com") || domain(url,"t.co") || XDirect.isMirrorHost(url);
    }
    private static boolean xSpace(String url) {
        try {
            if (domain(url,"t.co") || XDirect.isMirrorHost(url)) return false;
            String path = URI.create(url).getPath();
            return path != null && path.startsWith("/i/spaces/");
        } catch (IllegalArgumentException ignored) { return false; }
    }
    static boolean weiboPublicPost(String page) {
        try {
            URI url=URI.create(page);
            if (!"https".equalsIgnoreCase(url.getScheme()) || url.getRawUserInfo()!=null || url.getRawFragment()!=null
                    || url.getPort()!=-1 && url.getPort()!=443 || url.getHost()==null) return false;
            String host=url.getHost().toLowerCase(java.util.Locale.ROOT);
            String path=url.getRawPath();
            if (path==null) return false;
            if ("m.weibo.cn".equals(host) || "weibo.cn".equals(host) || "www.weibo.cn".equals(host)) {
                return path.matches("/(?:status|detail)/[0-9A-Za-z]{1,20}/?")
                        || path.matches("/[0-9]{1,20}/[0-9A-Za-z]{1,20}/?");
            }
            if ("weibo.com".equals(host) || "www.weibo.com".equals(host)) {
                return path.matches("/[0-9]{1,20}/[0-9A-Za-z]{1,20}/?")
                        || path.matches("/(?:status|detail)/[0-9A-Za-z]{1,20}/?")
                        || path.matches("/tv/show/[0-9]{1,10}:[0-9A-Za-z]{1,32}/?");
            }
            if ("video.weibo.com".equals(host)) {
                String query=url.getRawQuery();
                return (path.matches("/show/?") && query!=null && query.matches("(?:.*&)?fid=[0-9]{1,10}(?::|%3[Aa])[0-9A-Za-z]{1,32}(?:&.*)?"))
                        || path.matches("/(?:status|detail)/[0-9A-Za-z]{1,20}/?")
                        || path.matches("/[0-9]{1,20}/[0-9A-Za-z]{1,20}/?");
            }
            return false;
        } catch (IllegalArgumentException ignored) { return false; }
    }

    void inspect(int reply, JSONObject args) {
        String page=args.optString("url"), episode=args.optString("episode"), request=args.optString("request");
        if (request.isEmpty() || operations.containsKey(request)
                || !(page.regionMatches(true, 0, "https://", 0, 8)
                || page.regionMatches(true, 0, "http://", 0, 7)
                || page.regionMatches(true, 0, "tg://", 0, 5))) {
            activity.fail(reply,"媒体解析参数无效"); return;
        }
        Operation op=new Operation(reply);
        operations.put(request,op);
        Session session=new Session(page);
        Session prior=lookup(args.optString("accountKey"));
        session.accountConfirmed=prior!=null && prior.accountConfirmed && prior.source.equals(page);
        PlatformMedia.Callback callback=new PlatformMedia.Callback() {
            private void deliver(Runnable action) {
                activity.runOnUiThread(() -> { if (operations.remove(request,op) && !activity.isDestroyed()) action.run(); });
            }
            public void success(PlatformMedia.Result result) {
                deliver(()->{
                    try {
                        if (result.formats.isEmpty() && result.notice.isEmpty() && result.episodes.isEmpty()) {
                            activity.fail(reply,"当前作品没有可下载的媒体"); return;
                        }
                        session.result=result;
                        JSONObject view=new JSONObject().put("title",result.title);
                        if(!result.source.isEmpty()) view.put("source",result.source);
                        if (!result.notice.isEmpty()) view.put("access",result.notice);
                        if (!result.accessUrl.isEmpty()) {
                            session.official=result.accessUrl;
                            view.put("canAuthorize",true);
                        }
                        JSONArray formats=new JSONArray(), episodes=new JSONArray();
                        for (int i=0;i<result.formats.size();i++) {
                            PlatformMedia.Format f=result.formats.get(i);
                            formats.put(NativeEngine.args("id",i,"label",f.label,"kind",f.kind,"height",f.height,
                                    "width",f.width,"group",f.group,"live",f.live));
                        }
                        for (PlatformMedia.Episode e:result.episodes)
                            episodes.put(NativeEngine.args("id",e.id,"label",e.label,"current",e.current));
                        activity.done(reply,view.put("key",cache(session)).put("formats",formats).put("episodes",episodes));
                    } catch (Exception e) { activity.fail(reply,"无法读取媒体选项"); }
                });
            }
            public void failure(String message) { deliver(()->activity.fail(reply,message)); }
            public void cancelled() { deliver(()->activity.done(reply,null)); }
            @Override public void resolvedSpace(String officialUrl) {
                if (operations.get(request)==op && !activity.isDestroyed()) enhanced(officialUrl,request,op,this);
            }
            public void access(String officialUrl,String message) {
                deliver(()->{
                    try {
                        session.official=officialUrl;
                        JSONObject view=NativeEngine.args("key",cache(session),"access",message,"canAuthorize",true);
                        if(x(page) && XDirect.isStatus(officialUrl)) view.put("source","X 官方");
                        if(TelegramPosts.isMessage(officialUrl)) view.put("source",TelegramPosts.PLATFORM);
                        activity.done(reply,view);
                    } catch (Exception e) { activity.fail(reply,"无法打开平台登录入口"); }
                });
            }
        };
        try {
            if (TelegramPosts.isSite(page))
                op.cancel=inspectTelegram(page,callback);
            else if (!args.optBoolean("enhanced") && (domain(page,"bilibili.com") || domain(page,"b23.tv") || domain(page,"bili2233.cn")))
                op.cancel=BiliDirect.resolve(activity,page,episode,session.accountConfirmed,callback);
            else if (!args.optBoolean("enhanced") && (domain(page,"douyin.com") || domain(page,"iesdouyin.com") ||
                    domain(page,"douyinliving.com") || domain(page,"webcast.amemv.com")))
                resolveWithAppProxy(request, op, proxy ->
                        DouyinDirect.resolve(activity,page,episode,session.accountConfirmed,proxy,callback));
            else if (!args.optBoolean("enhanced") && x(page) && !xSpace(page))
                resolveWithAppProxy(request, op, proxy ->
                        XDirect.resolve(activity,page,episode,proxy,callback));
            else if (!args.optBoolean("enhanced") && RedNotePage.isPost(page)) {
                op.cancel=inspectXhs(page,null,callback,reason->readRedNoteGuest(page,request,op,reason,callback));
            }
            else if (!args.optBoolean("enhanced") && (domain(page,"xiaohongshu.com") || domain(page,"rednote.com")
                    || domain(page,"redbook.com") || domain(page,"xhslink.com") || domain(page,"xhslink.cn")))
                op.cancel=inspectXhs(page,null,callback,null);
            else if (!args.optBoolean("enhanced") && domain(page,"ixigua.com")) {
                XiguaPlayer player=new XiguaPlayer(activity,page,session.accountConfirmed,callback,()->enhanced(page,request,op,callback));
                op.cancel=player;player.start();
            }
            else if (!args.optBoolean("enhanced") && domain(page,"tiktok.com"))
                inspectPublicPost("tiktok_inspect","TikTok",page,request,op,session.accountConfirmed,callback);
            else if (!args.optBoolean("enhanced") && weiboPublicPost(page))
                inspectPublicPost("weibo_inspect","微博",page,request,op,session.accountConfirmed,callback);
            else if (!args.optBoolean("enhanced") && (domain(page,"kuaishou.com") || domain(page,"gifshow.com")
                    || domain(page,"kwai.com") || domain(page,"chenzhongtech.com")))
                inspectPublicPost("kuaishou_inspect","快手",page,request,op,session.accountConfirmed,callback);
            else {
                enhanced(page,request,op,callback);
            }
        } catch (RuntimeException e) { callback.failure("解析服务暂时不可用，请重试"); }
    }

    private PlatformMedia.Cancel inspectTelegram(String page,PlatformMedia.Callback callback) {
        java.util.concurrent.Future<?> probe=activity.io.submit(()->{
            String normalized=TelegramPosts.normalize(page);
            if (!TelegramPosts.isMessage(normalized)) {
                callback.failure("请在 Telegram 复制具体消息的 HTTPS 链接（例如 https://t.me/频道用户名/消息编号）");
                return;
            }
            try {
                Object raw=NativeEngine.run("telegram_inspect",NativeEngine.args("url",normalized));
                if (raw instanceof JSONObject) {
                    JSONObject video=(JSONObject)raw;
                    if (video.optBoolean("requiresAccess")) {
                        callback.access(normalized,video.optString("message","请在 Telegram 中打开原消息并使用有访问权限的账号"));
                        return;
                    }
                    PlatformMedia.Result result=TelegramPosts.result(video);
                    if (!result.formats.isEmpty()) {
                        callback.success(result);
                        return;
                    }
                }
                callback.access(normalized,"Telegram 的公开预览未提供可下载视频。可在 Telegram 查看原消息。");
            } catch (Exception unavailable) {
                String reason=unavailable.getMessage();
                if (reason!=null && reason.startsWith("MEDIA_DRM_PROTECTED:")) {
                    callback.failure(reason.substring("MEDIA_DRM_PROTECTED:".length()).trim());
                } else if (reason!=null && reason.startsWith("MEDIA_PROBE_ERROR:")) {
                    callback.failure(reason.substring("MEDIA_PROBE_ERROR:".length()).trim());
                } else callback.failure("无法读取 Telegram 公开预览，请检查网络后重试");
            }
        });
        return ()->probe.cancel(true);
    }

    private void enhanced(String page,String request,Operation op,PlatformMedia.Callback callback) {
        activity.io.execute(()->{
            try {
                JSONObject settings=(JSONObject)NativeEngine.run("settings_get",new JSONObject());
                activity.runOnUiThread(()->{
                    if(operations.get(request)==op && !activity.isDestroyed())
                        op.cancel=EnhancedResolver.inspect(activity,page,settings.optString("proxy_mode","system"),settings.optString("proxy_url"),callback);
                });
            } catch(Exception e) { callback.failure("无法读取媒体解析的网络设置"); }
        });
    }

    private void resolveWithAppProxy(String request, Operation op,
                                     java.util.function.Function<java.net.Proxy, PlatformMedia.Cancel> starter) {
        java.util.concurrent.Future<?> pending = activity.io.submit(() -> {
            java.net.Proxy proxy = null;
            try {
                JSONObject settings = (JSONObject) NativeEngine.run("settings_get", new JSONObject());
                proxy = configuredJavaProxy(settings.optString("proxy_mode", "system"), settings.optString("proxy_url", ""));
            } catch (Exception ignored) { /* 回退系统默认网络路由 */ }
            final java.net.Proxy resolvedProxy = proxy;
            activity.runOnUiThread(() -> {
                if (operations.get(request) == op && !activity.isDestroyed()) {
                    op.cancel = starter.apply(resolvedProxy);
                }
            });
        });
        op.cancel = () -> pending.cancel(true);
    }

    private static java.net.Proxy configuredJavaProxy(String mode, String rawUrl) {
        if ("none".equals(mode)) return java.net.Proxy.NO_PROXY;
        if (!"manual".equals(mode) || rawUrl == null || rawUrl.trim().isEmpty()) return null;
        try {
            String normalized = rawUrl.trim();
            if (!normalized.contains("://")) normalized = "http://" + normalized;
            URI uri = new URI(normalized);
            if (uri.getHost() == null || uri.getUserInfo() != null) return null;
            String scheme = uri.getScheme() == null ? "http" : uri.getScheme().toLowerCase(java.util.Locale.ROOT);
            boolean socks = "socks5".equals(scheme) || "socks5h".equals(scheme);
            int port = uri.getPort() < 0 ? (socks ? 1080 : 80) : uri.getPort();
            return new java.net.Proxy(
                    socks ? java.net.Proxy.Type.SOCKS : java.net.Proxy.Type.HTTP,
                    java.net.InetSocketAddress.createUnresolved(uri.getHost(), port)
            );
        } catch (Exception ignored) {
            return null;
        }
    }

    private void inspectPublicPost(String command,String platform,String page,String request,Operation op,boolean accountConfirmed,PlatformMedia.Callback callback) {
        boolean kuaishou = "kuaishou_inspect".equals(command);
        String siteCookie = kuaishou && accountConfirmed ?
                android.webkit.CookieManager.getInstance().getCookie("https://www.kuaishou.com/") : null;
        java.util.concurrent.Future<?> probe=activity.io.submit(()->{
            try {
                Object raw=NativeEngine.run(command,NativeEngine.args("url",page,"site_cookie",siteCookie));
                if(raw instanceof JSONObject) {
                    JSONObject video=(JSONObject)raw;
                    if(!video.optBoolean("requiresAccess")) {callback.success(PublicPostFormats.result(video));return;}
                    if(kuaishou || !accountConfirmed) {
                        callback.access(page,platform+" 未返回可下载媒体。请在官方原帖确认访问权限，或重新复制完整分享链接。");
                        return;
                    }
                }
            } catch(Exception e) {
                if(e.getMessage()!=null && e.getMessage().startsWith("MEDIA_DRM_PROTECTED:")) {
                    callback.failure("该视频受 DRM 保护，请使用平台授权的离线功能");return;
                }
                if("快手请求过于频繁，请稍后重试".equals(e.getMessage())) {callback.failure(e.getMessage());return;}
                if("weibo_inspect".equals(command) && ("微博请求过于频繁，请稍后重试".equals(e.getMessage())
                        || "微博作者未开放此视频的下载权限".equals(e.getMessage()))) {
                    callback.failure(e.getMessage());return;
                }
            }
            if(kuaishou) {
                activity.runOnUiThread(()->{
                    if(operations.get(request)==op && !activity.isDestroyed())
                        op.cancel=KuaishouAtlasView.open(activity,page,accountConfirmed,
                                capture->verifyAtlas(page,request,op,capture,callback));
                });
                return;
            }
            activity.runOnUiThread(()->{
                if(operations.get(request)==op && !activity.isDestroyed()) enhanced(page,request,op,callback);
            });
        });
        op.cancel=()->probe.cancel(true);
    }

    private void verifyAtlas(String page,String request,Operation op,JSONObject capture,PlatformMedia.Callback callback) {
        if(operations.get(request)!=op || activity.isDestroyed()) return;
        if(capture==null && (domain(page,"kwai.com") || domain(page,"gifshow.com"))) {
            enhanced(page,request,op,callback);
            return;
        }
        if(capture==null || capture.optBoolean("access")) {
            callback.access(page,"快手未返回可下载媒体。请在官方原帖确认访问权限，或重新复制完整分享链接。");
            return;
        }
        java.util.concurrent.Future<?> verify=activity.io.submit(()->{
            try {
                Object raw=NativeEngine.run("kuaishou_atlas_verify",NativeEngine.args("url",page,"capture",capture));
                if(raw instanceof JSONObject) callback.success(PublicPostFormats.result((JSONObject)raw));
                else callback.failure("快手未返回当前作品的可下载图集，请重新复制分享链接");
            } catch(Exception e) {
                callback.failure("快手图集中有图片无法读取，请检查网络或从原帖重新分享");
            }
        });
        op.cancel=()->verify.cancel(true);
    }

    private void readRedNoteGuest(String page,String request,Operation op,String error,PlatformMedia.Callback callback) {
        activity.runOnUiThread(()->{
            if(operations.get(request)!=op || activity.isDestroyed()) return;
            op.cancel=RedNotePage.read(activity,page,capture->{
                if(operations.get(request)!=op || activity.isDestroyed()) return;
                if(capture==null) callback.failure(error);
                else op.cancel=inspectXhs(page,capture,callback,null);
            });
        });
    }

    private PlatformMedia.Cancel inspectXhs(String page,JSONObject capture,PlatformMedia.Callback callback,
                                           java.util.function.Consumer<String> unavailableDetails) {
        java.util.concurrent.Future<?> probe=activity.io.submit(()->{
            try {
                Object raw=capture==null?null:NativeEngine.run("xiaohongshu_inspect",
                        NativeEngine.args("url",page,"capture",capture));
                JSONObject note=raw instanceof JSONObject?(JSONObject)raw:(JSONObject)NativeEngine.run("xiaohongshu_inspect",
                        NativeEngine.args("url",page));
                if (note.optBoolean("requiresAccess")) {
                    String origin=RedNotePage.isPost(page)?RedNotePage.ORIGIN:"https://www.xiaohongshu.com/";
                    String cookie=android.webkit.CookieManager.getInstance().getCookie(origin);
                    if (cookie!=null && !cookie.isEmpty())
                        note=(JSONObject)NativeEngine.run("xiaohongshu_inspect",NativeEngine.args("url",page,"cookie",cookie));
                }
                if (note.optBoolean("requiresAccess"))
                    callback.access(note.optString("officialUrl",page),
                            "小红书未返回可下载的内容，请在官方页面确认笔记访问权限后重试");
                else callback.success(XhsNote.result(note));
            } catch (Exception e) {
                String reason=e.getMessage();
                String message=reason!=null && reason.startsWith("小红书") ? reason
                        : "小红书解析未完成，请检查网络并确认笔记链接有效";
                if(unavailableDetails!=null && (message.equals("小红书页面没有提供可读取的笔记数据")
                        || message.equals("小红书页面没有提供所选笔记的内容")
                        || message.equals("小红书返回的笔记数据格式无法读取"))) unavailableDetails.accept(message);
                else callback.failure(message);
            }
        });
        return ()->probe.cancel(true);
    }

    private synchronized String cache(Session session) {
        while (sessions.size()>=32) sessions.remove(sessions.keySet().iterator().next());
        String key=UUID.randomUUID().toString();
        sessions.put(key,session);
        return key;
    }
    private synchronized Session lookup(String key) { return sessions.get(key); }

    void cancel(String request) {
        Operation op=operations.remove(request);
        if (op!=null) {
            if (op.cancel!=null) op.cancel.cancel();
            activity.done(op.reply,null);
        }
    }
    void close() {
        for (String id : new java.util.ArrayList<>(operations.keySet())) cancel(id);
        synchronized(this) { sessions.clear(); }
    }

    void authorize(int reply,String key) {
        Session s=lookup(key);
        if (s==null || s.official==null) { activity.fail(reply,"请重新解析作品链接"); return; }
        if (TelegramPosts.isSite(s.official)) {
            if (TelegramPosts.open(activity,s.official)) activity.done(reply,false);
            else activity.fail(reply,"无法打开 Telegram 原消息，请确认系统已安装 Telegram 或浏览器");
        } else if (x(s.source) && XDirect.isStatus(s.official)) XDirect.authorize(activity,s.official,ok->activity.done(reply,ok));
        else OfficialPage.open(activity,s.official,ok->{
            if (ok) s.accountConfirmed=true;
            activity.done(reply,ok);
        });
    }

    void add(int reply,JSONObject args) {
        try {
            Session s=lookup(args.getString("key"));
            int index=args.getInt("format");
            if (s==null || s.result==null || index<0 || index>=s.result.formats.size())
                throw new Exception("媒体选项已过期，请重新解析");
            synchronized (s) {
                if (s.added.contains(index)) { activity.done(reply,true); return; }
            }
            PlatformMedia.Format f=s.result.formats.get(index);
            String defaultUa=WebSettings.getDefaultUserAgent(activity);
            String chosenUrl=chooseReachableDouyinUrl(s.result,f,defaultUa);
            JSONObject task=buildTask(s.result,f,args.optJSONObject("options"),defaultUa,chosenUrl);
            TransferRuntime.commands.execute(() -> {
                try {
                    synchronized (s) {
                        if (s.added.contains(index)) { activity.done(reply,true); return; }
                    }
                    if(task.optLong("scheduled_at")<=System.currentTimeMillis()) activity.runOnUiThread(activity::startTransfer);
                    MobileCommands.add(activity,task);
                    synchronized (s) { s.added.add(index); }
                    activity.done(reply,true);
                } catch (Exception e) {
                    activity.fail(reply,e.getMessage()==null?"无法创建媒体任务":e.getMessage());
                }
            });
        } catch (Exception e) { activity.fail(reply,e.getMessage()==null?"无法创建媒体任务":e.getMessage()); }
    }

    private static String chooseReachableDouyinUrl(PlatformMedia.Result result,PlatformMedia.Format f,String defaultUa) {
        if (!"http".equals(f.kind) || !DouyinDirect.isMediaUrl(f.url)) return f.url;
        boolean needsRedirectExpand = f.url.contains("snssdk.com/") || f.url.contains("/aweme/v1/play");
        if (f.videoAlternates().isEmpty() && !needsRedirectExpand) return f.url;
        java.net.Proxy proxy=null;
        try {
            JSONObject settings=(JSONObject)NativeEngine.run("settings_get",new JSONObject());
            if ("none".equals(settings.optString("proxy_mode","system"))) proxy=java.net.Proxy.NO_PROXY;
            else proxy=configuredJavaProxy(settings.optString("proxy_mode","system"),settings.optString("proxy_url",""));
        } catch (Exception ignored) { /* 回退系统默认路由 */ }
        String ua=f.userAgent==null || f.userAgent.isEmpty()?defaultUa:f.userAgent;
        String ref=f.referer==null || f.referer.isEmpty()?result.page:f.referer;
        java.util.List<String> candidates=new java.util.ArrayList<>();
        candidates.add(f.url);
        for (String alt : f.videoAlternates()) {
            if (DouyinDirect.isMediaUrl(alt) && !candidates.contains(alt) && candidates.size() < 4) candidates.add(alt);
        }
        long deadline = android.os.SystemClock.elapsedRealtime() + 7000L;
        for (String candidate : candidates) {
            if (android.os.SystemClock.elapsedRealtime() >= deadline) break;
            String resolved = resolveReachableDouyinUrl(candidate,ref,ua,proxy);
            if (resolved != null) return resolved;
        }
        return f.url;
    }

    private static String resolveReachableDouyinUrl(String rawUrl,String pageRef,String ua,java.net.Proxy proxy) {
        String current=rawUrl;
        for (int hop=0;hop<6;hop++) {
            if (!DouyinDirect.isMediaUrl(current)) return null;
            java.net.HttpURLConnection conn=null;
            try {
                java.net.URL url=new java.net.URL(current);
                conn=(java.net.HttpURLConnection)(proxy==null?url.openConnection():url.openConnection(proxy));
                conn.setConnectTimeout(3000);
                conn.setReadTimeout(4000);
                conn.setInstanceFollowRedirects(false);
                conn.setRequestProperty("User-Agent",ua);
                conn.setRequestProperty("Accept-Encoding","identity");
                conn.setRequestProperty("Range","bytes=0-0");
                String scopedRef=MediaResolver.refererFor(pageRef,current);
                if (!scopedRef.isEmpty()) conn.setRequestProperty("Referer",scopedRef);
                int code=conn.getResponseCode();
                if (code==200 || code==206) return current;
                if (code>=300 && code<400) {
                    String location=conn.getHeaderField("Location");
                    if (location==null || location.isEmpty()) return null;
                    String next=URI.create(current).resolve(location).toString();
                    current=next.regionMatches(true,0,"http://",0,7)?"https://"+next.substring(7):next;
                    continue;
                }
                return null;
            } catch (Exception ignored) {
                return null;
            } finally {
                if (conn!=null) conn.disconnect();
            }
        }
        return null;
    }

    static JSONObject buildTask(PlatformMedia.Result result,PlatformMedia.Format f,JSONObject options,String defaultUa) throws Exception {
        return buildTask(result,f,options,defaultUa,f.url);
    }

    static JSONObject buildTask(PlatformMedia.Result result,PlatformMedia.Format f,JSONObject options,String defaultUa,String selectedUrl) throws Exception {
        JSONObject task = buildTaskForFormat(result, f, options, defaultUa, selectedUrl);
        JSONObject metadata = f.namingMetadata == null ? result.namingMetadata : f.namingMetadata;
        String title = "image".equals(f.kind) ? MediaNaming.stem(task.optString("filename"))
                : metadata == null ? result.title : metadata.optString("title", result.title);
        return MediaNaming.attach(task, options, result.page, title, metadata);
    }

    private static JSONObject buildTaskForFormat(PlatformMedia.Result result,PlatformMedia.Format f,JSONObject options,String defaultUa,String selectedUrl) throws Exception {
        String targetUrl=selectedUrl==null || selectedUrl.isEmpty()?f.url:selectedUrl;
        String kind="image".equals(f.kind)?"http":f.kind;
        JSONObject taskOptions=options==null?new JSONObject():options;
        if(result.omitAccountHeaders) {
            JSONObject headers=NativeEngine.args("User-Agent","MaobuFetch/Android");
            if(RedNotePage.isPost(result.page) && RedNotePage.isMedia(targetUrl)) {
                if("image".equals(f.kind)) return redNoteImageTask(f,taskOptions);
                headers.put("Referer",RedNotePage.ORIGIN);
            }
            return MobileCommands.mediaTask(taskOptions,targetUrl,f.filename,kind,headers);
        }
        String ref=f.referer==null || f.referer.isEmpty()?result.page:f.referer;
        String ua=f.userAgent==null || f.userAgent.isEmpty()?defaultUa:f.userAgent;
        boolean includeAccount=!result.anonymous && !DouyinDirect.isMediaUrl(targetUrl);
        JSONObject headers=MobileCommands.mediaHeaders(targetUrl,MediaResolver.refererFor(ref,targetUrl),ua,includeAccount);
        JSONObject task=MobileCommands.mediaTask(taskOptions,targetUrl,f.filename,kind,headers);
        if (TelegramPosts.PLATFORM.equals(result.source) && "http".equals(kind)) task.put("source",TelegramPosts.SOURCE);
        if ("tracks".equals(f.kind)) {
            JSONObject audioHeaders=MobileCommands.mediaHeaders(f.audioUrl,MediaResolver.refererFor(ref,f.audioUrl),ua,includeAccount);
            JSONObject tracks=NativeEngine.args("video",track(targetUrl,headers,f.videoAlternates(),ref,ua,includeAccount),
                    "audio",track(f.audioUrl,audioHeaders,f.audioAlternates(),ref,ua,includeAccount));
            task.remove("headers");
            task.put("url",result.page).put("tracks",tracks);
        }
        return task;
    }

    private static JSONObject redNoteImageTask(PlatformMedia.Format image,JSONObject options)throws Exception {
        JSONObject resource=(JSONObject)NativeEngine.run("rednote_image_prepare",NativeEngine.args("url",image.url));
        String extension=resource.getString("extension");
        String selectedName=options.optString("filename").trim();
        JSONObject requestOptions=new JSONObject(options.toString());
        requestOptions.remove("filename");
        String filename=RedNotePage.imageName(selectedName.isEmpty()?image.filename:selectedName,extension);
        return MobileCommands.mediaTask(requestOptions,resource.getString("url"),filename,"http",resource.getJSONObject("headers"));
    }

    private static JSONObject track(String url,JSONObject headers,List<String> alternates,String ref,String ua,boolean includeAccount) throws Exception {
        JSONArray choices=new JSONArray();
        for(String mirror:alternates) {
            JSONObject scoped=MobileCommands.mediaHeaders(mirror,MediaResolver.refererFor(ref,mirror),ua,includeAccount);
            choices.put(NativeEngine.args("url",mirror,"headers",scoped));
        }
        return NativeEngine.args("url",url,"headers",headers,"alternates",choices);
    }
}
