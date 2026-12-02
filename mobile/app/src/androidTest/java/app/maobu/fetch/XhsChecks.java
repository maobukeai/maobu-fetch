package app.maobu.fetch;

import android.os.Bundle;
import app.maobu.fetch.media.PlatformMedia;
import app.maobu.fetch.media.XhsNote;
import org.json.JSONArray;
import org.json.JSONObject;

final class XhsChecks {
    private XhsChecks() {}

    static void run(Bundle options, Bundle result) throws Exception {
        JSONArray images=new JSONArray();
        for (int i=0; i<42; i++) images.put(new JSONObject()
                .put("url","https://pic.xhscdn.com/"+i+".avif").put("ext","avif")
                .put("format_note","图片 "+(i+1)).put("height",100+i));
        JSONObject snapshot=new JSONObject().put("title","图集").put("webpage_url","https://www.xiaohongshu.com/explore/sample")
                .put("_is_xiaohongshu_gallery",true).put("formats",images);
        PlatformMedia.Result gallery=XhsNote.result(snapshot);
        EngineSmokeRunner.check(gallery.formats.size()==42 && gallery.formats.get(0).label.equals("图片 1")
                && gallery.formats.get(41).filename.endsWith("-42.avif"),"原图数量、顺序或编号不正确");
        EngineSmokeRunner.check(gallery.omitAccountHeaders,"账号信息不能附带到媒体 CDN");
        String page=options.getString("url","");
        if (page.isEmpty()) {result.putString("result","图库顺序、格式和账号隔离通过");return;}
        try {
            JSONObject note=(JSONObject)EngineSmokeRunner.call("xiaohongshu_inspect","url",page);
            if (note.optBoolean("requiresAccess")) {
                result.putString("observed","原帖明确要求访问权限");return;
            }
            PlatformMedia.Result live=XhsNote.result(note);
            EngineSmokeRunner.check(live.anonymous && !live.formats.isEmpty(),"未取得游客可用媒体");
            result.putString("observed","官方分享页提供了可下载的媒体");result.putInt("choices",live.formats.size());
        } catch (Exception e) {
            if (e.getMessage()!=null && e.getMessage().contains("小红书分享链接已指向首页")) {
                result.putString("observed","官方旧短链已失效并指向首页");return;
            }
            if (e.getMessage()!=null && e.getMessage().contains("小红书提示这条笔记当前无法浏览")) {
                result.putString("observed","原帖报告当前无法浏览");return;
            }
            throw e;
        }
    }
}
