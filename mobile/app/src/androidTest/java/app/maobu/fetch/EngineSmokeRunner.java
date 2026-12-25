package app.maobu.fetch;

import android.app.Activity;
import android.app.Instrumentation;
import android.os.Bundle;
import android.util.Base64;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.IOException;
import android.content.SharedPreferences;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.UUID;

/** Exercises the installed JNI library using isolated app-private state. */
public final class EngineSmokeRunner extends Instrumentation {
    private boolean reopen;
    private Bundle options;
    @Override public void onCreate(Bundle arguments) {
        super.onCreate(arguments);
        reopen=arguments!=null && "reopen".equals(arguments.getString("mode"));
        options=arguments==null ? new Bundle() : arguments;
        start();
    }

    @Override public void onStart() {
        Bundle result = new Bundle();
        SharedPreferences state=getTargetContext().getSharedPreferences("instrumentation-state",0);
        String mode = options.getString("mode","");
        boolean recoveryReopen = "startup_recovery_reopen".equals(mode);
        int port = recoveryReopen ? state.getInt("recoveryPort", 0)
                : mode.equals("tracks_resume") ? state.getInt("pairPort",0) : reopen ? state.getInt("port",0) : 0;
        try (LoopbackMedia http = new LoopbackMedia(port)) {
            if ("mobile_parity".equals(mode)) {
                MobileParityChecks.run(getTargetContext(), http, result);
                finish(Activity.RESULT_OK, result); return;
            }
            if ("platform_naming".equals(mode)) {
                File namingRoot = new File(getTargetContext().getCacheDir(), "platform-naming-" + UUID.randomUUID());
                NativeEngine.initTrust(getTargetContext());
                NativeEngine.run("init", NativeEngine.args("dataDir", namingRoot.getPath(),
                        "downloadDir", new File(namingRoot, "downloads").getPath()));
                try {
                    MobilePlatformNamingChecks.run(http);
                    result.putString("result", "Platform naming templates, UTF-8 byte cap and long CJK multi-segment download verified");
                } finally { NativeEngine.run("shutdown", new JSONObject()); }
                finish(Activity.RESULT_OK, result); return;
            }
            if ("open_task_source".equals(mode)) {
                TaskSourceChecks.verifyDispatch(this, result);
                finish(Activity.RESULT_OK, result); return;
            }
            if ("local_image_gallery".equals(mode)) {
                LocalImageChecks.verify(getTargetContext(), result);
                finish(Activity.RESULT_OK, result); return;
            }
            if ("local_subtitle_picker".equals(mode)) {
                LocalSubtitleChecks.run(this, result);
                finish(Activity.RESULT_OK, result); return;
            }
            if ("composer_and_tags_bridge".equals(mode)) {
                ComposerAndTagsBridgeChecks.run(this, http, result);
                finish(Activity.RESULT_OK, result); return;
            }
            if ("player_frame_clipboard".equals(mode)) {
                PlayerFrameClipboardChecks.run(this, result);
                finish(Activity.RESULT_OK, result); return;
            }
            if ("webpage_links".equals(mode)) {
                WebpageLinkChecks.run(this, http, result);
                finish(Activity.RESULT_OK, result); return;
            }
            if ("official".equals(mode)) {
                OfficialPageChecks.run(this,result);
                finish(Activity.RESULT_OK,result);return;
            }
            if ("clipboard".equals(mode)) {
                ClipboardChecks.run(this,result);
                finish(Activity.RESULT_OK,result);return;
            }
            if ("shared_download_text".equals(mode)) {
                SharedDownloadTextChecks.run(this, result);
                finish(Activity.RESULT_OK, result); return;
            }
            if ("selected_download_text".equals(mode)) {
                SharedDownloadTextChecks.runSelection(this, result);
                finish(Activity.RESULT_OK, result); return;
            }
            if ("safe_area".equals(mode)) {
                SafeAreaChecks.run(this,result);
                finish(Activity.RESULT_OK,result);return;
            }
            if ("diagnostics_document".equals(mode)) {
                DiagnosticDocumentChecks.run(this, result);
                finish(Activity.RESULT_OK, result); return;
            }
            if ("auto_export_outcome".equals(mode)) {
                AutoExportOutcomeChecks.run(this, http, result);
                finish(Activity.RESULT_OK, result); return;
            }
            if ("notification_access".equals(mode) || "notification_access_oreo".equals(mode)) {
                NotificationAccessChecks.run(this, result, "notification_access_oreo".equals(mode));
                finish(Activity.RESULT_OK, result); return;
            }
            if ("wave5_player".equals(mode)) {
                Wave5Checks.runPlayer(this,options,result);
                finish(Activity.RESULT_OK,result);return;
            }
            if ("paused_video_seek".equals(mode)) {
                PausedVideoSeekChecks.run(this, http, options, result);
                finish(Activity.RESULT_OK, result); return;
            }
            if ("wave6_flv".equals(mode)) {
                Wave5Checks.runFlvRemux(this,options,result);
                finish(Activity.RESULT_OK,result);return;
            }
            if ("wave8_media".equals(mode)) {
                Wave8Checks.runMediaExtras(this,options,result);
                finish(Activity.RESULT_OK,result);return;
            }
            if ("wave5_dirs".equals(mode)) {
                Wave5Checks.runDirectories(this,result);
                finish(Activity.RESULT_OK,result);return;
            }
            if ("douyin".equals(mode)) {
                DouyinSmoke.run(this,options,result);
                finish(Activity.RESULT_OK,result);return;
            }
            if ("xigua".equals(mode)) {
                XiguaChecks.run(this,options,result);
                finish(Activity.RESULT_OK,result);return;
            }
            if ("kuaishou_atlas".equals(mode)) {
                XiguaChecks.kuaishou(this,result);
                finish(Activity.RESULT_OK,result);return;
            }
            if ("rednote".equals(mode)) {
                RedNoteChecks.run(this,options,result);
                finish(Activity.RESULT_OK,result);return;
            }
            if ("bili".equals(mode)) {
                BiliDownloadChecks.run(this,options,result);
                finish(Activity.RESULT_OK,result);return;
            }
            if ("xmedia".equals(mode)) {
                app.maobu.fetch.media.XChecks.run(this,options,result);
                finish(Activity.RESULT_OK,result);return;
            }
            if ("xspace".equals(mode)) {
                XSpaceChecks.run(this,result);
                finish(Activity.RESULT_OK,result);return;
            }
            if (mode.startsWith("tracks_")) {
                DirectTracksSmoke.verify(this,http,options,state);
                result.putString("result",mode+" verified");
                finish(Activity.RESULT_OK,result);return;
            }
            if ("plan_new".equals(options.getString("mode")) || "plan_verify".equals(options.getString("mode"))) {
                MobileExtrasChecks.coldPlan(this, options, result);
                finish(Activity.RESULT_OK, result); return;
            }
            if ("plan_batch".equals(mode)) {
                MobileExtrasChecks.batchPlan(getTargetContext().getApplicationContext(), http, result);
                finish(Activity.RESULT_OK, result); return;
            }
            if ("metered_background".equals(mode)) {
                BackgroundMeteredChecks.run(this, http, result);
                finish(Activity.RESULT_OK, result); return;
            }
            if ("drives".equals(options.getString("mode"))) {
                CloudChecks.run(getTargetContext().getApplicationContext(), options, result);
                finish(Activity.RESULT_OK, result); return;
            }
            if ("cloud_web".equals(mode)) {
                CloudChecks.verifyCookieScope();
                CloudWebDownloadCheck.run(this, http, result);
                result.putString("credentials", "123 Cloud trusted share aliases use the existing API origin only");
                finish(Activity.RESULT_OK, result); return;
            }
            if ("lanzou_public_attachment".equals(mode)) {
                CloudWebDownloadCheck.verifyLanzouPublisher(this, result);
                finish(Activity.RESULT_OK, result); return;
            }
            if ("extras".equals(options.getString("mode"))) {
                MobileExtrasChecks.run(this, http, result);
                finish(Activity.RESULT_OK, result); return;
            }
            NativeEngine.initTrust(getTargetContext().getApplicationContext());
            String run=recoveryReopen ? state.getString("recoveryRun", "")
                    : reopen ? state.getString("run", "") : "engine-check-"+UUID.randomUUID();
            check(run.startsWith("engine-check-")&&!run.contains("/"),"缺少首次运行产生的测试数据");
            File root = new File(getTargetContext().getCacheDir(), run);
            File data = new File(root, "data");
            if (reopen) verifyStoredHeaders(data, state.getString("paused", ""));
            if (recoveryReopen) StartupRecoveryChecks.markInterrupted(data, state);
            File downloads = "bt_completed_subtitles".equals(mode)
                    || "domain_template_options".equals(mode) && !options.getString("domain_tree_uri", "").isEmpty()
                    ? DownloadProvider.directory(getTargetContext()) : new File(root, "downloads");
            call("init","dataDir",data.getPath(),"downloadDir",downloads.getPath());
            if ("task_proxy_test".equals(mode)) {
                try { TaskProxyChecks.run(result); }
                finally { call("shutdown"); }
                finish(Activity.RESULT_OK, result); return;
            }
            if ("bt_completed_subtitles".equals(mode)) {
                try { BtSubtitleChecks.verify(getTargetContext(), downloads, http, result); }
                finally { call("shutdown"); }
                finish(Activity.RESULT_OK, result); return;
            }
            if ("download_cache".equals(mode)) {
                try { DownloadCacheChecks.run(downloads.toPath(), http, result); }
                finally { call("shutdown"); }
                finish(Activity.RESULT_OK, result); return;
            }
            if ("domain_template_options".equals(mode)) {
                try { DomainTemplateChecks.run(getTargetContext().getApplicationContext(), http, options, result); }
                finally { call("shutdown"); }
                finish(Activity.RESULT_OK, result); return;
            }
            if (recoveryReopen || "startup_recovery_seed".equals(mode)) {
                try {
                    if (recoveryReopen) StartupRecoveryChecks.reopen(state, result);
                    else StartupRecoveryChecks.seed(root, state, http, result);
                } finally { call("shutdown"); }
                finish(Activity.RESULT_OK, result); return;
            }
            if ("bt_verified_preview".equals(mode)) {
                try { BtPreviewChecks.verify(root, result); }
                finally { call("shutdown"); }
                finish(Activity.RESULT_OK, result); return;
            }
            if ("http_verified_preview".equals(mode)) {
                try { HttpPreviewChecks.verify(http, options, result); }
                finally { call("shutdown"); }
                finish(Activity.RESULT_OK, result); return;
            }
            if ("http_range_connections".equals(mode)) {
                try { verifyRanges(http); }
                finally { call("shutdown"); }
                result.putString("result", "Four disjoint HTTP ranges, SHA-256 and sanitized JNI connection samples verified");
                finish(Activity.RESULT_OK, result); return;
            }
            if ("telegram".equals(mode)) {
                try { TelegramChecks.verify(options, result); }
                finally { call("shutdown"); }
                finish(Activity.RESULT_OK, result); return;
            }
            if ("telegram_batch".equals(mode)) {
                try { TelegramChecks.verifyBatch(options, result); }
                finally { call("shutdown"); }
                finish(Activity.RESULT_OK, result); return;
            }
            if ("telegram_import".equals(mode)) {
                try { TelegramImportChecks.verify(new File(root,"data"), options, result); }
                finally { call("shutdown"); }
                finish(Activity.RESULT_OK, result); return;
            }
            if ("telegram_share".equals(mode)) {
                try { TelegramShareChecks.verify(getTargetContext(), new File(root,"data"), options, result); }
                finally { call("shutdown"); }
                finish(Activity.RESULT_OK, result); return;
            }
            if ("telegram_web".equals(mode)) {
                try { TelegramWebChecks.verify(getTargetContext(), new File(root,"data"), result); }
                finally { call("shutdown"); }
                finish(Activity.RESULT_OK, result); return;
            }
            if ("wave8_live_remux".equals(mode)) {
                try { Wave8Checks.runLiveRemux(this, http, options, result); }
                finally { call("shutdown"); }
                finish(Activity.RESULT_OK, result); return;
            }
            if ("lanzou_policy".equals(mode)) {
                try { CloudWebDownloadCheck.verifyLanzouResponsePolicy(http, result); }
                finally { call("shutdown"); }
                finish(Activity.RESULT_OK, result); return;
            }
            if ("pan123_sponsored".equals(mode)) {
                try { CloudChecks.verifySponsoredPan123(getTargetContext(), result); }
                finally { call("shutdown"); }
                finish(Activity.RESULT_OK, result); return;
            }
            if ("xhs".equals(mode)) {
                try {XhsChecks.run(options,result);}
                finally {call("shutdown");}
                finish(Activity.RESULT_OK,result);return;
            }
            if ("public_post".equals(mode)) {
                try {PublicPostChecks.run(options,result);}
                finally {call("shutdown");}
                finish(Activity.RESULT_OK,result);return;
            }
            if ("hls_tracks".equals(options.getString("mode"))) {
                HlsTracksSmoke.verify(http, options, root);
                call("shutdown");
                result.putString("result","HLS default external audio and video verified for VOD and live");
                finish(Activity.RESULT_OK,result);return;
            }
            if ("dash".equals(options.getString("mode"))) {
                DashSmoke.verify(http, options, root);
                call("shutdown");
                result.putString("result","DASH MP4 audio/video mux preserves each encoded sample and track");
                finish(Activity.RESULT_OK,result);return;
            }
            if(reopen){
                JSONArray tasks=(JSONArray)call("tasks_list");
                check(!(call("startup_recovery") instanceof JSONObject), "明确暂停的旧任务不应显示意外中断提示");
                check(tasks.length()==1 && tasks.getJSONObject(0).getString("status").equals("paused"),
                    "重启未能恢复暂停状态");
                JSONObject task=tasks.getJSONObject(0);
                check(task.getString("id").equals(state.getString("paused","")),"重启任务 ID 变化");
                call("task_action","id",task.getString("id"),"action","resume");
                File resumed=awaitFile(task.getString("id"));
                check(Arrays.equals(Files.readAllBytes(resumed.toPath()),LoopbackMedia.FILE),"认证任务重新启动后无法恢复下载");
                call("task_remove","id",task.getString("id"),"deleteFiles",false);
                call("shutdown");
                result.putString("result","SQLite reopened; encrypted credentials and resumed bytes verified");
                finish(Activity.RESULT_OK,result);return;
            }
            check(((JSONArray)call("tasks_list")).length()==0,"任务列表应为空");
            app.maobu.fetch.media.MediaChecks.verify();
            CloudChecks.verifyCookieScope();
            JSONObject response=(JSONObject)call("task_add","url",http.url("/file?token=secret"),
                "filename","中文原件.bin","headers",new JSONObject().put("Authorization","Bearer test-only"));
            check(!response.toString().contains("test-only") && !response.getString("url").contains("token="),"认证信息未脱敏");
            File saved = awaitFile(response.getString("id"));
            check(Arrays.equals(Files.readAllBytes(saved.toPath()), LoopbackMedia.FILE),"普通文件字节不一致");
            call("task_remove","id",response.getString("id"),"deleteFiles",false);
            check(saved.isFile(),"仅移除记录误删了文件");
            verifyRanges(http);
            verifySystemProxy(http);

            JSONObject hls=(JSONObject)call("task_add","url",http.url("/video.m3u8"),"kind","hls","filename","分段视频.ts");
            File video=awaitFile(hls.getString("id"));
            check(Arrays.equals(Files.readAllBytes(video.toPath()),LoopbackMedia.TS),"HLS 拼接字节不一致");
            call("task_remove","id",hls.getString("id"),"deleteFiles",true);
            check(!video.exists(),"删除下载文件失败");
            verifyLive(http);
            verifyTorrent(http);
            try (LoopbackMedia magnet=new LoopbackMedia()) { verifyMagnet(magnet); }
            try (LoopbackMedia publicMagnet=new LoopbackMedia(0,false)) { verifyMagnet(publicMagnet); }
            check(new File(root,"data/lumaget.db").length()>0,"数据库没有落盘");
            JSONObject pending=(JSONObject)call("task_add","url",http.url("/resume"),
                "headers",new JSONObject().put("Authorization","Bearer persisted-test-only"),"start_paused",true);
            check(state.edit().putString("run",run).putString("paused",pending.getString("id")).putInt("port",http.port()).commit(),
                "无法保存重启测试标记");
            call("shutdown");
            result.putString("result","Authenticated HTTP, 4 disjoint Ranges, system proxy, HLS VOD + live, torrent peer, magnet metadata + peer and removal modes passed");
            finish(Activity.RESULT_OK,result);
        } catch (Throwable failure) {
            result.putString("failure",String.valueOf(failure));
            finish(Activity.RESULT_CANCELED,result);
        }
    }

    private static void verifyStoredHeaders(File data, String taskId) {
        try (android.database.sqlite.SQLiteDatabase db = openDatabaseBeforeEngine(data);
             android.database.Cursor row = db.rawQuery("SELECT headers_json FROM tasks WHERE id=?", new String[]{taskId})) {
            check(row.moveToFirst() && row.getString(0).startsWith("keystore:v1:") &&
                    !row.getString(0).contains("persisted-test-only"), "认证信息未以本机密钥加密保存");
        }
    }

    static android.database.sqlite.SQLiteDatabase openDatabaseBeforeEngine(File data) {
        // Oreo can need write access for WAL recovery. Close framework SQLite before opening Rust SQLite.
        int flags = android.database.sqlite.SQLiteDatabase.OPEN_READWRITE
                | android.database.sqlite.SQLiteDatabase.NO_LOCALIZED_COLLATORS
                | android.database.sqlite.SQLiteDatabase.ENABLE_WRITE_AHEAD_LOGGING;
        return android.database.sqlite.SQLiteDatabase.openDatabase(new File(data, "lumaget.db").getPath(), null, flags,
                db -> { throw new android.database.sqlite.SQLiteDatabaseCorruptException("测试数据库损坏，已保留文件"); });
    }

    private static void verifyLive(LoopbackMedia http) throws Exception {
        String playlist = "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:8\n#EXTINF:1,\npart.ts\n";
        http.serve("/live.m3u8",playlist.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        JSONObject task=(JSONObject)call("task_add","url",http.url("/live.m3u8"),"kind","hls","filename","直播.ts");
        String id=task.getString("id");
        long deadline=android.os.SystemClock.elapsedRealtime()+20000;
        boolean observed=false;
        while (!observed && android.os.SystemClock.elapsedRealtime()<deadline) {
            JSONArray tasks=(JSONArray)call("tasks_list");
            for (int i=0;i<tasks.length();i++) {
                JSONObject item=tasks.getJSONObject(i);
                if (id.equals(item.getString("id")) && item.optJSONObject("media")!=null &&
                        item.getJSONObject("media").optBoolean("is_live") && item.optLong("downloaded_bytes")>0) observed=true;
            }
            if (!observed) call("events","timeoutMs",400);
        }
        check(observed,"直播录制没有获得已验证分片");
        call("task_action","id",id,"action","finish");
        File recording=awaitFile(id);
        check(Arrays.equals(Files.readAllBytes(recording.toPath()),LoopbackMedia.TS),"停止直播录制后文件不一致");
        call("task_remove","id",id,"deleteFiles",true);
    }
    private static void verifyRanges(LoopbackMedia http) throws Exception {
        JSONObject task=(JSONObject)call("task_add","url",http.url("/ranges.bin"),"connections",4,"start_paused",true);
        int limit = 2 * 1024 * 1024;
        String id = task.getString("id");
        JSONObject limited = (JSONObject)call("task_set_limit","id",id,"bytesPerSecond",limit);
        check(limited.getLong("per_task_speed_limit")==limit,"任务限速单位不正确");
        long started = android.os.SystemClock.elapsedRealtime();
        call("task_action","id",id,"action","resume");
        verifyRangeConnectionSamples(id);
        File file=awaitFile(task.getString("id"));
        check(android.os.SystemClock.elapsedRealtime()-started >= 2500,"四个分段没有共同遵守任务限速");
        byte[] expected=java.security.MessageDigest.getInstance("SHA-256").digest(LoopbackMedia.RANGE_FILE);
        byte[] actual=java.security.MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(file.toPath()));
        check(Arrays.equals(expected,actual),"Range 下载 SHA-256 不符");
        synchronized(http.ranges){
            http.ranges.sort(java.util.Comparator.comparingInt(r->r[0]));
            check(http.ranges.size()==4,"服务器应收到四段数据请求，实际 "+http.ranges.size());
            int next=0;
            for(int[] range:http.ranges){
                check(next==range[0],"Range 存在重叠或空洞");
                next=range[1]+1;
            }
            check(next==LoopbackMedia.RANGE_FILE.length,"Range 未完整覆盖源文件");
        }
        call("task_remove","id",task.getString("id"),"deleteFiles",true);
    }

    private static void verifyRangeConnectionSamples(String id) throws Exception {
        long deadline = android.os.SystemClock.elapsedRealtime() + 10_000;
        while (android.os.SystemClock.elapsedRealtime() < deadline) {
            JSONArray events = (JSONArray) call("events", "timeoutMs", 400);
            for (int i = 0; i < events.length(); i++) {
                JSONObject event = events.getJSONObject(i);
                if (!"task-connections".equals(event.optString("name"))) continue;
                JSONObject payload = event.getJSONObject("payload");
                if (!id.equals(payload.optString("task_id"))) continue;
                JSONArray segments = payload.getJSONArray("segments");
                check(payload.getLong("timestamp") > 0 && segments.length() == 4, "JNI 须报告四个分片的带时间戳采样");
                long offset = 0;
                boolean observedRate = false;
                for (int index = 0; index < segments.length(); index++) {
                    JSONObject segment = segments.getJSONObject(index);
                    check(!segment.has("error"), "Android 分片事件不能传出错误文本字段");
                    long size = segment.getLong("total_bytes");
                    long downloaded = segment.getLong("downloaded_bytes");
                    long speed = segment.getLong("speed");
                    check(String.valueOf(index).equals(segment.getString("segment_id"))
                            && offset == segment.getLong("start_offset") && size > 0, "分片事件范围不连续");
                    check(downloaded >= 0 && downloaded <= size && speed >= 0 && segment.getInt("retry_count") >= 0,
                            "分片进度、速度或重试次数无效");
                    observedRate |= "downloading".equals(segment.getString("state")) && downloaded > 0 && speed > 0;
                    offset += size;
                }
                check(offset == LoopbackMedia.RANGE_FILE.length, "事件中的逻辑分片未覆盖完整文件");
                if (observedRate) return;
            }
        }
        throw new AssertionError("JNI 未报告正在下载且速度大于零的分片");
    }
    private static void verifyTorrent(LoopbackMedia http) throws Exception {
        String encoded=Base64.encodeToString(http.seed.torrent(http.url("/announce")),Base64.NO_WRAP);
        JSONObject meta=(JSONObject)call("bt_inspect_torrent","torrentBase64",encoded);
        check(meta.getLong("total_bytes")==http.seed.content.length && meta.getJSONArray("files").length()==1,"种子元数据错误");
        JSONObject bt=(JSONObject)call("bt_task_add","source","a.torrent","torrentBase64",encoded,"start_paused",true);
        check(!bt.toString().contains(encoded),"不应将种子内容传回界面");
        call("task_action","id",bt.getString("id"),"action","resume");
        File downloaded=awaitFile(bt.getString("id"));
        check(Arrays.equals(Files.readAllBytes(downloaded.toPath()),http.seed.content),"BT 下载内容校验不符");
        check(http.seed.blockReplies>0,"BT 数据未来自测试种子");
        call("task_remove","id",bt.getString("id"),"deleteFiles",false);
        JSONObject bad = new JSONObject(NativeEngine.call("bt_task_add","{\"source\":\"magnet:?xt=broken\"}"));
        check(!bad.getBoolean("ok"),"非法磁力链接被接受");
    }
    private static void verifyMagnet(LoopbackMedia http)throws Exception {
        String url=http.url("/announce");
        byte[] digest=java.security.MessageDigest.getInstance("SHA-1").digest(http.seed.info);
        StringBuilder hash=new StringBuilder();
        for(byte b:digest)hash.append(String.format(java.util.Locale.ROOT,"%02x",b&255));
        JSONObject task=(JSONObject)call("bt_task_add","source",
            "magnet:?xt=urn:btih:"+hash+"&tr="+android.net.Uri.encode(url));
        File file=awaitFile(task.getString("id"));
        check(Arrays.equals(Files.readAllBytes(file.toPath()),http.seed.content),"磁力任务文件内容错误");
        check(http.seed.metadataReplies>0&&http.seed.blockReplies>0,"未通过 peer 获取磁力元数据和内容");
        call("task_remove","id",task.getString("id"),"deleteFiles",true);
    }
    private static void verifySystemProxy(LoopbackMedia http) throws Exception {
        java.net.ProxySelector original=java.net.ProxySelector.getDefault();
        java.net.URI endpoint=java.net.URI.create(http.url("/"));
        java.net.Proxy local=new java.net.Proxy(java.net.Proxy.Type.HTTP,
            new java.net.InetSocketAddress("127.0.0.1",endpoint.getPort()));
        java.net.ProxySelector.setDefault(new java.net.ProxySelector(){
            @Override public java.util.List<java.net.Proxy> select(java.net.URI uri){
                return java.util.Collections.singletonList("proxy-fixture.invalid".equals(uri.getHost())?
                    local:java.net.Proxy.NO_PROXY);
            }
            @Override public void connectFailed(java.net.URI uri,java.net.SocketAddress addr,IOException error){}
        });
        try{
            JSONObject proxied=(JSONObject)call("task_add","url","http://proxy-fixture.invalid/file",
                "filename","代理下载.bin","headers",new JSONObject().put("Authorization","Bearer test-only"));
            File saved=awaitFile(proxied.getString("id"));
            check(Arrays.equals(Files.readAllBytes(saved.toPath()),LoopbackMedia.FILE),"系统代理下载失败");
            call("task_remove","id",proxied.getString("id"),"deleteFiles",true);
        }finally{java.net.ProxySelector.setDefault(original);}
    }
    static File awaitFile(String id) throws Exception {
        return awaitFile(id,60_000);
    }
    static File awaitFile(String id,long timeoutMillis) throws Exception {
        long deadline=android.os.SystemClock.elapsedRealtime()+timeoutMillis;
        String status="unavailable";
        while(android.os.SystemClock.elapsedRealtime()<deadline) {
            JSONArray tasks=(JSONArray)call("tasks_list");
            for(int i=0;i<tasks.length();i++){
                JSONObject item=tasks.getJSONObject(i);
                if(!id.equals(item.getString("id"))) continue;
                status=item.getString("status")+" "+item.optLong("downloaded_bytes")+"/"+item.optLong("total_bytes");
                if("completed".equals(item.getString("status"))) return new File((String)call("task_file_path","id",id));
                if("failed".equals(item.getString("status")) || "remote-changed".equals(item.getString("status")))
                    throw new AssertionError(item.optString("error",status));
            }
            call("events","timeoutMs",400);
        }
        throw new AssertionError("等待下载超时："+status);
    }
    static Object call(String command,Object... pairs)throws Exception {
        return NativeEngine.run(command,NativeEngine.args(pairs));
    }
    static void check(boolean ok,String message){if(!ok)throw new AssertionError(message);}
}
