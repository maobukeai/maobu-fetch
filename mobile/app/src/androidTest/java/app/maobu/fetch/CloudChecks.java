package app.maobu.fetch;

import android.content.Context;
import android.os.Bundle;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.UUID;
import java.util.concurrent.*;

/** Opt-in online compatibility check. No accounts or saved browser sessions are required. */
final class CloudChecks {
    private static final String[][] SHARES = {
        {"pikpak","https://mypikpak.com/s/VOxGdQB3fVNO32sq_I3o2Wkmo2"},
        {"quark","https://pan.quark.cn/s/e6081a88d463"},
        {"lanzou","https://hiroi-sora.lanzoul.com/s/umi-ocr"},
        {"pan123","https://www.123pan.com/s/4neA-a9uUH"},
        {"baidupan","https://pan.baidu.com/s/1fWMRzym_jh075OCX0D8y8A"},
        // Public download mirror and access code published in ZenFile's project README.
        {"baidupan","https://pan.baidu.com/s/1kYSfzTriRXwQPRL_c5Awig?pwd=xg94","baidupan_zenfile"}
    };
    private static final String[][] OTHER_PUBLIC_SHARES = {
        {"pan123","https://1820255615.share.123pan.cn/123pan/WrRojv-JHpnA?pwd=hBR2","pan123_zenfile"},
        {"lanzou","https://www.lanzouq.com/iGNHA6th9cd","lanzou_author_sample"},
    };

    static void verifyCookieScope() {
        android.webkit.CookieManager jar = android.webkit.CookieManager.getInstance();
        String name = "maobu_test_" + UUID.randomUUID().toString().replace("-", "");
        String target = "https://www.123684.com/api/share/download/info";
        String source = "https://www.123pan.com/s/test";
        String alias = "https://www.123865.com/s/test";
        String path = "; Path=/api/share/download; Secure";
        try {
            jar.setCookie(target, name + "=source" + path);
            jar.setCookie(alias, name + "=alias; Path=/; Secure");
            String matched = DriveCookies.forShare("pan123", source);
            EngineSmokeRunner.check(matched != null && matched.contains(name + "=source"), "123 网盘 API 登录态作用域错误");
            String aliasMatched = DriveCookies.forShare("pan123", alias);
            EngineSmokeRunner.check(aliasMatched != null && aliasMatched.contains(name + "=source") && !aliasMatched.contains(name + "=alias"),
                    "123 云盘别名错误读取了分享页 Cookie");
            EngineSmokeRunner.check(DriveCookies.forShare("pan123","https://123pan.com.example.invalid/s/id") == null,
                    "第三方地址不能触发网盘凭证读取");
            EngineSmokeRunner.check(DriveCookies.forShare("pan123","https://123865.com.example.invalid/s/id") == null,
                    "伪造 123 云盘分享域触发了凭证读取");
            EngineSmokeRunner.check(DriveCookies.forShare("pan123","http://www.123pan.com/s/id") == null,
                    "HTTP 分享不能触发凭证读取");
            EngineSmokeRunner.check("test".equals(DriveCookies.pan123PassCode(alias + "?SharePwd=test#metadata")) &&
                    "mix1".equals(DriveCookies.pan123PassCode("https://www.123685.com/s/id?sharepwd=mix1")) &&
                    "up22".equals(DriveCookies.pan123PassCode("https://www.123912.com/s/id?PWD=up22")) &&
                    "lo33".equals(DriveCookies.pan123PassCode("https://www.123592.com/s/id?pwd=lo33")) &&
                    "".equals(DriveCookies.pan123PassCode("https://www.123865.com.example.invalid/s/id?pwd=foreign")),
                    "123 云盘只接受官方 HTTPS 分享附带的提取码");
            EngineSmokeRunner.check(DriveCookies.forShare("pan123", "https://www.123685.com/s/id") != null
                    && DriveCookies.forShare("pan123", "https://www.123912.com/s/id") != null
                    && DriveCookies.forShare("pan123", "https://www.123592.com/s/id") != null,
                    "123 云盘新增官方分享域未命中登录态作用域");
            EngineSmokeRunner.check(DriveCookies.isLanzouShare("https://www.ilanzou.com/s/demo")
                    && DriveCookies.isLanzouShare("https://wwx.lanzouq.cn/i123")
                    && DriveCookies.isLanzouShare("https://wwx.lanzoq.net/i123")
                    && !DriveCookies.isLanzouShare("https://lanzou.com.example.invalid/i123"),
                    "蓝奏云官方镜像域校验异常");
        } finally {
            jar.setCookie(target, name + "=; Max-Age=0" + path);
            jar.setCookie(alias, name + "=; Max-Age=0; Path=/; Secure");
        }
        verifyQuarkEndpointCookies(jar, name);
    }

    private static void verifyQuarkEndpointCookies(android.webkit.CookieManager jar, String name) {
        String pc = "https://drive-pc.quark.cn";
        String download = "/1/clouddrive/file/download";
        String base = "; Path=/; Secure";
        String scope = "; Path=/1/clouddrive/file; Secure";
        try {
            jar.setCookie(pc + "/", name + "=root" + base);
            jar.setCookie(pc + download, name + "=pc" + scope);
            String snapshot = DriveCookies.forShare("quark", "https://drive.quark.cn/s/synthetic");
            EngineSmokeRunner.check(snapshot != null && snapshot.contains("drive-pc.quark.cn\tFALSE\t" + download + "\tTRUE\t0\t" + name + "\tpc"),
                    "夸克下载 API 的路径凭证未保留");
            EngineSmokeRunner.check(snapshot.contains("drive-pc.quark.cn\tFALSE\t/\tTRUE\t0\t" + name + "\troot"),
                    "需要保留已有的同源根凭证");
            EngineSmokeRunner.check(!snapshot.contains(download + "\tTRUE\t0\t" + name + "\troot"),
                    "根 Cookie 不应在同一请求中被重复发送");
            EngineSmokeRunner.check(DriveCookies.forShare("quark", "https://drive.quark.cn.example.invalid/s/synthetic") == null,
                    "非官方域不能读取夸克凭证");
        } finally {
            jar.setCookie(pc + download, name + "=; Max-Age=0" + scope);
            jar.setCookie(pc + "/", name + "=; Max-Age=0" + base);
        }
    }

    static void verifySponsoredPan123(Context context, Bundle report) throws Exception {
        // The maintainer offers this guest share at https://www.v2ex.com/t/1249785.
        String share = "https://1813680010.share.123pan.cn/123pan/gvvlVv-EkKS3";
        String originalName = "app-full-withAccessibility-armeabi-v7a-release.apk";
        String expected = "d1f65f5db26515d444b21c38862b3659e610dda52075c328bbfacc2dd13cc79a";
        String cookies = DriveCookies.forShare("pan123", share);
        EngineSmokeRunner.check(cookies == null || cookies.isEmpty(), "测试需要无 123 云盘登录态的 debug 应用");
        CloudShares client = new CloudShares(context);
        JSONObject info = client.inspect(NativeEngine.args("provider", "pan123", "url", share));
        JSONArray files = info.getJSONArray("files");
        for (int i = 0; i < files.length(); i++) {
            JSONObject file = files.getJSONObject(i);
            if (!originalName.equals(file.getString("name"))) continue;
            long size = file.getLong("size");
            EngineSmokeRunner.check(size == 7_343_375, "分享文件长度与公开发布样本不一致");
            String localName = "pan123-original-fixture.bin";
            client.add(NativeEngine.args("key", info.getString("key"), "index", file.getInt("index"),
                    "options", NativeEngine.args("filename", localName, "expected_checksum", expected)));
            JSONArray tasks = (JSONArray) EngineSmokeRunner.call("tasks_list");
            for (int j = 0; j < tasks.length(); j++) {
                JSONObject task = tasks.getJSONObject(j);
                if (!localName.equals(task.getString("file_name"))) continue;
                String id = task.getString("id");
                try {
                    File output = EngineSmokeRunner.awaitFile(id);
                    String hash = PublicPostChecks.digest(output);
                    EngineSmokeRunner.check(output.length() == size && expected.equals(hash),
                            "游客下载成品与 GitHub v0.3.1 官方发布资产不一致");
                    report.putInt("listedFiles", files.length());
                    report.putLong("bytes", size);
                    report.putString("sha256", hash);
                    report.putString("result", "123 Cloud publisher-sponsored guest download verified");
                    return;
                } finally { EngineSmokeRunner.call("task_remove", "id", id, "deleteFiles", true); }
            }
            throw new AssertionError("下载任务未进入队列");
        }
        throw new AssertionError("发布者公开分享未返回指定文件");
    }

    static void run(Context ctx, Bundle options, Bundle report) throws Exception {
        File root = new File(ctx.getCacheDir(), "drive-check-" + UUID.randomUUID());
        NativeEngine.initTrust(ctx);
        NativeEngine.run("init",NativeEngine.args("dataDir",root.getPath(),"downloadDir",new File(root,"files").getPath()));
        String proxy = options.getString("proxyUrl", "");
        if (!proxy.isEmpty()) NativeEngine.run("settings_save",
                NativeEngine.args("proxy_mode","manual","proxy_url",proxy));
        String[][] shares = "other".equals(options.getString("samples")) ? OTHER_PUBLIC_SHARES : SHARES;
        ExecutorService probes = Executors.newFixedThreadPool(shares.length);
        try {
            java.util.List<Future<String>> results = new java.util.ArrayList<>();
            for (String[] sample : shares) results.add(probes.submit(() -> inspect(ctx,sample)));
            for(int i=0;i<results.size();i++) {
                String name = shares[i].length > 2 ? shares[i][2] : shares[i][0];
                try { report.putString(name, results.get(i).get(95, TimeUnit.SECONDS)); }
                catch (TimeoutException timeout) { report.putString(name, "Provider timed out"); }
            }
        } finally { probes.shutdownNow(); NativeEngine.run("shutdown",new JSONObject()); }
    }

    private static String inspect(Context ctx, String[] sample) {
        int count = 0;
        try {
            CloudShares client = new CloudShares(ctx);
            JSONObject info = client.inspect(NativeEngine.args("url",sample[1],"provider",sample[0]));
            JSONArray files = info.getJSONArray("files"); count = files.length();
            JSONObject smallest = null;
            for (int i=0;i<count;i++) {
                JSONObject row=files.getJSONObject(i);
                if(row.optLong("size")>0 && (smallest==null || row.getLong("size")<smallest.getLong("size"))) smallest=row;
            }
            if(smallest == null || smallest.getLong("size")>8*1024*1024) return count+" files listed; no small sample selected";
            String filename = sample[0]+"-fixture.bin";
            client.add(NativeEngine.args("key",info.getString("key"),"index",smallest.getInt("index"),"options",NativeEngine.args("filename",filename)));
            long limit = System.currentTimeMillis()+25000;
            while(System.currentTimeMillis()<limit) {
                JSONArray tasks=(JSONArray)NativeEngine.run("tasks_list",new JSONObject());
                for(int i=0;i<tasks.length();i++){
                    JSONObject task=tasks.getJSONObject(i);
                    if(!filename.equals(task.optString("file_name"))) continue;
                    if("failed".equals(task.optString("status"))) throw new Exception(task.optString("error"));
                    if(!"completed".equals(task.optString("status"))) continue;
                    String path=(String) NativeEngine.run("task_file_path",NativeEngine.args("id",task.getString("id")));
                    byte[] bytes=Files.readAllBytes(new File(path).toPath());
                    if(bytes.length==0 || bytes.length!=task.getLong("total_bytes")) throw new Exception("文件长度不一致");
                    if(!sample[0].equals("lanzou") && bytes.length!=smallest.getLong("size")) throw new Exception("分享大小不一致");
                    String prefix=new String(bytes,0,Math.min(96,bytes.length),java.nio.charset.StandardCharsets.US_ASCII).trim().toLowerCase(java.util.Locale.ROOT);
                    if(prefix.startsWith("<!doctype html")||prefix.startsWith("<html")) throw new Exception("服务返回了 HTML 中间页");
                    StringBuilder hex=new StringBuilder();
                    for(byte b:MessageDigest.getInstance("SHA-256").digest(bytes))hex.append(String.format(java.util.Locale.ROOT,"%02x",b));
                    return count+" files listed; downloaded "+bytes.length+" B; SHA-256 "+hex;
                }
                Thread.sleep(400);
            }
            return count+" files listed; transfer did not complete within the sample window";
        } catch(Exception e) {
            String error=String.valueOf(e.getMessage()).replaceAll("https?://\\S+", "[link]");
            return (count>0?count+" files listed; ":"List unavailable; ")+error.substring(0,Math.min(140,error.length()));
        }
    }
}
