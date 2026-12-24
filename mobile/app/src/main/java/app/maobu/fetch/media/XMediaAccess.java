package app.maobu.fetch.media;

import org.json.JSONObject;
import java.util.Iterator;

/** Access flags shared by X's public media readers. */
final class XMediaAccess {
    private static final String[] DRM_FIELDS = {"has_drm", "_has_drm", "is_drm", "drm"};
    private static final String[] AVAILABILITY_FIELDS = {"ext_media_availability", "mediaAvailability"};

    private XMediaAccess() {}

    static final class Drm extends IllegalArgumentException {
        Drm() { super("该媒体受 DRM 保护，请使用平台授权的离线功能"); }
    }

    static final class NeedsAccount extends IllegalArgumentException {}

    static void requireNoDrm(JSONObject entry) {
        for (String field : DRM_FIELDS) {
            Object value = entry.opt(field);
            if (Boolean.TRUE.equals(value) || value instanceof JSONObject) throw new Drm();
        }
    }

    static void requirePublicMedia(JSONObject entry) {
        requireNoDrm(entry);
        JSONObject warning = entry.optJSONObject("sensitive_media_warning");
        if (warning != null) {
            Iterator<String> fields = warning.keys();
            while (fields.hasNext()) {
                if (Boolean.TRUE.equals(warning.opt(fields.next()))) throw new NeedsAccount();
            }
        }
        for (String field : AVAILABILITY_FIELDS) {
            JSONObject availability = entry.optJSONObject(field);
            Object status = availability == null ? null : availability.opt("status");
            if (status instanceof String && !"available".equalsIgnoreCase((String) status))
                throw new NeedsAccount();
        }
    }
}
