package app.maobu.fetch;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.*;

final class LoopbackMedia implements AutoCloseable {
    static final byte[] FILE=new byte[65536], TS=new byte[188*3];
    static final byte[] RANGE_FILE = new byte[8 * 1024 * 1024 + 3];
    final java.util.List<int[]> ranges = new java.util.ArrayList<>();
    private final java.util.Map<String, byte[]> assets = new ConcurrentHashMap<>();
    interface Response {
        void write(String range, String authorization, String cookie, OutputStream out) throws IOException;
    }
    private final java.util.Map<String, Response> responses = new ConcurrentHashMap<>();
    final java.util.concurrent.atomic.AtomicInteger videoReads = new java.util.concurrent.atomic.AtomicInteger();
    final CountDownLatch audioReached = new CountDownLatch(1), releaseAudio = new CountDownLatch(1);
    boolean holdAudio;
    boolean fullTracks;
    private static final byte[] PLAYLIST=("#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n"+
        "#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:1,\npart.ts\n#EXT-X-ENDLIST\n").getBytes(StandardCharsets.UTF_8);
    static {
        for(int i=0;i<FILE.length;i++) FILE[i]=(byte)(i*19);
        new java.util.Random(27).nextBytes(RANGE_FILE);
        for(int i=0;i<TS.length;i+=188) {TS[i]=0x47;TS[i+1]=0x01;TS[i+3]=0x10;}
    }
    private final ServerSocket listener;
    final LocalSeed seed;
    private final boolean privateSwarm;
    private final ExecutorService callers=Executors.newCachedThreadPool();
    LoopbackMedia() throws IOException { this(0); }
    LoopbackMedia(int port) throws IOException { this(port, true); }
    LoopbackMedia(int port, boolean privateSwarm) throws IOException {
        this.privateSwarm = privateSwarm;
        seed = new LocalSeed(privateSwarm);
        listener=new ServerSocket();
        listener.setReuseAddress(true);
        listener.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), port),8);
        callers.execute(()->{
            while(!listener.isClosed()){
                try { Socket socket=listener.accept(); callers.execute(()->respond(socket)); }
                catch(IOException e){if(!listener.isClosed()) throw new UncheckedIOException(e);}
            }
        });
    }
    String url(String path){return "http://127.0.0.1:"+listener.getLocalPort()+path;}
    int port(){ return listener.getLocalPort(); }
    void serve(String path, byte[] contents) { assets.put(path, contents); }
    void serve(String path, Response response) { responses.put(path, response); }
    private void respond(Socket client){
        try(Socket socket=client) {
            socket.setSoTimeout(3000);
            BufferedReader in=new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.US_ASCII));
            String request=in.readLine();
            if(request==null) return;
            String path=request.split(" ")[1];
            if(path.startsWith("http://"))path=URI.create(path).getRawPath();
            if (holdAudio && path.startsWith("/pair-audio")) {
                audioReached.countDown();
                try { releaseAudio.await(30, TimeUnit.SECONDS); } catch (InterruptedException stopped) { return; }
            }
            byte[] body=assets.get(path);
            if(body==null) body=path.startsWith("/announce")?trackerResponse():
                path.equals("/ranges.bin")?RANGE_FILE:path.startsWith("/file")||path.equals("/resume")?FILE:
                path.equals("/video.m3u8")?PLAYLIST:TS;
            String type=body==PLAYLIST?"application/vnd.apple.mpegurl":body==TS?"video/mp2t":
                path.endsWith(".html")?"text/html":path.endsWith(".mp4")?"video/mp4":"application/octet-stream";
            String range=null,auth=null,cookie=null,line;
            while((line=in.readLine())!=null&&!line.isEmpty()){
                int colon=line.indexOf(':');
                if(colon<0)continue;
                if(line.substring(0,colon).equalsIgnoreCase("Range"))range=line.substring(colon+1).trim();
                if(line.substring(0,colon).equalsIgnoreCase("Authorization"))auth=line.substring(colon+1).trim();
                if(line.substring(0,colon).equalsIgnoreCase("Cookie"))cookie=line.substring(colon+1).trim();
            }
            OutputStream out=socket.getOutputStream();
            Response response=responses.get(path);
            if (response!=null) { response.write(range,auth,cookie,out); return; }
            String required=path.equals("/resume")?"Bearer persisted-test-only":"Bearer test-only";
            if(body==FILE && !required.equals(auth)){
                out.write("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".getBytes(StandardCharsets.US_ASCII));return;
            }
            int start=0,end=body.length-1;
            if (fullTracks && path.startsWith("/pair-")) range=null;
            String status="200 OK", rangeHeader="";
            if(range!=null&&range.startsWith("bytes=")){
                String[] parts=range.substring(6).split("-",-1);
                start=Integer.parseInt(parts[0]);if(parts.length>1&&!parts[1].isEmpty())end=Math.min(end,Integer.parseInt(parts[1]));
                status="206 Partial Content";rangeHeader="Content-Range: bytes "+start+"-"+end+"/"+body.length+"\r\n";
            }
            if (body==RANGE_FILE && request.startsWith("GET ") && end > start) {
                synchronized(ranges) { ranges.add(new int[]{start,end}); }
            }
            if (path.startsWith("/pair-video") && request.startsWith("GET ") && end>start) videoReads.incrementAndGet();
            // A real CDN serves the same file with a different modification date only on HEAD.
            String date = !path.startsWith("/pair-") ? "" : "Last-Modified: Wed, 04 Nov 2020 " +
                    (request.startsWith("HEAD ") ? "02:00:00" : "10:00:00") + " GMT\r\n";
            String headers="HTTP/1.1 "+status+"\r\nContent-Type: "+type+"\r\nETag: \"fixture\"\r\n"+
                date+rangeHeader+"Accept-Ranges: bytes\r\nContent-Length: "+(end-start+1)+"\r\nConnection: close\r\n\r\n";
            out.write(headers.getBytes(StandardCharsets.US_ASCII));
            if(!request.startsWith("HEAD "))out.write(body,start,end-start+1);
        } catch(IOException ignored){/* The transfer probe may close as soon as headers arrive. */}
    }
    private byte[] trackerResponse() throws IOException {
        // A public tracker can stop returning a peer immediately after magnet discovery.
        if (!privateSwarm && seed.metadataReplies > 0) {
            return "d8:intervali300e5:peers0:e".getBytes(StandardCharsets.US_ASCII);
        }
        return seed.tracker();
    }
    @Override public void close() throws IOException {releaseAudio.countDown();listener.close();seed.close();callers.shutdownNow();}
}
