package app.maobu.fetch;

import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

/** Reads only the local document explicitly selected for the active player. */
final class LocalSubtitleDocuments {
    private static final int LIMIT = (int) LocalMediaIndex.MAX_SUBTITLE_BYTES;
    private static final String TOO_LARGE = "字幕文件不能超过 4 MB";
    static final String READ_FAILED = "无法读取所选字幕，请重新选择文件";

    private LocalSubtitleDocuments() {}

    static Intent picker() {
        return new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType("*/*").putExtra(Intent.EXTRA_LOCAL_ONLY, true)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    }

    static JSONObject read(ContentResolver resolver, Uri uri, String privateAuthority) throws Exception {
        if (!"content".equals(uri.getScheme()) || uri.getAuthority() == null
                || privateAuthority.equals(uri.getAuthority())) {
            throw new IOException("请通过系统文件选择器选择本地字幕");
        }
        String name = "";
        long size = -1;
        try (Cursor row = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE},
                null, null, null)) {
            if (row != null && row.moveToFirst()) {
                int nameColumn = row.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int sizeColumn = row.getColumnIndex(OpenableColumns.SIZE);
                if (nameColumn >= 0 && !row.isNull(nameColumn)) name = row.getString(nameColumn);
                if (sizeColumn >= 0 && !row.isNull(sizeColumn)) size = row.getLong(sizeColumn);
            }
        } catch (RuntimeException error) {
            throw new IOException(READ_FAILED, error);
        }
        if (size > LIMIT) throw new IOException(TOO_LARGE);
        if (size == 0) throw new IOException("字幕文件为空，请选择其他文件");
        String label = name.replaceAll("[\\p{Cc}\\p{Cf}]", "").trim();
        String ext = LocalPage.extOf(label);
        if (!supported(ext)) throw new IOException("请选择 SRT、VTT、ASS、SSA 或 TXT 字幕文件");
        InputStream selected;
        try { selected = resolver.openInputStream(uri); }
        catch (IOException | RuntimeException error) { throw new IOException(READ_FAILED, error); }
        label = label.substring(0, label.offsetByCodePoints(0, Math.min(160, label.codePointCount(0, label.length()))));
        return NativeEngine.args("name", label, "ext", ext, "content", readText(selected));
    }

    private static boolean supported(String ext) {
        return switch (ext) {
            case "srt", "vtt", "ass", "ssa", "txt" -> true;
            default -> false;
        };
    }

    static String readText(InputStream selected) throws IOException {
        byte[] bytes;
        try { bytes = DocumentActions.readBounded(selected, LIMIT, TOO_LARGE); }
        catch (IOException error) {
            throw new IOException(TOO_LARGE.equals(error.getMessage()) ? TOO_LARGE : READ_FAILED, error);
        }
        Charset charset = StandardCharsets.UTF_8;
        int start = 0;
        if (bytes.length >= 3 && bytes[0] == (byte) 0xef && bytes[1] == (byte) 0xbb && bytes[2] == (byte) 0xbf) {
            start = 3;
        } else if (bytes.length >= 2 && bytes[0] == (byte) 0xff && bytes[1] == (byte) 0xfe) {
            charset = StandardCharsets.UTF_16LE;
            start = 2;
        } else if (bytes.length >= 2 && bytes[0] == (byte) 0xfe && bytes[1] == (byte) 0xff) {
            charset = StandardCharsets.UTF_16BE;
            start = 2;
        }
        try {
            String text = charset.newDecoder().decode(ByteBuffer.wrap(bytes, start, bytes.length - start)).toString();
            if (text.trim().isEmpty()) throw new IOException("字幕文件为空，请选择其他文件");
            return text;
        } catch (CharacterCodingException error) {
            throw new IOException("字幕编码无效，请使用 UTF-8 或带 BOM 的 UTF-16", error);
        }
    }
}
