package app.maobu.fetch.media;

import android.app.Activity;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import java.util.UUID;
import java.util.function.Consumer;
import org.json.JSONObject;

/** Legacy WebView client. Only a fixed public post and a scoped DOM result cross this boundary. */
public final class AnonymousPostReader implements PlatformMedia.Cancel,ServiceConnection {
    static final int READ=1,CANCEL=2;
    private final Handler main=new Handler(Looper.getMainLooper());
    private final String id=UUID.randomUUID().toString();
    private final Context context;
    private final Consumer<JSONObject> callback;
    private final Bundle input=new Bundle();
    private Messenger service;
    private boolean bound,closed;
    private AnonymousPostReader(Activity activity,String site,String page,String expected,Consumer<JSONObject> callback){
        context=activity.getApplicationContext();this.callback=callback;
        input.putString("id",id);input.putString("site",site);input.putString("page",page);input.putString("expected",expected);
    }
    public static PlatformMedia.Cancel start(Activity activity,String site,String page,String expected,Consumer<JSONObject> callback){
        AnonymousPostReader read=new AnonymousPostReader(activity,site,page,expected,callback);
        try {
            read.bound=Build.VERSION.SDK_INT>=28 && read.context.bindService(
                    new Intent(read.context,PublicReaderService.class),read,Context.BIND_AUTO_CREATE);
        }catch(RuntimeException ignored){read.bound=false;}
        if(!read.bound)read.main.post(()->read.finish(null));else read.main.postDelayed(()->read.finish(null),36_000);
        return read;
    }
    public void onServiceConnected(ComponentName name,IBinder binder){
        if(closed)return;
        service=new Messenger(binder);
        Message message=Message.obtain(null,READ);message.setData(input);
        message.replyTo=new Messenger(new Handler(Looper.getMainLooper(),result->{
            JSONObject json=null;
            try {String raw=result.getData().getString("result");if(raw!=null)json=new JSONObject(raw);}catch(Exception ignored){}
            finish(json);return true;
        }));
        try{service.send(message);}catch(Exception e){finish(null);}
    }
    public void onServiceDisconnected(ComponentName name){finish(null);}
    public void onNullBinding(ComponentName name){finish(null);}
    public void onBindingDied(ComponentName name){finish(null);}
    private void finish(JSONObject result){if(closed)return;cancel();callback.accept(result);}
    public void cancel(){
        if(closed)return;
        closed=true;main.removeCallbacksAndMessages(null);
        if(service!=null){Message msg=Message.obtain(null,CANCEL);Bundle data=new Bundle();data.putString("id",id);msg.setData(data);
            try{service.send(msg);}catch(Exception ignored){}}
        if(bound){context.unbindService(this);bound=false;}
    }
}
