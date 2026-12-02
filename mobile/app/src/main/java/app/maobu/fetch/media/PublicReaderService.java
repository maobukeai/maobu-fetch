package app.maobu.fetch.media;

import android.app.Service;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import android.os.SystemClock;
import android.webkit.CookieManager;
import android.webkit.GeolocationPermissions;
import android.webkit.WebStorage;
import android.webkit.WebView;
import java.io.InputStream;
import java.net.URI;
import java.util.ArrayDeque;
import org.json.JSONObject;

/** Only the :publicreader process owns this storage. The default WebView/account profile is never opened. */
public final class PublicReaderService extends Service {
    private static boolean storageConfigured;
    private final Handler main=new Handler(Looper.getMainLooper());
    private final Messenger endpoint=new Messenger(new Handler(Looper.getMainLooper(),this::message));
    private final ArrayDeque<Job> queue=new ArrayDeque<>();
    private boolean ready,stopping,cleaning;
    private Job current;
    private PublicReaderDisplay display;
    private static final class Job {
        final String id,site,page,expected;
        final Messenger reply;
        String script;
        long deadline;
        Job(Message msg){Bundle in=msg.getData();id=in.getString("id","");site=in.getString("site","");
            page=in.getString("page","");expected=in.getString("expected","");reply=msg.replyTo;}
        boolean valid(){return id.length()==36 && reply!=null && PublicReaderDisplay.startAllowed(site,page,expected)
                && ("rednote".equals(site) || douyin() || expected.isEmpty() || ("xigua".equals(site)
                    ?expected.matches("[0-9]{15,22}"):expected.matches("[a-zA-Z0-9_-]{5,64}")));}
        boolean douyin(){return "douyin".equals(site);}
        boolean gallery(){return MediaLinks.gallery(URI.create(page));}
        void finish(String data){
            if(reply==null)return;
            Message result=Message.obtain();Bundle b=new Bundle();if(data!=null)b.putString("result",data);result.setData(b);
            try{reply.send(result);}catch(Exception ignored){}
        }
    }
    @Override public void onCreate(){
        super.onCreate();
        if(Build.VERSION.SDK_INT<28)return;
        try{
            if(!storageConfigured){WebView.setDataDirectorySuffix("maobu_public_reader");storageConfigured=true;}
            ready=true;
        }catch(RuntimeException ignored){ready=false;}
    }
    @Override public IBinder onBind(Intent intent){return endpoint.getBinder();}
    private boolean message(Message msg){
        if(msg.what==AnonymousPostReader.CANCEL){
            String id=msg.getData().getString("id","");
            queue.removeIf(j->j.id.equals(id));
            if(current!=null&&current.id.equals(id))finish(null);
        }else if(msg.what==AnonymousPostReader.READ){
            Job job=new Job(msg);
            if(!ready||!job.valid() || queue.size()>=3)job.finish(null);
            else {queue.offer(job);next();}
        }
        return true;
    }
    private void next(){
        if(stopping||cleaning||current!=null)return;
        Job job=queue.poll();if(job==null)return;
        current=job;
        try{
            job.script=readerScript(job);
            WebStorage.getInstance().deleteAllData();
            CookieManager.getInstance().removeAllCookies(unused->{
                if(current!=job||stopping)return;
                try{
                    display=new PublicReaderDisplay();display.open(this,main,job.site,job.page,job.expected);
                    job.deadline=SystemClock.uptimeMillis()+18_000;
                    main.postDelayed(()->sample(job),350);
                }catch(RuntimeException e){finish(null);}
            });
        }catch(Exception e){finish(null);}
    }
    private String readerScript(Job job) throws Exception {
        if(job.douyin())return DouyinPlayer.script(this,job.expected,job.gallery());
        String asset,marker;
        switch(job.site) {
            case "xigua":asset="xigua-post.js";marker="__MAOBU_ID__";break;
            case "rednote":asset="rednote-post.js";marker="__MAOBU_REDNOTE_ID__";break;
            default:asset="kuaishou-atlas.js";marker="__MAOBU_ATLAS_ID__";
        }
        try(InputStream in=getAssets().open(asset)){
            return MediaResolver.text(in,65536).replace(marker,job.expected);
        }
    }
    private void sample(Job job){
        if(current!=job||display==null)return;
        if(SystemClock.uptimeMillis()>job.deadline){finish(null);return;}
        String page=display.web.getUrl();
        if(job.douyin() && !PublicReaderDisplay.startAllowed(job.site,page,job.expected)){
            main.postDelayed(()->sample(job),400);return;
        }
        display.web.evaluateJavascript(job.script,raw->{
            if(current!=job)return;
            try {
                String result=result(job,page,raw);
                if(result!=null){finish(result);return;}
            }catch(Exception ignored){}
            main.postDelayed(()->sample(job),400);
        });
    }
    private String result(Job job,String page,String raw) throws Exception {
        if(raw==null || raw.length()>192*1024)return null;
        JSONObject data=new JSONObject(raw);
        if(!job.douyin())return data.optBoolean("done")?raw:null;
        if(!page.equals(display.web.getUrl()) || !DouyinPlayer.isolatedComplete(data,job.gallery(),
                SystemClock.uptimeMillis()-(job.deadline-18_000)))return null;
        return data.put("referer",page).toString();
    }
    private void finish(String raw){
        Job old=current;current=null;
        if(display!=null){display.close();display=null;}
        main.removeCallbacksAndMessages(null);
        if(old!=null)old.finish(raw);
        if(ready && !cleaning){
            cleaning=true;
            WebStorage.getInstance().deleteAllData();GeolocationPermissions.getInstance().clearAll();
            CookieManager jar=CookieManager.getInstance();jar.removeAllCookies(unused->{jar.flush();cleaning=false;next();});
        }
    }
    @Override public boolean onUnbind(Intent intent){queue.clear();finish(null);return false;}
    @Override public void onDestroy(){stopping=true;queue.clear();finish(null);super.onDestroy();}
}
