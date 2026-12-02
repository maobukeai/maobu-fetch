package app.maobu.fetch;

import android.graphics.Bitmap;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;

final class VideoFrame {
    static final int MAX_EDGE = 1920;
    private static final int MAX_PNG_BYTES = 12 * 1024 * 1024;
    private static final long PNG_SIGNATURE = 0x89504e470d0a1a0aL;
    private static final int IHDR = 0x49484452;

    private VideoFrame() {}

    static byte[] encode(Bitmap bitmap) throws IOException {
        try {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            if (!bitmap.compress(Bitmap.CompressFormat.PNG, 100, output)) throw new IOException("无法编码视频画面");
            return validate(output.toByteArray());
        } finally { bitmap.recycle(); }
    }

    static byte[] decode(String encoded) throws IOException {
        if (encoded == null || encoded.length() > (MAX_PNG_BYTES * 4 / 3 + 4)) throw new IOException("截图超过 12 MB");
        try { return validate(Base64.decode(encoded, Base64.NO_WRAP)); }
        catch (IllegalArgumentException invalid) { throw new IOException("截图格式无效"); }
    }

    private static byte[] validate(byte[] png) throws IOException {
        if (png.length < 33 || png.length > MAX_PNG_BYTES) throw new IOException("截图格式无效或超过 12 MB");
        ByteBuffer header = ByteBuffer.wrap(png);
        if (header.getLong() != PNG_SIGNATURE || header.getInt() != 13 || header.getInt() != IHDR)
            throw new IOException("截图必须为 PNG 图片");
        int width = header.getInt(), height = header.getInt();
        if (width < 1 || height < 1 || width > MAX_EDGE || height > MAX_EDGE) throw new IOException("截图尺寸超出范围");
        return png;
    }
}
