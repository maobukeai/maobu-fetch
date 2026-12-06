package app.maobu.fetch;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.Process;
import android.os.StatFs;
import android.os.SystemClock;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.util.UUID;
import org.json.JSONObject;

/** Imports a file explicitly selected after the user saves it in the official Telegram client. */
final class TelegramAttachmentImports {
    static final int PICK = 23;
    static final String DIRECTORY = "telegram-inbox";
    private static final int READ = Intent.FLAG_GRANT_READ_URI_PERMISSION;
    private static final long DATABASE_HEADROOM = 1024L * 1024L;
    private static final long HANDOFF_LIFETIME_MS = 15L * 60L * 1000L;
    private static final String FAILURE = "无法导入所选文件，请确认 Telegram 已保存完整附件，并检查手机空间后重试";
    private final MainActivity activity;
    private final SharedPreferences state;
    private int reply = -1;
    private String pickerMessage;
    private boolean writing;

    TelegramAttachmentImports(MainActivity activity) {
        this.activity = activity;
        state = activity.getSharedPreferences("telegram-attachment-import", Context.MODE_PRIVATE);
    }

    private String pending() {
        String message = state.getString("message", "");
        return TelegramPosts.isMessage(message) ? message : "";
    }

    private boolean remember(String message) {
        String clean = TelegramPosts.normalize(message);
        return TelegramPosts.isMessage(clean) && !writing && pickerMessage == null
                && state.edit().putString("message", clean).putLong("opened", SystemClock.elapsedRealtime()).commit();
    }

    boolean openOfficial(String message) {
        String clean = TelegramPosts.normalize(message);
        if (!TelegramPosts.isMessage(clean)) return TelegramPosts.open(activity, clean);
        String previous = pending();
        long opened = state.getLong("opened", 0);
        if (!remember(clean)) return false;
        if (TelegramPosts.open(activity, clean)) return true;
        if (previous.isEmpty()) clear();
        else state.edit().putString("message", previous).putLong("opened", opened).apply();
        return false;
    }

    JSONObject resume() throws Exception {
        String message = pending();
        return message.isEmpty() || writing || pickerMessage != null ? null
                : NativeEngine.args("text", message, "telegramResume", true);
    }

    void restore(Bundle saved) {
        if (saved == null) return;
        String message = saved.getString("telegramPickerMessage", "");
        if (!message.isEmpty() && message.equals(pending())) pickerMessage = message;
    }

    void save(Bundle saved) {
        if (pickerMessage != null) saved.putString("telegramPickerMessage", pickerMessage);
    }

    void cancel(int id, String message) {
        String clean = TelegramPosts.normalize(message);
        if (!TelegramPosts.isMessage(clean) || !clean.equals(pending()) || writing || pickerMessage != null) {
            activity.fail(id, "当前没有可取消的 Telegram 附件导入");
            return;
        }
        if (clear()) activity.done(id, true);
        else activity.fail(id, "无法清除待导入的 Telegram 消息，请重试");
    }

    void pick(int id, String message) {
        String clean = TelegramPosts.normalize(message);
        if (!TelegramPosts.isMessage(clean) || !clean.equals(pending())) {
            activity.fail(id, "请先在 Telegram 客户端打开这条消息并保存附件");
            return;
        }
        if (writing || pickerMessage != null) {
            activity.fail(id, "请先完成当前 Telegram 附件导入");
            return;
        }
        pickerMessage = clean;
        reply = id;
        try {
            activity.startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE).setType("*/*").addFlags(READ), PICK);
        } catch (RuntimeException unavailable) {
            pickerMessage = null;
            reply = -1;
            activity.fail(id, "手机上没有可用的文件选择器");
        }
    }

    void result(int result, Intent selection) {
        String message = pickerMessage;
        int callback = reply;
        pickerMessage = null;
        reply = -1;
        if (message == null) return;
        if (result != Activity.RESULT_OK || selection == null || selection.getData() == null) {
            if (callback >= 0) activity.done(callback, null);
            else showPending();
            return;
        }
        Uri uri = selection.getData();
        if (!isGrantedFile(activity, uri) || !message.equals(pending())) {
            report(callback, false);
            return;
        }
        writing = true;
        activity.io.execute(() -> importFile(callback, message, uri));
    }

    private static boolean isGrantedFile(Context context, Uri uri) {
        return "content".equals(uri.getScheme()) && uri.getAuthority() != null
                && !(context.getPackageName() + ".files").equals(uri.getAuthority())
                && context.checkUriPermission(uri, Process.myPid(), Process.myUid(), READ) == PackageManager.PERMISSION_GRANTED;
    }

    private void showPending() {
        try {
            JSONObject entry = resume();
            if (entry != null) activity.deliver(entry);
        } catch (Exception error) { activity.documentNotice(FAILURE); }
    }

    private boolean clear() { return state.edit().remove("message").remove("opened").commit(); }

    long recentHandoff() {
        long opened = state.getLong("opened", 0);
        long age = SystemClock.elapsedRealtime() - opened;
        return opened > 0 && age >= 0 && age <= HANDOFF_LIFETIME_MS && !pending().isEmpty() ? opened : 0;
    }

    void clearSharedHandoff(long opened) {
        if (opened > 0 && opened == recentHandoff() && !writing && pickerMessage == null && !clear()) {
            activity.documentNotice("附件已导入，未能清除待导入提示");
        }
    }

    private void importFile(int callback, String message, Uri uri) {
        boolean success;
        try {
            importAttachment(activity, uri, message);
            success = true;
        } catch (Exception failure) {
            success = false;
        }
        boolean imported = success;
        activity.runOnUiThread(() -> {
            writing = false;
            if (imported && !clear()) activity.documentNotice("附件已导入，未能清除待导入提示");
            report(callback, imported);
            if (!imported && callback < 0) showPending();
        });
    }

    static JSONObject importAttachment(MainActivity activity, Uri uri, String message) throws Exception {
        TransferRuntime.init(activity.getApplicationContext());
        return importFromResolver(activity.getContentResolver(), stagingDirectory(activity), uri, message,
                () -> activity.documentNotice("暂存附件未能清理，请重启应用后检查剩余空间"));
    }

    static JSONObject importFromResolver(ContentResolver resolver, File directory, Uri uri, String message,
            Runnable cleanupNotice) throws Exception {
        boolean success = false;
        boolean submitted = false;
        File part = null;
        try {
            String filename = "";
            long expected = -1;
            try (Cursor cursor = resolver.query(uri,
                    new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null)) {
                if (cursor != null && cursor.moveToFirst()) {
                    int nameColumn = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    int sizeColumn = cursor.getColumnIndex(OpenableColumns.SIZE);
                    if (nameColumn >= 0 && !cursor.isNull(nameColumn)) filename = cursor.getString(nameColumn);
                    if (sizeColumn >= 0 && !cursor.isNull(sizeColumn)) expected = cursor.getLong(sizeColumn);
                    if (expected <= 0) expected = -1;
                }
            }
            if (filename == null || filename.trim().isEmpty()) {
                filename = fallbackFilename(resolver, uri);
            }
            if (filename == null || filename.trim().isEmpty() || filename.length() > 1024) throw new IOException(FAILURE);
            long capacity = Math.max(0, new StatFs(directory.getPath()).getAvailableBytes() - DATABASE_HEADROOM);
            if (expected > 0 && expected > capacity) throw new IOException(FAILURE);
            part = new File(directory, UUID.randomUUID() + ".part");
            if (!part.createNewFile()) throw new IOException(FAILURE);
            long size;
            try (InputStream input = resolver.openInputStream(uri)) {
                size = copyVerified(input, part, expected, capacity);
            }
            final JSONObject request = NativeEngine.args("staged_name", part.getName(), "filename", filename, "size", size);
            if (message != null) request.put("message_url", message);
            submitted = true;
            JSONObject task = (JSONObject) NativeEngine.run(
                    message == null ? "telegram_import_shared_file" : "telegram_import_file", request);
            success = true;
            return task;
        } finally {
            if (part != null && (!submitted || success)) {
                try { Files.deleteIfExists(part.toPath()); }
                catch (IOException cleanup) { cleanupNotice.run(); }
            }
        }
    }

    static String fallbackFilename(ContentResolver resolver, Uri uri) {
        String segment = uri.getLastPathSegment();
        if (segment != null) {
            int slash = Math.max(segment.lastIndexOf('/'), segment.lastIndexOf(':'));
            String candidate = (slash >= 0 ? segment.substring(slash + 1) : segment).trim();
            if (!candidate.isEmpty() && !candidate.equals(".") && !candidate.equals("..") && candidate.length() <= 255) {
                return candidate;
            }
        }
        String mime = resolver.getType(uri);
        String ext = android.webkit.MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
        return (ext != null && !ext.isEmpty()) ? ("telegram-attachment." + ext) : "telegram-attachment.bin";
    }

    static File stagingDirectory(Context context) throws IOException {
        File data = context.getFilesDir().getCanonicalFile();
        File directory = new File(data, DIRECTORY);
        if (!directory.getCanonicalFile().equals(directory)) throw new IOException(FAILURE);
        Files.createDirectories(directory.toPath());
        return directory;
    }

    static long copyVerified(InputStream input, File part, long expected, long capacity) throws IOException {
        if (input == null || capacity <= 0 || (expected > 0 && expected > capacity)) throw new IOException(FAILURE);
        long size = 0;
        byte[] buffer = new byte[131072];
        try (FileOutputStream output = new FileOutputStream(part)) {
            for (int read; (read = input.read(buffer)) != -1;) {
                if (read > capacity - size || (expected > 0 && read > expected - size)) throw new IOException(FAILURE);
                output.write(buffer, 0, read);
                size += read;
            }
            if (size == 0 || (expected > 0 && size != expected)) throw new IOException(FAILURE);
            output.getFD().sync();
        }
        return size;
    }

    private void report(int id, boolean ok) {
        if (id < 0 || activity.isDestroyed()) activity.documentNotice(ok ? "Telegram 附件已导入下载列表" : FAILURE);
        else if (ok) activity.done(id, true);
        else activity.fail(id, FAILURE);
    }
}
