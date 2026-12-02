package app.maobu.fetch;

import java.util.ArrayDeque;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Retains an ordered, bounded prefix of handoffs until the WebView bootstraps. */
final class PendingIncoming {
    private static final int MAX_ENTRIES = 16;
    private static final int MAX_JSON_CHARS = 196_608;
    private static final String OVERFLOW = "启动时收到过多分享。已保留较早的项目，请在应用打开后重新分享其余项目。";
    private final ArrayDeque<JSONObject> pending = new ArrayDeque<>();
    private int chars;
    private boolean overflow;

    void add(JSONObject entry) {
        if (overflow) return;
        int length = entry.toString().length();
        if (pending.size() >= MAX_ENTRIES || length > MAX_JSON_CHARS - chars) {
            overflow = true;
            return;
        }
        pending.addLast(entry);
        chars += length;
    }

    JSONObject first() throws JSONException {
        return pending.isEmpty() && overflow ? NativeEngine.args("error", OVERFLOW) : pending.peekFirst();
    }

    JSONArray afterFirst() throws JSONException {
        JSONArray tail = new JSONArray();
        boolean first = true;
        for (JSONObject entry : pending) {
            if (first) first = false;
            else tail.put(entry);
        }
        if (overflow && !pending.isEmpty()) tail.put(NativeEngine.args("error", OVERFLOW));
        return tail;
    }

    JSONObject restorable() {
        for (JSONObject entry : pending) {
            if (entry.has("lanDrop") || (entry.has("text") && !entry.optBoolean("clipboard"))) return entry;
        }
        return null;
    }

    void clear() {
        pending.clear();
        chars = 0;
        overflow = false;
    }
}
