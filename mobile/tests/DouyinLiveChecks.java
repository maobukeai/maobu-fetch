package app.maobu.fetch.media;

import org.json.JSONArray;
import org.json.JSONObject;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/** Run with Android-compatible org.json. An optional captured official room page stays outside the repository. */
public class DouyinLiveChecks {
    private static String script(String value) {
        return "<script>self.__rsc_f.push("+new JSONArray().put(1).put(value)+")</script>";
    }

    public static void main(String[] args) throws Exception {
        if (args.length == 2) {
            PlatformMedia.Result result = DouyinLive.parse(args[0], Files.readString(Path.of(args[1])));
            if (result == null || result.formats.isEmpty()) throw new AssertionError("未找到直播档位");
            for (PlatformMedia.Format f:result.formats) System.out.println(f.label);
            return;
        }
        String page = "https://webcast.amemv.com/douyin/webcast/reflow/12345";
        JSONObject main = new JSONObject().put("flv","http://pull-flv.douyinliving.com/a%2Fb.flv?sig=test%2F1").put("enableEncryption",false);
        String stream = new JSONObject().put("data",new JSONObject().put("hd",new JSONObject().put("main",main)))
                .put("description","画质").toString();
        JSONObject quality = new JSONObject().put("sdkKey","hd").put("name","高清").put("resolution","1080x1920")
                .put("vBitRate",2000000).put("level",2);
        JSONObject pull = new JSONObject().put("streamData","$a").put("options",new JSONObject().put("qualities",new JSONArray().put(quality)));
        JSONObject room = new JSONObject().put("idStr","12345").put("status",2).put("title","演示直播")
                .put("streamUrl",new JSONObject().put("liveCoreSdkData",new JSONObject().put("pullData",pull)));
        String node = new JSONArray().put("$").put("$L7").put(JSONObject.NULL).put(new JSONObject().put("data",
                new JSONObject().put("room",room))).toString();
        String html = script("1:I[\"component\"]\na:T"+Integer.toHexString(stream.getBytes(StandardCharsets.UTF_8).length)+","+stream.substring(0,18))+
                script(stream.substring(18)+"5:"+node+"\n");
        PlatformMedia.Result result = DouyinLive.parse(page,html);
        if (result == null || result.formats.size()!=1 || result.formats.get(0).height!=1080 ||
                !result.formats.get(0).kind.equals("live-flv")) throw new AssertionError("跨脚本真实直播数据读取错误");
        if (DouyinLive.parse(page.replace("12345","99999"),html)!=null) throw new AssertionError("返回了其他直播间");
        if (!"https://pull-flv.douyinliving.com/a%2Fb.flv?sig=test%2F1".equals(result.formats.get(0).url))
            throw new AssertionError("未完整保留同域 HTTPS 直播地址");
        for (String url:new String[]{"https://douyincdn.com.example.test/a", "https://user@douyincdn.com/a",
                "http://douyinvod.com/a","http://douyincdn.com:8080/a","https://douyincdn.com/a#x"}) {
            if (DouyinLive.streamUrl(url)!=null) throw new AssertionError("直播来源不符");
        }
        for(Object value:new Object[]{true,1,"1"}) {
            for(String key:new String[]{"disable","enableEncryption"}) {
                JSONObject source=new JSONObject().put("flv","https://a.douyincdn.com/a.flv");
                JSONObject grade=new JSONObject(quality.toString());
                if ("disable".equals(key)) grade.put(key,value); else source.put(key,value);
                JSONObject data=new JSONObject().put("data",new JSONObject().put("hd",new JSONObject().put("main",source)));
                pull.put("streamData",data).put("options",new JSONObject().put("qualities",new JSONArray().put(grade)));
                String item=new JSONArray().put("$").put("$L7").put(JSONObject.NULL)
                        .put(new JSONObject().put("data",new JSONObject().put("room",room))).toString();
                PlatformMedia.Result denied=DouyinLive.parse(page,script("1:"+item+"\n"));
                if(denied==null || !denied.formats.isEmpty()) throw new AssertionError("不可用档位应该被排除");
            }
        }
        room.put("status",4);
        String ended=new JSONArray().put("$").put("$L7").put(JSONObject.NULL)
                .put(new JSONObject().put("data",new JSONObject().put("room",room))).toString();
        try { DouyinLive.parse(page,script("1:"+ended+"\n"));throw new AssertionError("过期地址仍可录制"); }
        catch(IllegalStateException e) { if(!e.getMessage().contains("下播")) throw e; }
        System.out.println("FLV-only live quality, UTF-8 Flight framing, split payload and precise room matching verified");
    }
}
