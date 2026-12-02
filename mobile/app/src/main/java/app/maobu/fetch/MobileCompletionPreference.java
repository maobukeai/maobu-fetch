package app.maobu.fetch;

import android.content.SharedPreferences;
import java.io.IOException;
import org.json.JSONObject;

final class MobileCompletionPreference {
    static final String KEY = "default_completion_action";

    private MobileCompletionPreference() {}

    static String normalize(String action) {
        return "open".equals(action) || "export".equals(action) ? action : "none";
    }

    static boolean supported(String action) {
        return "none".equals(action) || "open".equals(action) || "export".equals(action);
    }

    static String read(SharedPreferences preferences) {
        return normalize(preferences.getString(KEY, "none"));
    }

    static void patch(SharedPreferences.Editor editor, JSONObject fields) throws IOException {
        if (!fields.has(KEY)) return;
        String value = fields.optString(KEY);
        if (!supported(value)) throw new IOException("不支持此默认完成动作");
        editor.putString(KEY, value);
    }
}
