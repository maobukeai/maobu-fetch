package app.maobu.fetch.media;

import android.app.Service;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import android.os.RemoteException;
import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;
import java.io.File;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.ProxySelector;
import java.net.URI;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

/** The private extractor process can stop immediately when a user cancels a network probe. */
public final class ProbeService extends Service {
    static final int START = 1, PROGRESS = 2, RESULT = 3, FAILED = 4;
    private final AtomicBoolean busy = new AtomicBoolean();
    private final Handler resultHandler = new Handler(Looper.getMainLooper());
    private ExtractorPackage installer;
    private final Messenger endpoint = new Messenger(new Handler(Looper.getMainLooper(), message -> {
        if (message.what != START || message.replyTo == null || !busy.compareAndSet(false, true)) return true;
        Bundle input = message.getData();
        Messenger reply = message.replyTo;
        installer = new ExtractorPackage(getFilesDir());
        new Thread(() -> run(input, reply), "maobu-media-probe").start();
        return true;
    }));

    @Override public IBinder onBind(Intent intent) { return endpoint.getBinder(); }

    @Override public boolean onUnbind(Intent intent) {
        if (installer != null) installer.cancel();
        // Only this non-exported :extractor process runs here. The download service is in the main process.
        android.os.Process.killProcess(android.os.Process.myPid());
        return false;
    }

    private void run(Bundle input, Messenger reply) {
        String page = input.getString("url", "");
        String mode = input.getString("proxyMode", "system");
        try {
            String manual = normalizeProxyUrl(input.getString("proxyUrl", ""));
            Proxy proxy = "manual".equals(mode) ? parseProxy(manual) : "none".equals(mode) ? Proxy.NO_PROXY : null;
            int[] last = {-1};
            File wheel = installer.requireVerified(input.getBoolean("install"), proxy, bytes -> {
                int percent = (int)(100 * bytes / ExtractorPackage.SIZE);
                if (percent != last[0]) { last[0] = percent; send(reply, PROGRESS, String.valueOf(percent)); }
            });
            send(reply, PROGRESS, "parse");
            if (!Python.isStarted()) Python.start(new AndroidPlatform(getApplicationContext()));
            String route = "manual".equals(mode) ? manual : "none".equals(mode) ? "" : proxyFor(page);
            String account = input.getString("localSession");
            String result = Python.getInstance().getModule("maobu_probe").callAttr("resolve",
                    wheel.getCanonicalPath(), page, input.getString("ua", ""), route, account).toString();
            complete(reply, RESULT, result);
        } catch (java.io.IOException e) {
            complete(reply, FAILED, "媒体组件未就绪。请检查网络和存储空间，再点重试继续安装。");
        } catch (Exception | LinkageError e) {
            complete(reply, FAILED, "增强解析启动失败，请重新打开来源网页或重试。");
        }
    }

    private void complete(Messenger reply, int code, String value) {
        resultHandler.post(() -> {
            busy.set(false);
            send(reply, code, value);
        });
    }

    private static String normalizeProxyUrl(String value) {
        if (value == null) return "";
        String trimmed = value.trim();
        if (trimmed.isEmpty() || trimmed.contains("://")) return trimmed;
        return "http://" + trimmed;
    }

    private static Proxy parseProxy(String value) throws Exception {
        URI uri = new URI(normalizeProxyUrl(value));
        if (uri.getHost() == null || uri.getUserInfo() != null) throw new java.io.IOException("代理无效");
        boolean socks = "socks5".equalsIgnoreCase(uri.getScheme()) || "socks5h".equalsIgnoreCase(uri.getScheme());
        int port = uri.getPort() < 0 ? (socks ? 1080 : 80) : uri.getPort();
        return new Proxy(socks ? Proxy.Type.SOCKS : Proxy.Type.HTTP, InetSocketAddress.createUnresolved(uri.getHost(), port));
    }

    private static String proxyFor(String page) {
        try {
            ProxySelector selector = ProxySelector.getDefault();
            if (selector == null) return "";
            java.net.URL parsed = new java.net.URL(page);
            String hostName = parsed.getHost();
            if (hostName == null || hostName.isEmpty()) return "";
            URI lookup = new URI(parsed.getProtocol(), null, hostName, parsed.getPort(), "/", null, null);
            List<Proxy> selected = selector.select(lookup);
            if (selected.isEmpty() || selected.get(0).type() == Proxy.Type.DIRECT) return "";
            Proxy first = selected.get(0);
            if (!(first.address() instanceof InetSocketAddress)) return "";
            InetSocketAddress addr = (InetSocketAddress)first.address();
            if (addr.getHostString() == null || addr.getHostString().isEmpty() || addr.getPort() <= 0) return "";
            return new URI(first.type() == Proxy.Type.SOCKS ? "socks5h" : "http", null, addr.getHostString(), addr.getPort(), null, null, null).toASCIIString();
        } catch (Exception e) { return ""; }
    }

    private void send(Messenger target, int code, String value) {
        Message result = Message.obtain(null, code);
        Bundle data = new Bundle(); data.putString("value", value); result.setData(data);
        try { target.send(result); }
        catch (RemoteException disconnected) { if (installer != null) installer.cancel(); stopSelf(); }
    }
}
