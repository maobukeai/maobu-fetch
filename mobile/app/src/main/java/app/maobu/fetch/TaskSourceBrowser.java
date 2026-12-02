package app.maobu.fetch;

import android.content.Intent;
import android.net.Uri;

/** Opens a stored task URL in the system handler without forwarding any request headers. */
final class TaskSourceBrowser {
    private TaskSourceBrowser() {}

    static void open(MainActivity activity, int replyId, String taskId) throws Exception {
        Intent intent = intentForTask(taskId);
        activity.runOnUiThread(() -> {
            try {
                activity.startActivity(intent);
                activity.done(replyId, true);
            } catch (RuntimeException unavailable) {
                activity.fail(replyId, "没有可用的浏览器，请安装或启用浏览器后重试");
            }
        });
    }

    static Intent intentForTask(String taskId) throws Exception {
        String url = (String) NativeEngine.run("task_source_url", NativeEngine.args("id", taskId));
        return new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE);
    }
}
