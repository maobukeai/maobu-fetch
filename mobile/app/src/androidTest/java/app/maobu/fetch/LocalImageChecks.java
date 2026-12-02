package app.maobu.fetch;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Arrays;
import java.util.Collections;
import java.util.Map;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

final class LocalImageChecks {
    private LocalImageChecks() {}

    static void verify(Context context, Bundle result) throws Exception {
        Intent picker = LocalImages.picker();
        EngineSmokeRunner.check(Intent.ACTION_OPEN_DOCUMENT.equals(picker.getAction()) && "image/*".equals(picker.getType())
                        && picker.getBooleanExtra(Intent.EXTRA_LOCAL_ONLY, false) && picker.getBooleanExtra(Intent.EXTRA_ALLOW_MULTIPLE, false)
                        && picker.getFlags() == Intent.FLAG_GRANT_READ_URI_PERMISSION,
                "图片选择器应请求本机图片的只读访问并支持多选");
        result.putBoolean("localImagePicker", true);
        if (Build.VERSION.SDK_INT < 29) return;

        ContentResolver resolver = context.getContentResolver();
        LocalImages images = new LocalImages(resolver, context.getPackageName());
        Uri first = null, second = null;
        try {
            byte[] red = sample(Color.RED), blue = sample(Color.BLUE);
            first = publish(resolver, red);
            second = publish(resolver, blue);
            ClipData multiple = ClipData.newRawUri("fixture", first);
            multiple.addItem(new ClipData.Item(first));
            multiple.addItem(new ClipData.Item(second));
            multiple.addItem(new ClipData.Item(Uri.parse("https://fixture.invalid/forbidden.png")));
            Intent selection = new Intent().setData(first);
            selection.setClipData(multiple);
            JSONObject picked = images.register(selection);
            JSONArray items = picked.getJSONArray("items");
            EngineSmokeRunner.check(items.length() == 2 && picked.getInt("skipped") == 1 && !items.toString().contains("content://"),
                    "只公布已选本机图片的不透明引用，并拒绝非内容 URI");

            LocalPage page = new LocalPage(context, images);
            JSONObject one = items.getJSONObject(0), two = items.getJSONObject(1);
            assertBytes(page, one, red);
            assertBytes(page, two, blue);
            EngineSmokeRunner.check(request(page, one.getString("url"), true).getStatusCode() == 404,
                    "本地图集只允许在可信页面作为图片资源读取");
            images.release(new JSONArray().put(one.getString("token")));
            EngineSmokeRunner.check(request(page, one.getString("url"), false).getStatusCode() == 404, "已释放的图片不得再次读取");
            assertBytes(page, two, blue);

            JSONObject single = images.register(new Intent().setData(first)).getJSONArray("items").getJSONObject(0);
            assertBytes(page, single, red);
            EngineSmokeRunner.check(request(page, two.getString("url"), false).getStatusCode() == 404, "新图集应撤销此前的访问");
            images.close();
            EngineSmokeRunner.check(request(page, single.getString("url"), false).getStatusCode() == 404, "关闭图集应撤销当前访问");
            result.putString("localImageGallery", "从 MediaStore 单选及多选，校验两张图片字节、同源响应与离开后的撤销");
        } finally {
            images.close();
            if (first != null) resolver.delete(first, null, null);
            if (second != null) resolver.delete(second, null, null);
        }
    }

    private static byte[] sample(int color) {
        Bitmap bitmap = Bitmap.createBitmap(7, 5, Bitmap.Config.ARGB_8888);
        try (ByteArrayOutputStream png = new ByteArrayOutputStream()) {
            bitmap.eraseColor(color);
            EngineSmokeRunner.check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, png), "无法生成图片夹具");
            return png.toByteArray();
        } catch (IOException impossible) { throw new AssertionError(impossible); }
        finally { bitmap.recycle(); }
    }

    private static Uri publish(ContentResolver resolver, byte[] sample) throws IOException {
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, "maobu-local-image-" + UUID.randomUUID() + ".png");
        values.put(MediaStore.MediaColumns.MIME_TYPE, "image/png");
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, "Pictures/MaobuFetchFixture");
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
        if (uri == null) throw new IOException("无法为设备测试创建图片");
        try {
            try (OutputStream output = resolver.openOutputStream(uri, "w")) {
                if (output == null) throw new IOException("无法写入图片夹具");
                output.write(sample);
            }
            ContentValues publication = new ContentValues();
            publication.put(MediaStore.MediaColumns.IS_PENDING, 0);
            if (resolver.update(uri, publication, null, null) != 1) throw new IOException("无法发布图片夹具");
            return uri;
        } catch (IOException | RuntimeException error) {
            resolver.delete(uri, null, null);
            throw error;
        }
    }

    private static void assertBytes(LocalPage page, JSONObject item, byte[] expected) throws Exception {
        WebResourceResponse response = request(page, item.getString("url"), false);
        EngineSmokeRunner.check(response.getStatusCode() == 200 && "image/png".equals(response.getMimeType())
                        && "no-store".equals(response.getResponseHeaders().get("Cache-Control")), "图片响应应限制为不缓存的原图");
        try (InputStream input = response.getData(); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[128];
            for (int count; (count = input.read(buffer)) >= 0;) output.write(buffer, 0, count);
            EngineSmokeRunner.check(Arrays.equals(output.toByteArray(), expected), "实际图片应与所选项字节一致");
        }
    }

    private static WebResourceResponse request(LocalPage page, String url, boolean mainFrame) {
        return page.shouldInterceptRequest(null, new WebResourceRequest() {
            @Override public Uri getUrl() { return Uri.parse(url); }
            @Override public boolean isForMainFrame() { return mainFrame; }
            @Override public boolean isRedirect() { return false; }
            @Override public boolean hasGesture() { return false; }
            @Override public String getMethod() { return "GET"; }
            @Override public Map<String, String> getRequestHeaders() { return Collections.emptyMap(); }
        });
    }
}
