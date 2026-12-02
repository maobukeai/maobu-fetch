package app.maobu.fetch.media;

import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** Maps the shared parser's original photo attachments and progressive MP4s onto native transfers. */
public final class PublicPostFormats {
    private PublicPostFormats() {}

    public static PlatformMedia.Result result(JSONObject video) {
        String title=video.optString("title","视频");
        JSONObject headers=video.optJSONObject("http_headers");
        String ua=headers==null ? "" : headers.optString("User-Agent","");
        String referer=headers==null ? "" : headers.optString("Referer","");
        boolean gallery=video.optBoolean("_is_tiktok_gallery") || video.optBoolean("_is_kuaishou_gallery");
        JSONArray rows=video.optJSONArray("formats");
        List<PlatformMedia.Format> formats=new ArrayList<>();
        if(rows!=null) for(int i=0;i<rows.length();i++) {
            JSONObject row=rows.optJSONObject(i);
            if(row==null) continue;
            String label=row.optString("format_note");
            String filename=gallery ? MediaLinks.filename(title,i+1,row.optString("ext","jpg"))
                    : MediaLinks.filename(title,"mp4");
            int height=gallery?0:row.optInt("height");
            int width=gallery?0:row.optInt("width");
            formats.add(new PlatformMedia.Format(label,filename,row.optString("url"),"",gallery?"image":"http",
                    height,Math.round(row.optDouble("tbr",0)*1000)).withGroup(gallery?"image-"+(i+1):"video-1")
                    .withReferer(referer).withUserAgent(ua).withWidth(width).withQuality(width));
        }
        return new PlatformMedia.Result(video.optString("webpage_url"),title,formats,Collections.emptyList())
                .withNamingMetadata(video).asAnonymous();
    }
}
