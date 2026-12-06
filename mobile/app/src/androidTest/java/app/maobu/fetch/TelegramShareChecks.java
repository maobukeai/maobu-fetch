package app.maobu.fetch;

import android.content.ClipData;
import android.content.ContentProvider;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ProviderInfo;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import org.json.JSONObject;

/** Checks native share boundaries and imports a fixture through the same staging path as ACTION_SEND. */
final class TelegramShareChecks {
    private static final String TELEGRAM = "org.telegram.messenger";
    private static final Uri FIRST = Uri.parse("content://" + TELEGRAM + ".provider/media/example.pdf");
    private static final Uri SECOND = Uri.parse("content://" + TELEGRAM + ".provider/media/another.pdf");
    private static final String TEST_AUTHORITY = "app.maobu.fetch.share.fixture";
    private static final Uri TEST_FILE = Uri.parse("content://" + TEST_AUTHORITY + "/sample");
    private static final String PDF_SHA = "3df79d34abbca99308e79cb94461c1893582604d68329a41fd4bec1885e6adb4";

    static void verify(Context context, File data, Bundle options, Bundle result) throws Exception {
        verifyIntents();
        verifyOwners(context);
        result.putBoolean("share_boundaries", true);
        if (Build.VERSION.SDK_INT >= 29) verifyFile(context, data, options, result);
    }

    private static void verifyIntents() {
        Intent text = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "https://t.me/test/1");
        EngineSmokeRunner.check(TelegramSharedAttachments.streams(text, false).isEmpty(), "链接分享被判定为附件");
        Intent first = new Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_STREAM, FIRST);
        EngineSmokeRunner.check(TelegramSharedAttachments.streams(first, false).equals(Arrays.asList(FIRST)), "文件分享丢失 URI");
        ArrayList<Uri> repeated = new ArrayList<>(Arrays.asList(FIRST, SECOND, FIRST));
        Intent multiple = new Intent(Intent.ACTION_SEND_MULTIPLE).putParcelableArrayListExtra(Intent.EXTRA_STREAM, repeated);
        EngineSmokeRunner.check(TelegramSharedAttachments.streams(multiple, true).equals(Arrays.asList(FIRST, SECOND)),
                "批量 URI 重复导入或顺序改变");
        ClipData clip = ClipData.newRawUri("file", FIRST);
        clip.addItem(new ClipData.Item(SECOND));
        Intent onlyClip = new Intent(Intent.ACTION_SEND_MULTIPLE);
        onlyClip.setClipData(clip);
        EngineSmokeRunner.check(TelegramSharedAttachments.streams(onlyClip, true).equals(Arrays.asList(FIRST, SECOND)), "丢失 ClipData URI");
        mustReject(() -> TelegramSharedAttachments.streams(onlyClip, false));
        for (int i = 0; i < 31; i++) repeated.add(FIRST);
        mustReject(() -> TelegramSharedAttachments.streams(multiple, true));
        mustReject(() -> TelegramSharedAttachments.streams(new Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_STREAM, "invalid"), false));
    }

    private static void verifyOwners(Context context) {
        ProviderInfo official = new ProviderInfo();
        official.authority = FIRST.getAuthority();
        official.packageName = TELEGRAM;
        official.name = "androidx.core.content.FileProvider";
        official.grantUriPermissions = true;
        EngineSmokeRunner.check(TelegramSharedAttachments.isOfficialProvider(FIRST, official), "官方 FileProvider 验证失败");
        EngineSmokeRunner.check(!TelegramSharedAttachments.canRead(context, FIRST), "没有授权的 Telegram URI 获得权限");
        EngineSmokeRunner.check(!TelegramSharedAttachments.isOfficialProvider(TEST_FILE, official), "陌生的 provider 被接受");
        EngineSmokeRunner.check(!TelegramSharedAttachments.isOfficialProvider(FIRST.buildUpon().appendQueryParameter("duplicate", "1").build(), official),
                "FileProvider 路径之外的 URI 被接受");
        official.exported = true;
        EngineSmokeRunner.check(!TelegramSharedAttachments.isOfficialProvider(FIRST, official), "导出的 provider 被接受");
        official.exported = false;
        official.packageName = "app.foreign.test";
        EngineSmokeRunner.check(!TelegramSharedAttachments.isOfficialProvider(FIRST, official), "冒用 authority 的包被接受");
        Uri groupUri = Uri.parse("content://org.telegram.group.provider/media/example.pdf");
        ProviderInfo groupProvider = new ProviderInfo();
        groupProvider.authority = groupUri.getAuthority();
        groupProvider.packageName = "org.telegram.group";
        groupProvider.name = "androidx.core.content.FileProvider";
        groupProvider.grantUriPermissions = true;
        EngineSmokeRunner.check(TelegramSharedAttachments.isOfficialProvider(groupUri, groupProvider), "org.telegram.group FileProvider 验证失败");
    }

    private static void mustReject(Runnable invalid) {
        try { invalid.run(); }
        catch (IllegalArgumentException rejected) { return; }
        throw new AssertionError("无效的分享请求被接受");
    }

    @android.annotation.TargetApi(29)
    private static void verifyFile(Context context, File data, Bundle options, Bundle result) throws Exception {
        File inbox = new File(data, TelegramAttachmentImports.DIRECTORY);
        Files.createDirectories(inbox.toPath());
        File source = new File(data, "share-input");
        boolean cached = "yes".equals(options.getString("cached_pdf"));
        boolean online = "yes".equals(options.getString("online"));
        boolean pdf = cached || online;
        String name = pdf ? "Telegram 分享实测.pdf" : "Telegram 分享测试.txt";
        if (cached) copyCachedPdf(context, source);
        else if (online) TelegramImportChecks.fetchTestPdf(source);
        else Files.write(source.toPath(), "Telegram shared file fixture".getBytes(StandardCharsets.UTF_8));
        String digest = PublicPostChecks.digest(source);
        EngineSmokeRunner.check(!pdf || (source.length() == 13264L && PDF_SHA.equals(digest)), "实测 PDF 校验失败");
        ContentResolver resolver = fixtureResolver(context, source, name, source.length());
        JSONObject task = TelegramAttachmentImports.importFromResolver(resolver, inbox, TEST_FILE, null,
                () -> { throw new AssertionError("共享附件暂存未清理"); });
        String id = task.getString("id");
        try {
            EngineSmokeRunner.check("telegram-authorized".equals(task.getString("source")) && "".equals(task.getString("url")),
                    "共享附件任务不应生成一条消息地址");
            File file = EngineSmokeRunner.awaitFile(id);
            EngineSmokeRunner.check(name.equals(file.getName()) && file.length() == source.length()
                    && digest.equals(PublicPostChecks.digest(file)) && inbox.list().length == 0, "共享附件导入后文件不一致");
            result.putLong("bytes", file.length());
            result.putString("sha256", digest);
            result.putString("fixture", cached ? "cached_w3c_pdf" : online ? "live_w3c_pdf" : "synthetic_text");
            result.putBoolean("source_uri_not_persisted", true);
        } finally {
            EngineSmokeRunner.call("task_remove", "id", id, "deleteFiles", true);
        }
        // Verify ContentProviders reporting SIZE=0 (streaming/virtual Telegram attachments) still import cleanly.
        ContentResolver zeroSizeResolver = fixtureResolver(context, source, "zero-size-" + name, 0L);
        JSONObject zeroTask = TelegramAttachmentImports.importFromResolver(zeroSizeResolver, inbox, TEST_FILE, null,
                () -> { throw new AssertionError("零大小元数据共享附件暂存未清理"); });
        String zeroId = zeroTask.getString("id");
        try {
            File zeroFile = EngineSmokeRunner.awaitFile(zeroId);
            EngineSmokeRunner.check(zeroFile.length() == source.length()
                    && digest.equals(PublicPostChecks.digest(zeroFile)), "SIZE=0 共享附件导入校验失败");
            result.putBoolean("zero_size_metadata_import", true);
        } finally {
            EngineSmokeRunner.call("task_remove", "id", zeroId, "deleteFiles", true);
            Files.deleteIfExists(source.toPath());
        }
    }

    private static void copyCachedPdf(Context context, File output) throws Exception {
        File cache = context.getExternalCacheDir();
        EngineSmokeRunner.check(cache != null, "测试应用缓存不可用");
        File pdf = new File(cache, "maobu-w3c-telegram-check.pdf");
        EngineSmokeRunner.check(pdf.isFile() && pdf.length() == 13264L && PDF_SHA.equals(PublicPostChecks.digest(pdf)),
                "测试目录的 W3C PDF 不完整或校验不一致");
        Files.copy(pdf.toPath(), output.toPath());
    }

    @android.annotation.TargetApi(29)
    private static ContentResolver fixtureResolver(Context context, File source, String name, long reportedSize) {
        ContentProvider provider = new ContentProvider() {
            @Override public boolean onCreate() { return true; }
            @Override public String getType(Uri uri) { return "application/octet-stream"; }
            @Override public Cursor query(Uri uri, String[] columns, String selection, String[] args, String sort) {
                MatrixCursor row = new MatrixCursor(new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE});
                row.addRow(new Object[]{name, reportedSize});
                return row;
            }
            @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
                if (!TEST_FILE.equals(uri) || !"r".equals(mode)) throw new FileNotFoundException();
                return ParcelFileDescriptor.open(source, ParcelFileDescriptor.MODE_READ_ONLY);
            }
            @Override public Uri insert(Uri u, ContentValues v) { throw new UnsupportedOperationException(); }
            @Override public int update(Uri u, ContentValues v, String s, String[] a) { throw new UnsupportedOperationException(); }
            @Override public int delete(Uri u, String s, String[] a) { throw new UnsupportedOperationException(); }
        };
        ProviderInfo fixture = new ProviderInfo();
        fixture.authority = TEST_AUTHORITY;
        fixture.applicationInfo = context.getApplicationInfo();
        provider.attachInfo(context, fixture);
        return ContentResolver.wrap(provider);
    }
}
