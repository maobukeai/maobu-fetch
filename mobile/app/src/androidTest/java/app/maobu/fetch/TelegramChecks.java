package app.maobu.fetch;

import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.os.Bundle;
import app.maobu.fetch.media.PlatformMedia;
import java.io.File;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/** Checks the installed Telegram JNI parser and, when explicitly selected, its public CDN download. */
final class TelegramChecks {
    private static final String SAMPLE = "https://t.me/TelegramTips/298";
    private static final String PRIVATE_FORUM = "https://t.me/c/123456/7/9?thread=7&t=5";
    private static final String COMMENT = SAMPLE + "?comment=1234&t=5";
    private static final String SHA256 = "f7b65f58ad5ad47a07ab3645ce1340833623998725b25428fb9afe514c084cf1";
    private static final String GROUP_PHOTO = "https://t.me/PublicTestGroup/13945135";
    private static final String GROUP_ALBUM = "https://t.me/tgbetachat/2283835";
    private static final String AUDIO = "https://t.me/X_IAS/5666";
    private static final String DOCUMENT = "https://t.me/tdlibchat/28688";
    private static final Map<Long,String> PUBLIC_HASHES = Map.of(
            1512423L,SHA256,
            60549L,"d7f0daa67df6f2a29cd024e7079c71b7fd121376ff42bf78d73adaff4d1effa0",
            3885444L,"9f64f01a2ad67dc4219bd53b716c1dc0337bc5949ca2498d71ff7fa78f473529",
            4933L,"be8c703982cf4029ee0ca6e363d49fc86f2eea231f6f008c5107425a6756c9e1",
            5428L,"7395ae655568254ef706a6ca2964fdcdd77cbf246ab8ed9d646f6938f799b516",
            1807192L,"5efbd818536afc287972c04845c9cc3b9bf0407c7cb3b5a4bd608e2075306030");

    static void verify(Bundle options, Bundle result) throws Exception {
        verifyLinks();
        for (String link : new String[]{PRIVATE_FORUM,COMMENT}) {
            JSONObject gated = (JSONObject)EngineSmokeRunner.call("telegram_inspect", "url", link);
            EngineSmokeRunner.check(gated.optBoolean("requiresAccess") && !gated.has("formats"), "私有话题或评论跳过了授权提示");
            EngineSmokeRunner.check(link.equals(TelegramPosts.originalMessageIntent(link).getDataString()), "打开 Telegram 时消息链接发生变化");
        }
        result.putString("links", "Validated public post, private forum and exact Telegram hosts");
        if (!"yes".equals(options.getString("online"))) return;

        JSONObject parsed = (JSONObject)EngineSmokeRunner.call("telegram_inspect", "url", SAMPLE);
        EngineSmokeRunner.check(!parsed.optBoolean("requiresAccess"), "公开的 Telegram 官方示例需要权限");
        PlatformMedia.Result media = TelegramPosts.result(parsed);
        EngineSmokeRunner.check(media.anonymous && media.formats.size() == 1, "公开示例应只显示公开 MP4");
        PlatformMedia.Format publicVideo = media.formats.get(0);
        EngineSmokeRunner.check("公开 MP4".equals(publicVideo.label), "应用显示了未经 Telegram 确认的画质");
        JSONObject task = PlatformDownloads.buildTask(media, publicVideo,
                NativeEngine.args("filename", "telegram-public.mp4", "expected_checksum", SHA256), "MaobuFetch/Android");
        JSONObject headers = task.getJSONObject("headers");
        EngineSmokeRunner.check(!headers.has("Cookie") && !headers.has("Authorization") &&
                "telegram".equals(task.optString("source")), "Telegram 公开下载未保持匿名和来源标记");
        JSONObject submitted = (JSONObject)NativeEngine.run("task_add", task);
        String id = submitted.getString("id");
        try {
            File file = EngineSmokeRunner.awaitFile(id);
            String hash = PublicPostChecks.digest(file);
            EngineSmokeRunner.check(SHA256.equals(hash), "Telegram 成品与公开源文件指纹不一致");
            verifyVideo(file);
            result.putLong("bytes", file.length());
            result.putString("sha256", hash);
            result.putString("selection", publicVideo.label);
        } finally { EngineSmokeRunner.call("task_remove", "id", id, "deleteFiles", true); }
    }

    static void verifyBatch(Bundle options, Bundle report) throws Exception {
        JSONArray privateLinks = new JSONArray().put(PRIVATE_FORUM).put(COMMENT);
        JSONArray blocked = scan(privateLinks).getJSONArray("posts");
        EngineSmokeRunner.check(blocked.length() == 2, "应逐条返回受限 Telegram 消息");
        for (int i = 0; i < blocked.length(); i++) {
            JSONObject post = blocked.getJSONObject(i);
            String official = post.getString("official_url");
            EngineSmokeRunner.check(post.getJSONArray("attachments").length() == 0 && !post.optString("error").isEmpty()
                    && privateLinks.getString(i).equals(official), "受限 Telegram 消息未保留官方入口");
            EngineSmokeRunner.check(official.equals(TelegramPosts.originalMessageIntent(official).getDataString()), "打开目标发生变化");
        }
        EngineSmokeRunner.check(TelegramPosts.isChannel("https://t.me/TelegramTips"), "Telegram 频道官方入口未识别");
        if (!"yes".equals(options.getString("online"))) return;

        boolean standard = options.getString("url1", "").isEmpty();
        JSONArray links = standard ? new JSONArray().put(SAMPLE).put(GROUP_PHOTO).put(GROUP_ALBUM).put(AUDIO)
                : new JSONArray().put(options.getString("url1"));
        for (String key : new String[]{"url2", "url3", "url4"}) {
            String link = options.getString(key, "");
            if (!standard && !link.isEmpty()) links.put(link);
        }
        JSONArray posts = scan(links).getJSONArray("posts");
        EngineSmokeRunner.check(posts.length() == links.length(), "Telegram 批量查询未逐条返回结果");
        Set<String> kinds = new LinkedHashSet<>();
        int count = 0, largestSet = 0;
        for (int i = 0; i < posts.length(); i++) {
            JSONObject post = posts.getJSONObject(i);
            JSONArray attachments = post.getJSONArray("attachments");
            EngineSmokeRunner.check(attachments.length() > 0, "公开 Telegram 样本未返回可下载附件");
            largestSet = Math.max(largestSet,attachments.length());
            for (int j = 0; j < attachments.length(); j++) {
                JSONObject file = attachments.getJSONObject(j);
                String kind = file.getString("kind");
                report.putString("file_" + count++, verifyDownloadedAttachment(file,standard));
                kinds.add(kind);
            }
        }
        for (String kind : options.getString("expected_kinds", standard ? "video,image,audio" : "").split(",")) {
            EngineSmokeRunner.check(kind.isEmpty() || kinds.contains(kind), "公开 Telegram 样本没有预期的 " + kind);
        }
        EngineSmokeRunner.check(largestSet >= Integer.parseInt(options.getString("min_album", standard ? "3" : "1")), "Telegram 相册未完整列出");
        report.putInt("attachments",count);
        report.putString("attachment_kinds",String.join(",",kinds));
        if (standard) {
            JSONObject document = scan(new JSONArray().put(DOCUMENT)).getJSONArray("posts").getJSONObject(0);
            String docError = document.optString("error");
            EngineSmokeRunner.check(document.getJSONArray("attachments").length() == 0
                    && DOCUMENT.equals(document.optString("official_url"))
                    && (docError.contains("tdlib.zip") || docError.contains("文件名")),
                    "只公开文件名的 Telegram 文档未保留官方入口：" + docError);
            report.putBoolean("document_official_handoff",true);
        }
        String scope = options.getString("scope_url", standard ? "https://t.me/TelegramTips/314" : "");
        if (!scope.isEmpty()) {
            JSONObject history = (JSONObject)EngineSmokeRunner.call("telegram_scan", "scope_url", scope,
                    "date_from",options.getString("date_from","2021-09-23"),"date_to",options.getString("date_to","2021-09-23"),"utc_offset_minutes",0);
            JSONArray dated = history.getJSONArray("posts");
            EngineSmokeRunner.check(dated.length() > 0, "Telegram 公开历史日期范围没有命中消息");
            if (standard) {
                boolean includesSample = false;
                for (int i = 0; i < dated.length(); i++) includesSample |= SAMPLE.equals(dated.getJSONObject(i).getString("url"));
                EngineSmokeRunner.check(includesSample,"Telegram 日期查询遗漏了已知消息");
            }
            report.putInt("dated_messages",dated.length());
        }
    }

    private static JSONObject scan(JSONArray urls) throws Exception {
        return (JSONObject)EngineSmokeRunner.call("telegram_scan", "urls", urls);
    }

    private static String verifyDownloadedAttachment(JSONObject file, boolean standard) throws Exception {
        JSONObject task = TelegramDownloads.buildTask(file,new JSONObject());
        JSONObject headers = task.getJSONObject("headers");
        EngineSmokeRunner.check("telegram".equals(task.optString("source")) && !headers.has("Cookie")
                && !headers.has("Authorization"), "Telegram 附件下载没有保持匿名或丢失来源标记");
        String id = ((JSONObject)NativeEngine.run("task_add",task)).getString("id");
        try {
            File installed = EngineSmokeRunner.awaitFile(id);
            long expected = file.optLong("bytes");
            EngineSmokeRunner.check(installed.length() > 0 && (expected <= 0 || installed.length() == expected),
                    "Telegram 附件长度与公开源不一致");
            String kind = file.getString("kind");
            if ("video".equals(kind) && installed.getName().endsWith(".mp4")) verifyVideo(installed);
            if ("image".equals(kind)) {
                android.graphics.BitmapFactory.Options bounds = new android.graphics.BitmapFactory.Options();
                bounds.inJustDecodeBounds = true;
                android.graphics.BitmapFactory.decodeFile(installed.getAbsolutePath(),bounds);
                EngineSmokeRunner.check(bounds.outWidth > 0 && bounds.outHeight > 0, "Telegram 附件不是可读取的图片");
            }
            String hash = PublicPostChecks.digest(installed);
            if (standard) EngineSmokeRunner.check(hash.equals(PUBLIC_HASHES.get(installed.length())),"Telegram 附件 SHA-256 与公开样本不一致");
            return kind + " " + installed.length() + " " + hash;
        } finally { EngineSmokeRunner.call("task_remove", "id", id, "deleteFiles", true); }
    }

    private static void verifyLinks() {
        for (String link : new String[]{SAMPLE,"https://t.me/s/TelegramTips/298","https://telegram.me/TelegramTips/298",
                "http://t.me/TelegramTips/298","t.me/TelegramTips/298",
                "https://telegram.dog/PublicGroup/3/10?thread=3&t=5",PRIVATE_FORUM,COMMENT}) {
            EngineSmokeRunner.check(TelegramPosts.isMessage(link), "Telegram 消息链接未识别：" + link);
        }
        EngineSmokeRunner.check("tg://resolve?domain=TelegramTips&post=298".equals(
                TelegramPosts.tgSchemeIntent(SAMPLE).getDataString()), "公开消息 tg:// 深链构造异常");
        EngineSmokeRunner.check("tg://privatepost?channel=123456&thread=7&post=9&t=5".equals(
                TelegramPosts.tgSchemeIntent(PRIVATE_FORUM).getDataString()), "私有话题 tg:// 深链构造异常");
        EngineSmokeRunner.check("tg://resolve?domain=TelegramTips".equals(
                TelegramPosts.tgSchemeIntent("https://t.me/TelegramTips").getDataString()), "频道主页 tg:// 深链构造异常");
        for (String link : new String[]{"https://t.me/TelegramTips","https://t.me/+notAMessage",
                "https://t.me:444/TelegramTips/298","https://name@t.me/TelegramTips/298","https://t.me/login/2478",
                "https://t.me.example.org/TelegramTips/298","https://t.me/TelegramTips/298%2F9",
                "https://t.me/TelegramTips/2147483648","https://t.me/c/9223372036854775808/1"}) {
            EngineSmokeRunner.check(!TelegramPosts.isMessage(link), "非 Telegram 消息 URL 被接受：" + link);
        }
    }

    private static void verifyVideo(File file) throws Exception {
        MediaExtractor extractor = new MediaExtractor();
        try {
            extractor.setDataSource(file.getAbsolutePath());
            for (int i = 0; i < extractor.getTrackCount(); i++) {
                String type = extractor.getTrackFormat(i).getString(MediaFormat.KEY_MIME);
                if (type != null && type.startsWith("video/")) return;
            }
            throw new AssertionError("已保存的 Telegram 视频没有可用视频轨");
        } finally { extractor.release(); }
    }
}
