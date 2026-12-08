package app.maobu.fetch;

import android.content.Context;
import android.os.StatFs;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

/**
 * Origin policy, chunked streaming JS bridge, and staging sink for Android's
 * isolated official Telegram Web K (https://web.telegram.org/k/) authorizer.
 */
final class TelegramWebBridge {
    static final String WEB_HOST = "web.telegram.org";
    private static final long DATABASE_HEADROOM = 1024L * 1024L;
    private static final int MAX_CHUNK_DECODED_BYTES = 2 * 1024 * 1024;
    private static final String UUID_RE = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

    interface Listener {
        void onProgress(String filename, long written, long expected);
        void onSaved(String filename, long size);
        void onError(String message);
    }

    private TelegramWebBridge() {}

    /** Builds https://web.telegram.org/k/#?tgaddr=<encoded> matching Desktop telegram_web/urls.rs. */
    static String webLink(String rawTarget) {
        String normalized = TelegramPosts.normalize(rawTarget);
        if (!TelegramPosts.isMessage(normalized) && !TelegramPosts.isChannel(normalized)) return null;
        URI uri = parseUri(normalized);
        if (uri == null || uri.getRawPath() == null) return null;
        String path = uri.getRawPath();
        if (path.startsWith("/s/")) {
            path = path.substring(2);
        }
        String query = uri.getRawQuery();
        String canonical = "https://t.me" + path + (query == null || query.isEmpty() ? "" : "?" + query);
        try {
            String encoded = URLEncoder.encode(canonical, StandardCharsets.UTF_8.name()).replace("+", "%20");
            return "https://" + WEB_HOST + "/k/#?tgaddr=" + encoded;
        } catch (Exception impossible) {
            return null;
        }
    }

    static boolean isSecureWebHost(URI uri) {
        return uri != null
                && "https".equalsIgnoreCase(uri.getScheme())
                && WEB_HOST.equalsIgnoreCase(uri.getHost())
                && uri.getRawUserInfo() == null
                && (uri.getPort() == -1 || uri.getPort() == 443);
    }

    static boolean isAllowedNavigation(String rawUrl) {
        if (rawUrl == null || rawUrl.isEmpty()) return false;
        if ("about:blank".equals(rawUrl)) return true;
        URI uri = parseUri(rawUrl);
        if (!isSecureWebHost(uri)) return false;
        String path = uri.getRawPath() == null ? "" : uri.getRawPath();
        return "/".equals(path) || "/k".equals(path) || "/k/".equals(path)
                || "/a".equals(path) || "/a/".equals(path)
                || path.startsWith("/k/d/") || path.startsWith("/k/stream/")
                || path.startsWith("/a/progressive/") || path.startsWith("/a/download/");
    }

    static boolean isAllowedDownloadUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.isEmpty() || rawUrl.length() > 8192) return false;
        if (rawUrl.startsWith("blob:")) {
            URI inner = parseUri(rawUrl.substring(5));
            if (!isSecureWebHost(inner) || inner.getRawQuery() != null || inner.getRawFragment() != null) {
                return false;
            }
            String path = inner.getRawPath();
            return path != null && path.startsWith("/")
                    && path.substring(1).toLowerCase(Locale.ROOT).matches(UUID_RE);
        }
        URI uri = parseUri(rawUrl);
        if (!isSecureWebHost(uri)) return false;
        String path = uri.getRawPath() == null ? "" : uri.getRawPath();
        return path.startsWith("/k/d/") || path.startsWith("/k/stream/")
                || path.startsWith("/a/progressive/") || path.startsWith("/a/download/");
    }

    static String sanitizeFilename(String raw) {
        if (raw == null) return "telegram-attachment";
        String clean = raw.replaceAll("[\\p{Cntrl}/\\\\:*?\"<>|]", "_").trim();
        while (clean.startsWith(".")) clean = clean.substring(1).trim();
        if (clean.isEmpty() || ".".equals(clean) || "..".equals(clean)) return "telegram-attachment";
        return clean.length() > 180 ? clean.substring(0, 180) : clean;
    }

    /**
     * Injected into https://web.telegram.org/k/ to stream blob:/ServiceWorker downloads
     * in 256 KB slices so large videos never OOM WebView.
     */
    static String hookScript(String token) {
        String safeToken = JSONObject.quote(token);
        return "(function(){"
                + "if(window.__maobuTgHookToken===" + safeToken + ")return;"
                + "window.__maobuTgHookToken=" + safeToken + ";"
                + "var TOKEN=" + safeToken + ";"
                + "var CHUNK=262144;"
                + "var seq=0;"
                + "function toBase64(u8){"
                + "  var parts=[];"
                + "  for(var i=0;i<u8.length;i+=32768){"
                + "    parts.push(String.fromCharCode.apply(null,u8.subarray(i,i+32768)));"
                + "  }"
                + "  return btoa(parts.join(''));"
                + "}"
                + "function resolveAllowed(u){"
                + "  if(!u||typeof u!=='string')return '';"
                + "  var abs=u;"
                + "  if(u.indexOf('blob:')!==0){"
                + "    try{abs=new URL(u,location.href).href;}catch(e){return '';}"
                + "  }"
                + "  if(abs.indexOf('blob:https://web.telegram.org/')===0)return abs;"
                + "  if(abs.indexOf('https://web.telegram.org/k/d/')===0)return abs;"
                + "  if(abs.indexOf('https://web.telegram.org/k/stream/')===0)return abs;"
                + "  if(abs.indexOf('https://web.telegram.org/a/progressive/')===0||abs.indexOf('https://web.telegram.org/a/download/')===0)return abs;"
                + "  return '';"
                + "}"
                + "function parseName(cd,fallback){"
                + "  if(cd){"
                + "    var m=/filename\\*=UTF-8''([^;]+)/i.exec(cd);"
                + "    if(m){try{return decodeURIComponent(m[1]);}catch(e){}}"
                + "    var m2=/filename=\"?([^\";]+)\"?/i.exec(cd);"
                + "    if(m2&&m2[1])return m2[1];"
                + "  }"
                + "  return fallback||'telegram-attachment';"
                + "}"
                + "window.__maobuCaptureDownload=function(url,suggested){"
                + "  var abs=resolveAllowed(url);"
                + "  if(!window.MaobuTgWeb||!abs)return false;"
                + "  var id='tg_'+(++seq)+'_'+Date.now();"
                + "  fetch(abs,{credentials:'include'}).then(function(res){"
                + "    if(!res.ok)throw new Error('HTTP '+res.status);"
                + "    var name=parseName(res.headers.get('content-disposition'),suggested);"
                + "    var len=parseInt(res.headers.get('content-length')||'-1',10);"
                + "    if(!isFinite(len)||len<=0)len=-1;"
                + "    if(!window.MaobuTgWeb.begin(TOKEN,id,name,len))throw new Error('busy');"
                + "    if(res.body&&res.body.getReader){"
                + "      var reader=res.body.getReader();"
                + "      var buf=new Uint8Array(0);"
                + "      function pump(){"
                + "        return reader.read().then(function(step){"
                + "          if(step.done){"
                + "            if(buf.length>0){if(!window.MaobuTgWeb.chunk(TOKEN,id,toBase64(buf)))return;}"
                + "            window.MaobuTgWeb.finish(TOKEN,id);"
                + "            return;"
                + "          }"
                + "          var merged=new Uint8Array(buf.length+step.value.length);"
                + "          merged.set(buf);merged.set(step.value,buf.length);buf=merged;"
                + "          while(buf.length>=CHUNK){"
                + "            var piece=buf.subarray(0,CHUNK);"
                + "            if(!window.MaobuTgWeb.chunk(TOKEN,id,toBase64(piece))){reader.cancel();return;}"
                + "            buf=buf.subarray(CHUNK);"
                + "          }"
                + "          return pump();"
                + "        });"
                + "      }"
                + "      return pump();"
                + "    }"
                + "    return res.blob().then(function(blob){"
                + "      var off=0;"
                + "      function nextSlice(){"
                + "        if(off>=blob.size){window.MaobuTgWeb.finish(TOKEN,id);return;}"
                + "        return blob.slice(off,off+CHUNK).arrayBuffer().then(function(ab){"
                + "          off+=ab.byteLength;"
                + "          if(!window.MaobuTgWeb.chunk(TOKEN,id,toBase64(new Uint8Array(ab))))return;"
                + "          return nextSlice();"
                + "        });"
                + "      }"
                + "      return nextSlice();"
                + "    });"
                + "  }).catch(function(err){"
                + "    if(window.MaobuTgWeb)window.MaobuTgWeb.fail(TOKEN,id,String(err&&err.message||err));"
                + "  });"
                + "  return true;"
                + "};"
                + "var origClick=HTMLAnchorElement.prototype.click;"
                + "HTMLAnchorElement.prototype.click=function(){"
                + "  try{"
                + "    var href=this.getAttribute('href')||this.href||'';"
                + "    var resolved=resolveAllowed(href);"
                + "    if(resolved&&(this.hasAttribute('download')||resolved.indexOf('/k/d/')>0||resolved.indexOf('/a/download/')>0)){"
                + "      if(window.__maobuCaptureDownload(resolved,this.getAttribute('download')||''))return;"
                + "    }"
                + "  }catch(e){}"
                + "  return origClick.apply(this,arguments);"
                + "};"
                + "document.addEventListener('click',function(ev){"
                + "  try{"
                + "    var a=ev.target&&ev.target.closest?ev.target.closest('a'):null;"
                + "    if(!a)return;"
                + "    var href=a.getAttribute('href')||a.href||'';"
                + "    var resolved=resolveAllowed(href);"
                + "    if(resolved&&(a.hasAttribute('download')||resolved.indexOf('/k/d/')>0||resolved.indexOf('/a/download/')>0)){"
                + "      if(window.__maobuCaptureDownload(resolved,a.getAttribute('download')||'')){"
                + "        ev.preventDefault();ev.stopImmediatePropagation();"
                + "      }"
                + "    }"
                + "  }catch(e){}"
                + "},true);"
                + "var iframeSrcDesc=Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype,'src');"
                + "if(iframeSrcDesc&&iframeSrcDesc.set){"
                + "  Object.defineProperty(HTMLIFrameElement.prototype,'src',{"
                + "    configurable:true,"
                + "    get:iframeSrcDesc.get,"
                + "    set:function(v){"
                + "      try{"
                + "        var resolved=resolveAllowed(String(v||''));"
                + "        if(resolved&&(resolved.indexOf('/k/d/')>0||resolved.indexOf('/a/download/')>0)){"
                + "          if(window.__maobuCaptureDownload(resolved,''))return;"
                + "        }"
                + "      }catch(e){}"
                + "      return iframeSrcDesc.set.call(this,v);"
                + "    }"
                + "  });"
                + "}"
                + "var origSetAttr=Element.prototype.setAttribute;"
                + "Element.prototype.setAttribute=function(name,val){"
                + "  try{"
                + "    if(this.tagName==='IFRAME'&&String(name).toLowerCase()==='src'){"
                + "      var resolved=resolveAllowed(String(val||''));"
                + "      if(resolved&&(resolved.indexOf('/k/d/')>0||resolved.indexOf('/a/download/')>0)){"
                + "        if(window.__maobuCaptureDownload(resolved,''))return;"
                + "      }"
                + "    }"
                + "  }catch(e){}"
                + "  return origSetAttr.apply(this,arguments);"
                + "};"
                + "})();";
    }

    /** Ordered, memory-bounded streaming file sink exposed only to the isolated Telegram WebView. */
    static final class TransferSink {
        private final Context context;
        private final File customStagingDir;
        private final boolean ensureRuntime;
        private final String token;
        private final String messageUrl;
        private final Listener listener;
        private final ExecutorService writer = Executors.newSingleThreadExecutor();
        private final Semaphore inFlightChunks = new Semaphore(8);
        private final Object lock = new Object();
        private volatile boolean closed;
        private String activeId;
        private File activePart;
        private FileOutputStream activeOut;
        private String activeFilename;
        private long expectedBytes;
        private long writtenBytes;
        private long capacityBytes;
        private long lastNotifyMs;

        TransferSink(Context context, String token, String messageUrl, Listener listener) {
            this(context, null, true, token, messageUrl, listener);
        }

        TransferSink(Context context, File customStagingDir, boolean ensureRuntime, String token, String messageUrl, Listener listener) {
            this.context = context.getApplicationContext();
            this.customStagingDir = customStagingDir;
            this.ensureRuntime = ensureRuntime;
            this.token = token;
            this.messageUrl = TelegramPosts.isMessage(messageUrl) ? TelegramPosts.normalize(messageUrl) : null;
            this.listener = listener;
        }

        private File stagingDirectory() throws IOException {
            if (customStagingDir != null) {
                Files.createDirectories(customStagingDir.toPath());
                return customStagingDir;
            }
            return TelegramAttachmentImports.stagingDirectory(context);
        }

        @JavascriptInterface
        public boolean begin(String suppliedToken, String transferId, String filename, long expectedSize) {
            android.util.Log.i("MaobuTgWeb", "begin transferId=" + (transferId != null) + " expected=" + expectedSize);
            if (!token.equals(suppliedToken) || closed || transferId == null || transferId.isEmpty()) return false;
            synchronized (lock) {
                if (activeId != null) return false;
                try {
                    File dir = stagingDirectory();
                    long capacity = Math.max(0L, new StatFs(dir.getPath()).getAvailableBytes() - DATABASE_HEADROOM);
                    long normalizedExpected = expectedSize > 0 ? expectedSize : -1L;
                    if (capacity <= 0 || (normalizedExpected > 0 && normalizedExpected > capacity)) {
                        notifyError("手机剩余存储空间不足，无法保存该 Telegram 附件");
                        return false;
                    }
                    File part = new File(dir, UUID.randomUUID() + ".part");
                    if (!part.createNewFile()) return false;
                    activeId = transferId;
                    activePart = part;
                    activeOut = new FileOutputStream(part);
                    activeFilename = sanitizeFilename(filename);
                    expectedBytes = normalizedExpected;
                    writtenBytes = 0L;
                    capacityBytes = capacity;
                    lastNotifyMs = 0L;
                    notifyProgress(activeFilename, 0L, expectedBytes);
                    return true;
                } catch (Exception e) {
                    cleanupLocked();
                    notifyError("无法创建 Telegram 附件暂存文件");
                    return false;
                }
            }
        }

        @JavascriptInterface
        public boolean chunk(String suppliedToken, String transferId, String base64Chunk) {
            if (!token.equals(suppliedToken) || closed || base64Chunk == null || base64Chunk.isEmpty()) return false;
            final byte[] decoded;
            try {
                decoded = Base64.decode(base64Chunk, Base64.DEFAULT);
            } catch (IllegalArgumentException bad) {
                fail(suppliedToken, transferId, "分片数据格式无效");
                return false;
            }
            if (decoded.length == 0 || decoded.length > MAX_CHUNK_DECODED_BYTES) return false;
            synchronized (lock) {
                if (!transferId.equals(activeId) || activeOut == null) return false;
            }
            // 有界背压：最多允许 8 个 256 KB 分片（~2 MB）在内存队列中排队，防止大视频 OOM
            try {
                while (!inFlightChunks.tryAcquire(250, TimeUnit.MILLISECONDS)) {
                    if (closed) return false;
                    synchronized (lock) {
                        if (!transferId.equals(activeId) || activeOut == null) return false;
                    }
                }
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                return false;
            }
            if (!submit(() -> {
                try {
                    writeChunk(transferId, decoded);
                } finally {
                    inFlightChunks.release();
                }
            })) {
                inFlightChunks.release();
                return false;
            }
            return true;
        }

        private boolean submit(Runnable task) {
            if (closed || writer.isShutdown()) return false;
            try {
                writer.execute(task);
                return true;
            } catch (RejectedExecutionException ignored) {
                return false;
            }
        }

        private void writeChunk(String transferId, byte[] data) {
            synchronized (lock) {
                if (closed || !transferId.equals(activeId) || activeOut == null) return;
                if (data.length > capacityBytes - writtenBytes) {
                    cleanupLocked();
                    notifyError("手机存储空间不足，已中止 Telegram 附件接收");
                    return;
                }
                try {
                    activeOut.write(data);
                    writtenBytes += data.length;
                    long now = System.currentTimeMillis();
                    if (now - lastNotifyMs >= 250 || (expectedBytes > 0 && writtenBytes >= expectedBytes)) {
                        lastNotifyMs = now;
                        notifyProgress(activeFilename, writtenBytes, expectedBytes);
                    }
                } catch (IOException e) {
                    cleanupLocked();
                    notifyError("写入 Telegram 暂存附件失败，请检查存储空间");
                }
            }
        }

        @JavascriptInterface
        public void finish(String suppliedToken, String transferId) {
            if (!token.equals(suppliedToken) || closed) return;
            submit(() -> completeTransfer(transferId));
        }

        private void completeTransfer(String transferId) {
            File part;
            String filename;
            long size;
            synchronized (lock) {
                if (closed || !transferId.equals(activeId) || activeOut == null || activePart == null) return;
                part = activePart;
                filename = activeFilename;
                size = writtenBytes;
                try {
                    activeOut.flush();
                    activeOut.getFD().sync();
                    activeOut.close();
                } catch (IOException e) {
                    cleanupLocked();
                    notifyError("同步 Telegram 附件到磁盘失败");
                    return;
                }
                activeOut = null;
                activeId = null;
                activePart = null;
                activeFilename = null;
            }
            if (size <= 0) {
                deleteQuietly(part);
                notifyError("Telegram 返回了空文件，请在网页中重新点击下载");
                return;
            }
            try {
                if (ensureRuntime) TransferRuntime.init(context);
                JSONObject req = NativeEngine.args("staged_name", part.getName(), "filename", filename, "size", size);
                if (messageUrl != null) req.put("message_url", messageUrl);
                NativeEngine.run(messageUrl == null ? "telegram_import_shared_file" : "telegram_import_file", req);
                deleteQuietly(part);
                if (listener != null) listener.onSaved(filename, size);
            } catch (Exception e) {
                deleteQuietly(part);
                notifyError(e.getMessage() == null ? "导入 Telegram 附件失败，请重试" : e.getMessage());
            }
        }

        @JavascriptInterface
        public void fail(String suppliedToken, String transferId, String reason) {
            android.util.Log.w("MaobuTgWeb", "fail reason=" + (reason == null ? "" : reason.replaceAll("[\\r\\n]", " ")));
            if (!token.equals(suppliedToken) || closed) return;
            submit(() -> {
                boolean cancelled;
                synchronized (lock) {
                    cancelled = transferId != null && transferId.equals(activeId);
                    if (cancelled) cleanupLocked();
                }
                if (cancelled) {
                    notifyError("Telegram 网页下载中断，请重新点击下载"
                            + (reason != null && !reason.isEmpty() && !"busy".equals(reason) ? "（" + reason + "）" : ""));
                }
            });
        }

        void cancelActive() {
            submit(() -> {
                synchronized (lock) { cleanupLocked(); }
            });
        }

        void close() {
            if (closed) return;
            closed = true;
            try {
                writer.execute(() -> {
                    synchronized (lock) { cleanupLocked(); }
                });
            } catch (RejectedExecutionException ignored) {}
            writer.shutdown();
        }

        /** Package-private test helper that waits for queued writes/imports to finish. */
        void awaitIdleForTest() throws Exception {
            writer.submit(() -> {}).get();
        }

        private void cleanupLocked() {
            if (activeOut != null) {
                try { activeOut.close(); } catch (IOException ignored) {}
                activeOut = null;
            }
            if (activePart != null) {
                deleteQuietly(activePart);
                activePart = null;
            }
            activeId = null;
            activeFilename = null;
            writtenBytes = 0L;
            expectedBytes = -1L;
        }

        private void notifyProgress(String filename, long written, long expected) {
            if (listener != null) listener.onProgress(filename, written, expected);
        }

        private void notifyError(String message) {
            if (listener != null) listener.onError(message);
        }

        private static void deleteQuietly(File file) {
            try { Files.deleteIfExists(file.toPath()); } catch (IOException ignored) {}
        }
    }

    private static URI parseUri(String value) {
        if (value == null || value.length() > 8192) return null;
        try { return URI.create(value); } catch (IllegalArgumentException invalid) { return null; }
    }
}
