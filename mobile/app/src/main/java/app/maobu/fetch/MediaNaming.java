package app.maobu.fetch;

import org.json.JSONException;
import org.json.JSONObject;

final class MediaNaming {
    private MediaNaming() {}

    static JSONObject attach(JSONObject task, JSONObject options, String page, String title, JSONObject metadata) throws JSONException {
        task.remove("media_naming");
        if (options != null && !options.optString("filename").trim().isEmpty()) return task;
        if (task.optString("filename").isEmpty()) return task;
        JSONObject naming = NativeEngine.args("page", page, "title", title);
        if (metadata != null) {
            naming.put("author", metadata.optString("author", metadata.optString("uploader", metadata.optString("uploader_id"))));
            naming.put("date", metadata.optString("date", metadata.optString("upload_date")));
            naming.put("id", metadata.optString("id"));
            naming.put("channel", metadata.optString("channel"));
            naming.put("bvid", metadata.optString("bvid", metadata.optString("display_id")));
        }
        return task.put("media_naming", naming);
    }

    static String stem(String filename) {
        if (filename == null) return "";
        int extension = filename.lastIndexOf('.');
        return extension > 0 ? filename.substring(0, extension) : filename;
    }
}
