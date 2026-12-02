package app.maobu.fetch.media;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.concurrent.atomic.AtomicInteger;

/** Real HTTP server covering cancellation, exact resume, changed validators, and digest rejection. */
public final class ExtractorPackageChecks {
    public static void main(String[] args) throws Exception {
        byte[] bytes = new byte[700019];
        new java.util.Random(47).nextBytes(bytes);
        String digest = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        HttpServer host = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        AtomicInteger version = new AtomicInteger(1), ranges = new AtomicInteger(), full = new AtomicInteger();
        host.createContext("/wheel", x -> {
            String range = x.getRequestHeaders().getFirst("Range");
            int offset = range == null ? 0 : Integer.parseInt(range.substring(6, range.length()-1));
            if (range == null) full.incrementAndGet(); else ranges.incrementAndGet();
            x.getResponseHeaders().set("ETag", "\"wheel-" + version.get() + "\"");
            x.getResponseHeaders().set("Last-Modified", "Sat, 28 Nov 2026 00:00:00 GMT");
            if (range != null) x.getResponseHeaders().set("Content-Range", "bytes "+offset+"-"+(bytes.length-1)+"/"+bytes.length);
            x.sendResponseHeaders(range == null ? 200 : 206, bytes.length-offset);
            try (var stream = x.getResponseBody()) { stream.write(bytes, offset, bytes.length-offset); }
            catch (IOException interrupted) { /* Expected when the installer cancels the connection. */ }
        });
        host.start();
        Path root = Files.createTempDirectory("maobu-wheel-checks");
        String source = "http://127.0.0.1:" + host.getAddress().getPort() + "/wheel";
        try {
            for (boolean change : new boolean[]{false,true}) {
                Path dir = Files.createDirectory(root.resolve(change ? "changed" : "resume"));
                var first = new ExtractorPackage(dir.toFile(),source,bytes.length,digest);
                try {
                    first.requireVerified(true, Proxy.NO_PROXY, n -> { if(n>65000) first.cancel(); });
                    throw new AssertionError("Cancelled transfer succeeded");
                } catch (IOException expected) { if(first.installed()) throw new AssertionError("Published before digest"); }
                int before = full.get(), beforeRange = ranges.get();
                if(change) version.incrementAndGet();
                var retry = new ExtractorPackage(dir.toFile(),source,bytes.length,digest);
                var path = retry.requireVerified(true, Proxy.NO_PROXY, n -> {}).toPath();
                if (!Arrays.equals(bytes, Files.readAllBytes(path)) || ranges.get()!=beforeRange+1 || full.get()!=before+(change?1:0))
                    throw new AssertionError("Range or validator recovery failed");
                retry.requireVerified(false, null, n -> { throw new AssertionError("Reinstalled verified wheel"); });
                Files.write(path, new byte[bytes.length]);
                try { retry.requireVerified(false, null, n -> {}); throw new AssertionError("Corruption accepted"); }
                catch(IOException expected) { /* Corrupt installed packages never execute. */ }
            }
            var invalid = new ExtractorPackage(root.toFile(),source,bytes.length,"00".repeat(32));
            try { invalid.requireVerified(true,null,n -> {}); throw new AssertionError("Incorrect digest accepted"); }
            catch(IOException expected) { if(invalid.installed()) throw new AssertionError("Bad package published"); }
            System.out.println("Extractor install: cancel, resume, changed validators, integrity, cached verify passed");
        } finally {
            host.stop(0);
            try (var paths=Files.walk(root)) { for (Path path : paths.sorted(java.util.Comparator.reverseOrder()).toList()) Files.delete(path); }
        }
    }
}
