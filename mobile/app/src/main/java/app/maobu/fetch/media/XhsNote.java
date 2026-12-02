package app.maobu.fetch.media;

import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** Turns the shared Xiaohongshu parser's real media into independently selectable tasks. */
public final class XhsNote {
    private XhsNote() {}

    public static PlatformMedia.Result result(JSONObject note) {
        String title=note.optString("title","小红书笔记");
        String page=note.optString("webpage_url");
        JSONArray items=note.optJSONArray("formats");
        boolean gallery=note.optBoolean("_is_xiaohongshu_gallery");
        List<PlatformMedia.Format> formats=new ArrayList<>();
        Set<String> seen=new HashSet<>();
        if (items!=null) for (int i=0;i<items.length();i++) {
            JSONObject item=items.optJSONObject(i);
            if (item==null) continue;
            String url=item.optString("url");
            if (MediaLinks.web(url)==null || !seen.add(url)) continue;
            int height=item.optInt("height"),width=item.optInt("width");
            int resolution=width>0 && height>0 ? Math.min(width,height) : height;
            String codec=item.optString("vcodec");
            String quality=item.optString("format_note");
            if (quality.isEmpty()) quality=resolution>0 ? resolution+"p" : "原始画质";
            String label=gallery ? item.optString("format_note","图片 "+(i+1)) : quality;
            String extension=item.optString("ext","webp");
            if (!extension.matches("jpg|jpeg|png|webp|avif|gif|heic")) extension="webp";
            String filename=MediaLinks.filename(title,gallery?i+1:0,gallery?extension:"mp4");
            String group=gallery?"image-"+i:"";
            formats.add(new PlatformMedia.Format(label,filename,url,"",gallery?"image":"http",height,Math.round(item.optDouble("tbr",0)*1000))
                    .withWidth(width).withQuality("avc1".equals(codec)?1:0).withGroup(group)
                    .withReferer(RedNotePage.mediaReferer(MediaLinks.web(url))));
        }
        PlatformMedia.Result result=new PlatformMedia.Result(page,title,formats,Collections.emptyList(),!gallery).withoutAccountHeaders();
        return note.optBoolean("anonymous") ? result.asAnonymous() : result;
    }
}
