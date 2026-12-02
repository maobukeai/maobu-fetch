package app.maobu.fetch;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/** One private torrent, one block, one loopback peer. */
final class LocalSeed implements AutoCloseable {
    final byte[] content = new byte[8192];
    final byte[] info;
    volatile int metadataReplies, blockReplies;
    private static final java.util.concurrent.atomic.AtomicInteger SEQUENCE=new java.util.concurrent.atomic.AtomicInteger();
    private final ServerSocket server;
    private final Thread worker;
    LocalSeed(boolean privateSwarm) throws IOException {
        int salt=SEQUENCE.incrementAndGet();
        for (int i=0;i<content.length;i++) content[i]=(byte)(i*11+i/17+salt);
        ByteArrayOutputStream dictionary=new ByteArrayOutputStream();
        dictionary.write(ascii("d6:lengthi"+content.length+"e4:name5:a.bin12:piece lengthi16384e6:pieces20:"));
        try { dictionary.write(MessageDigest.getInstance("SHA-1").digest(content)); }
        catch(java.security.NoSuchAlgorithmException error){throw new AssertionError(error);}
        dictionary.write(ascii(privateSwarm ? "7:privatei1ee" : "e"));
        info=dictionary.toByteArray();
        server=new ServerSocket(0,4,InetAddress.getByName("127.0.0.1"));
        worker=new Thread(()->{
            while(!server.isClosed()){
                try(Socket client=server.accept()){ sendBlocks(client); }
                catch(IOException e){ if(server.isClosed())return; }
            }
        },"test-bt-seed");
        worker.setDaemon(true);worker.start();
    }
    byte[] tracker() throws IOException {
        ByteArrayOutputStream bytes=new ByteArrayOutputStream();
        bytes.write(ascii("d8:intervali1e5:peers6:"));
        bytes.write(new byte[]{127,0,0,1,(byte)(server.getLocalPort()>>>8),(byte)server.getLocalPort()});
        bytes.write('e');return bytes.toByteArray();
    }
    byte[] torrent(String tracker) throws Exception {
        ByteArrayOutputStream out=new ByteArrayOutputStream();
        out.write(ascii("d8:announce"+tracker.length()+":"+tracker+"4:info"));
        out.write(info);
        out.write('e');
        return out.toByteArray();
    }
    private static byte[] ascii(String value){return value.getBytes(StandardCharsets.US_ASCII);}
    private void sendBlocks(Socket client) throws IOException {
        client.setSoTimeout(8000);
        DataInputStream in=new DataInputStream(client.getInputStream());
        DataOutputStream out=new DataOutputStream(client.getOutputStream());
        byte[] greeting=new byte[68];in.readFully(greeting);
        if(greeting[0]!=19)return;
        for(int i=20;i<28;i++)greeting[i]=0;
        greeting[25]=0x10; // BEP 10 extension protocol
        System.arraycopy(ascii("-MF0001-test-peer001"),0,greeting,48,20);
        out.write(greeting);
        sendExtended(out,0,ascii("d1:md11:ut_metadatai1ee13:metadata_sizei"+info.length+"ee"),new byte[0]);
        out.writeInt(2);out.writeByte(5);out.writeByte(0x80); // bitfield
        out.writeInt(1);out.writeByte(1);out.flush(); // unchoke
        int metadataId=0;
        while(true){
            int len=in.readInt();
            if(len==0)continue;
            if(len<1||len>65536)return;
            int command=in.readUnsignedByte();
            if(command==20&&len>=2){
                int extension=in.readUnsignedByte();
                byte[] payload=new byte[len-2];in.readFully(payload);
                String dictionary=new String(payload,StandardCharsets.ISO_8859_1);
                if(extension==0){
                    java.util.regex.Matcher id=java.util.regex.Pattern.compile("11:ut_metadatai([0-9]+)e").matcher(dictionary);
                    if(id.find())metadataId=Integer.parseInt(id.group(1));
                }else if(extension==1&&metadataId>0&&dictionary.contains("8:msg_typei0e")){
                    sendExtended(out,metadataId,ascii("d8:msg_typei1e5:piecei0e10:total_sizei"+info.length+"ee"),info);
                    metadataReplies++;
                }
                continue;
            }
            if(command!=6||len!=13){in.readFully(new byte[len-1]);continue;}
            int piece=in.readInt(),start=in.readInt(),count=in.readInt();
            if(piece!=0||start<0||count<1||count>content.length-start)return;
            out.writeInt(9+count);out.writeByte(7);out.writeInt(piece);out.writeInt(start);
            out.write(content,start,count);out.flush();blockReplies++;
        }
    }
    private static void sendExtended(DataOutputStream out,int id,byte[] message,byte[] data)throws IOException{
        out.writeInt(message.length+data.length+2);out.writeByte(20);out.writeByte(id);
        out.write(message);out.write(data);out.flush();
    }
    @Override public void close()throws IOException{server.close();}
}
