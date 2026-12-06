package app.maobu.fetch;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

/** Keeps verified Telegram asset addresses in the native layer until the user adds them. */
final class TelegramDownloads {
    private static final int MAX_SESSIONS = 8;
    private static final int MAX_ATTACHMENTS = 500;
    private final MainActivity activity;
    private final LinkedHashMap<String, Review> reviews = new LinkedHashMap<>();

    TelegramDownloads(MainActivity activity) { this.activity = activity; }

    private static final class Review {
        final List<JSONObject> files = new ArrayList<>();
        final List<String> official = new ArrayList<>();
        final Set<Integer> added = new HashSet<>();
    }

    void scan(int reply, JSONObject args) {
        try {
            JSONObject normalized = normalizeScanArgs(args);
            JSONObject result = (JSONObject)NativeEngine.run("telegram_scan",normalized);
            Review review = new Review();
            JSONArray projected = new JSONArray();
            JSONArray posts = result.getJSONArray("posts");
            for (int i = 0; i < posts.length(); i++) projected.put(project(posts.getJSONObject(i),review));
            JSONObject view = NativeEngine.args("key",remember(review),"posts",projected,
                    "truncated",result.optBoolean("truncated"));
            if (!result.isNull("next_before")) view.put("next_before",result.getLong("next_before"));
            if (!result.isNull("error")) view.put("error",readable(result.optString("error")));
            activity.done(reply,view);
        } catch (Exception failure) {
            activity.fail(reply,readable(failure.getMessage()));
        }
    }

    private static JSONObject normalizeScanArgs(JSONObject args) throws Exception {
        JSONObject copy = new JSONObject(args.toString());
        if (copy.has("scope_url") && !copy.isNull("scope_url")) {
            copy.put("scope_url", TelegramPosts.normalize(copy.optString("scope_url")));
        }
        JSONArray urls = copy.optJSONArray("urls");
        if (urls != null) {
            JSONArray clean = new JSONArray();
            for (int i = 0; i < urls.length(); i++) {
                String value = TelegramPosts.normalize(urls.optString(i));
                if (!value.isEmpty()) clean.put(value);
            }
            copy.put("urls", clean);
        }
        return copy;
    }

    private static JSONObject project(JSONObject post, Review review) throws Exception {
        JSONArray choices = new JSONArray();
        JSONArray attachments = post.getJSONArray("attachments");
        for (int i = 0; i < attachments.length(); i++) {
            if (review.files.size() >= MAX_ATTACHMENTS) throw new Exception("本次附件过多，请分批添加");
            JSONObject file = attachments.getJSONObject(i);
            JSONObject row = NativeEngine.args("id",review.files.size(),"kind",file.getString("kind"),
                    "filename",file.getString("filename"));
            if (file.has("bytes") && !file.isNull("bytes")) row.put("bytes",file.getLong("bytes"));
            choices.put(row);
            file.put("naming_page", post.optString("official_url"));
            review.files.add(file);
        }
        String official = post.optString("official_url", "");
        boolean canOpen = TelegramPosts.isMessage(official) || TelegramPosts.isChannel(official);
        JSONObject row = NativeEngine.args("id",review.official.size(),"url",post.getString("url"),
                "title",post.getString("title"),"date",post.isNull("date") ? "" : post.optString("date"),"attachments",choices,
                "canOpen",canOpen);
        review.official.add(canOpen ? official : "");
        if (post.has("error") && !post.isNull("error")) row.put("error",readable(post.optString("error")));
        return row;
    }

    void add(int reply, JSONObject args) {
        try {
            Review review = find(args.getString("key"));
            Set<Integer> selected = fileIds(args.getJSONArray("ids"),review.files.size());
            JSONObject options = checkedOptions(args.optJSONObject("options"),selected.size());
            JSONArray remaining = new JSONArray();
            int added = 0;
            if (options.optLong("scheduled_at") <= System.currentTimeMillis()) activity.runOnUiThread(activity::startTransfer);
            for (int id : selected) {
                if (review.added.contains(id)) continue;
                try {
                    JSONObject file = review.files.get(id);
                    MobileCommands.add(activity,buildTask(file,options));
                    review.added.add(id);
                    added++;
                } catch (Exception failure) {
                    remaining.put(id);
                }
            }
            activity.done(reply,NativeEngine.args("added",added,"remaining",remaining));
        } catch (Exception failure) {
            activity.fail(reply,readable(failure.getMessage()));
        }
    }

    static JSONObject buildTask(JSONObject file, JSONObject options) throws Exception {
        String filename = file.getString("filename");
        JSONObject download = MobileCommands.mediaTask(options,file.getString("url"),filename,
                "http",new JSONObject());
        String page = file.optString("naming_page");
        if (TelegramPosts.isMessage(page) && java.util.Arrays.asList("video", "audio", "image").contains(file.optString("kind"))) {
            MediaNaming.attach(download, options, page, MediaNaming.stem(filename), null);
        }
        return download.put("source",TelegramPosts.SOURCE);
    }

    private static JSONObject checkedOptions(JSONObject source, int count) throws Exception {
        JSONObject options = new JSONObject();
        if (source == null) return options;
        if (count > 1 && (!source.optString("filename").isEmpty() || !source.optString("expected_checksum").isEmpty()))
            throw new Exception("批量下载时请清空自定义文件名和 SHA-256");
        for (String field : new String[]{"filename","expected_checksum","connections","scheduled_at","per_task_speed_limit"}) {
            if (source.has(field)) options.put(field,source.get(field));
        }
        return options;
    }

    private static Set<Integer> fileIds(JSONArray input, int size) throws Exception {
        if (input.length() == 0 || input.length() > size) throw new Exception("请选择要下载的 Telegram 附件");
        Set<Integer> selected = new LinkedHashSet<>();
        for (int i = 0; i < input.length(); i++) {
            int id = input.getInt(i);
            if (id < 0 || id >= size) throw new Exception("附件选项已失效，请重新读取消息");
            selected.add(id);
        }
        return selected;
    }

    void open(int reply, JSONObject args) {
        try {
            Review review = find(args.getString("key"));
            int row = args.getInt("post");
            if (row < 0 || row >= review.official.size()) throw new Exception("Telegram 原消息已变更，请重新读取");
            String target = review.official.get(row);
            if (!activity.telegramImports.openOfficial(target))
                throw new Exception("无法打开 Telegram，请确认手机已安装 Telegram（或 Telegram X / Nekogram）或系统浏览器");
            activity.done(reply,NativeEngine.args("message",TelegramPosts.isMessage(target) ? target : null));
        } catch (Exception failure) {
            activity.fail(reply,readable(failure.getMessage()));
        }
    }

    void openWeb(int reply, JSONObject args) {
        try {
            String target = args.optString("url", "").trim();
            if (target.isEmpty() && args.has("key") && args.has("post")) {
                Review review = find(args.getString("key"));
                int row = args.getInt("post");
                if (row < 0 || row >= review.official.size()) throw new Exception("Telegram 原消息已变更，请重新读取");
                target = review.official.get(row);
            }
            target = TelegramPosts.normalize(target);
            if (!TelegramPosts.isMessage(target) && !TelegramPosts.isChannel(target)) {
                throw new Exception("请先输入有效的 Telegram 消息或频道链接");
            }
            String finalTarget = target;
            TelegramWebAuthorizer.open(activity, finalTarget, (saved, filename) -> {
                try {
                    activity.done(reply, NativeEngine.args("saved", saved, "filename", filename));
                } catch (Exception e) {
                    activity.fail(reply, "无法返回 Telegram 网页授权结果");
                }
            });
        } catch (Exception failure) {
            activity.fail(reply, readable(failure.getMessage()));
        }
    }

    private synchronized String remember(Review review) {
        while (reviews.size() >= MAX_SESSIONS) reviews.remove(reviews.keySet().iterator().next());
        String key = UUID.randomUUID().toString();
        reviews.put(key,review);
        return key;
    }

    private synchronized Review find(String key) throws Exception {
        Review review = reviews.get(key);
        if (review == null) throw new Exception("Telegram 结果已失效，请重新读取消息");
        return review;
    }

    private static String readable(String reason) {
        if (reason == null || reason.trim().isEmpty()) return "无法读取 Telegram 公开消息，请检查网络或打开原消息";
        return reason.replaceFirst("^MEDIA_[A-Z_]+:\\s*", "");
    }
}
