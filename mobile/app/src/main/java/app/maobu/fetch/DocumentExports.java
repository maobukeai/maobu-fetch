package app.maobu.fetch;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Process;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/** The system picker owns the destination. The download database owns the source. */
final class DocumentExports {
    private static final int WRITE = Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
    private static final String ERROR = "文件导出未完成，请检查目标位置的权限和剩余空间后重试";
    private static final ExecutorService writer = Executors.newSingleThreadExecutor();

    private static SharedPreferences journal(Context context) {
        return context.getSharedPreferences("pending-document-exports", Context.MODE_PRIVATE);
    }

    static synchronized void start(MainActivity activity, int reply, String task, String member, Intent choice) {
        Context context = activity.getApplicationContext();
        Uri uri = choice.getData();
        boolean tookGrant = false;
        try {
            if (uri == null || !"content".equals(uri.getScheme()) || uri.getAuthority() == null
                    || (context.getPackageName() + ".files").equals(uri.getAuthority())
                    || (choice.getFlags() & WRITE) == 0 || !canWrite(context, uri)) {
                throw new IOException("所选位置不可写");
            }
            if ((choice.getFlags() & Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION) != 0) {
                try {
                    context.getContentResolver().takePersistableUriPermission(uri, WRITE);
                    tookGrant = true;
                } catch (SecurityException temporaryOnly) {
                    if (!canWrite(context, uri)) throw temporaryOnly;
                }
            }
            JSONObject item = new JSONObject().put("task", task).put("member", member)
                    .put("destination", uri.toString()).put("grant", tookGrant);
            String key = UUID.randomUUID().toString();
            if (!journal(context).edit().putString(key, item.toString()).commit()) throw new IOException("保存导出状态失败");
            writer.execute(() -> write(activity, reply, key));
        } catch (Exception failure) {
            if (tookGrant && !hasPendingDestination(journal(context), uri)) release(context, uri);
            report(activity, reply, false, "", 0L);
        }
    }

    static void recover(MainActivity activity) {
        for (String key : journal(activity).getAll().keySet()) {
            writer.execute(() -> write(activity, -1, key));
        }
    }

    private static boolean canWrite(Context context, Uri uri) {
        return context.checkUriPermission(uri, Process.myPid(), Process.myUid(), WRITE) == PackageManager.PERMISSION_GRANTED;
    }

    private static void write(MainActivity activity, int reply, String key) {
        Context context = activity.getApplicationContext();
        SharedPreferences pending = journal(context);
        String stored = pending.getString(key, null);
        if (stored == null) return;
        Uri destination = null;
        boolean grant = false, complete = false;
        String wholeTask = null;
        long completedAt = 0L;
        String exportedName = "";
        long exportedSize = 0L;
        try {
            JSONObject item = new JSONObject(stored);
            destination = Uri.parse(item.getString("destination"));
            grant = item.getBoolean("grant");
            if (!canWrite(context, destination)) throw new IOException("写入授权已失效");
            TransferRuntime.init(context);
            JSONObject ref = new JSONObject().put("id", item.getString("task"));
            if (item.has("member")) ref.put("relative", item.getString("member"));
            else {
                wholeTask = item.getString("task");
                JSONObject task = TransferRuntime.task(wholeTask);
                if (task != null) completedAt = task.optLong("completed_at", 0L);
            }
            File file = new File((String)NativeEngine.run("task_file_path", ref)).getCanonicalFile();
            DownloadProvider.uriFor(context, file);
            try (FileInputStream in = new FileInputStream(file);
                 OutputStream out = context.getContentResolver().openOutputStream(destination, "wt")) {
                if (out == null) throw new IOException("无法写入所选位置");
                long size = in.getChannel().size(), copied = 0;
                byte[] buf = new byte[131072];
                for (int n; (n = in.read(buf)) != -1;) { out.write(buf, 0, n); copied += n; }
                out.flush();
                if (size != copied) throw new IOException("下载文件长度已变化");
                exportedSize = copied;
            }
            exportedName = queryDisplayName(context, destination, file.getName());
            scanExportedMedia(context, destination, exportedName);
            complete = true;
        } catch (Exception error) {
            complete = false;
        } finally {
            boolean cleared;
            synchronized (DocumentExports.class) {
                cleared = pending.edit().remove(key).commit();
                if (grant && destination != null && !hasPendingDestination(pending, destination)) release(context, destination);
            }
            if (complete && cleared && wholeTask != null) TransferRuntime.manualExportSucceeded(context, wholeTask, completedAt);
            report(activity, reply, complete && cleared, exportedName, exportedSize);
        }
    }

    private static String queryDisplayName(Context context, Uri uri, String fallback) {
        try (Cursor cursor = context.getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) {
                String name = cursor.getString(0);
                if (name != null && !name.trim().isEmpty()) return name.trim();
            }
        } catch (Exception ignored) { /* Provider may omit display name metadata. */ }
        return fallback;
    }

    /** Refreshes Android MediaStore visibility when the destination maps to primary shared storage. */
    private static void scanExportedMedia(Context context, Uri destination, String fileName) {
        try {
            if (!"com.android.externalstorage.documents".equals(destination.getAuthority())) return;
            String docId = DocumentsContract.getDocumentId(destination);
            if (docId == null || !docId.startsWith("primary:")) return;
            String rel = docId.substring("primary:".length());
            if (rel.isEmpty() || rel.contains("..")) return;
            File root = Environment.getExternalStorageDirectory().getCanonicalFile();
            File target = new File(root, rel).getCanonicalFile();
            if (!target.getPath().startsWith(root.getPath() + File.separator)) return;
            String mime = DownloadProvider.mime(fileName);
            MediaScannerConnection.scanFile(context, new String[]{target.getPath()}, new String[]{mime}, null);
        } catch (Exception ignored) { /* System DocumentsProvider already indexes SAF files on modern Android. */ }
    }

    private static boolean hasPendingDestination(SharedPreferences pending, Uri uri) {
        for (Object saved : pending.getAll().values()) {
            try { if (uri.toString().equals(new JSONObject((String)saved).optString("destination"))) return true; }
            catch (Exception invalid) { /* Invalid entries cannot own this grant. */ }
        }
        return false;
    }

    private static void release(Context context, Uri uri) {
        try { context.getContentResolver().releasePersistableUriPermission(uri, WRITE); }
        catch (SecurityException revoked) { /* The document provider already revoked this grant. */ }
    }

    private static void report(MainActivity activity, int reply, boolean ok, String name, long size) {
        activity.runOnUiThread(() -> {
            String successText = name == null || name.isEmpty() ? "文件已另存" : "已另存：" + name;
            if (reply < 0 || activity.isDestroyed()) activity.documentNotice(ok ? successText : ERROR);
            else if (ok) {
                try { activity.done(reply, NativeEngine.args("name", name, "size", size)); }
                catch (Exception ignored) { activity.done(reply, true); }
            }
            else activity.fail(reply, ERROR);
        });
    }

    static String copyToMediaStoreDownloads(Context context, String folder, String sub, File src, String name, String collision) throws Exception {
        if (Build.VERSION.SDK_INT < 29) return "应用下载目录/" + name;
        ContentResolver cr = context.getContentResolver();
        String relPath = Environment.DIRECTORY_DOWNLOADS + "/" + folder + (sub.isEmpty() ? "" : "/" + sub) + "/";
        String finalName = name;
        Uri existing = findMediaStoreItem(cr, relPath, finalName);
        if (existing != null) {
            if ("skip".equals(collision)) return relPath + finalName;
            if ("overwrite".equals(collision)) {
                try { cr.delete(existing, null, null); } catch (SecurityException ignored) { finalName = uniqueMediaName(cr, relPath, name); }
            } else finalName = uniqueMediaName(cr, relPath, name);
        }
        ContentValues values = new ContentValues();
        values.put(MediaStore.Downloads.DISPLAY_NAME, finalName);
        values.put(MediaStore.Downloads.MIME_TYPE, DownloadProvider.mime(finalName));
        values.put(MediaStore.Downloads.RELATIVE_PATH, relPath);
        values.put(MediaStore.Downloads.IS_PENDING, 1);
        Uri item = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (item == null) throw new IOException("无法写入系统下载目录");
        try {
            copyStream(src, cr.openOutputStream(item, "w"));
            ContentValues done = new ContentValues();
            done.put(MediaStore.Downloads.IS_PENDING, 0);
            if (cr.update(item, done, null, null) != 1) throw new IOException("无法发布已另存的文件");
        } catch (Exception e) { cr.delete(item, null, null); throw e; }
        String actualName = queryDisplayName(context, item, finalName);
        return relPath + actualName;
    }

    static String copyToSafTree(Context context, Uri treeUri, String label, String sub, File src, String name, String collision) throws Exception {
        ContentResolver cr = context.getContentResolver();
        String rootId = DocumentsContract.getTreeDocumentId(treeUri);
        String dirId = sub.isEmpty() ? rootId : ensureSafSubdir(cr, treeUri, rootId, sub);
        Map<String, String> existing = listSafChildren(cr, treeUri, dirId);
        String finalName = name;
        if (existing.containsKey(finalName.toLowerCase(Locale.ROOT))) {
            if ("skip".equals(collision)) return formatSavedLocation(label, sub, finalName);
            if ("overwrite".equals(collision)) {
                String oldId = existing.get(finalName.toLowerCase(Locale.ROOT));
                try { DocumentsContract.deleteDocument(cr, DocumentsContract.buildDocumentUriUsingTree(treeUri, oldId)); }
                catch (Exception ignored) { finalName = nextUniqueName(existing.keySet(), name); }
            } else finalName = nextUniqueName(existing.keySet(), name);
        }
        Uri parent = DocumentsContract.buildDocumentUriUsingTree(treeUri, dirId);
        Uri created = DocumentsContract.createDocument(cr, parent, DownloadProvider.mime(finalName), finalName);
        if (created == null) throw new IOException("无法在目标目录创建文件");
        try { copyStream(src, cr.openOutputStream(created, "wt")); }
        catch (Exception e) { try { DocumentsContract.deleteDocument(cr, created); } catch (Exception ignored) {} throw e; }
        String actualName = queryDisplayName(context, created, finalName);
        scanExportedMedia(context, created, actualName);
        return formatSavedLocation(label, sub, actualName);
    }

    private static String ensureSafSubdir(ContentResolver cr, Uri treeUri, String parentId, String sub) throws Exception {
        String existing = listSafChildren(cr, treeUri, parentId).get(sub.toLowerCase(Locale.ROOT));
        if (existing != null) return existing;
        Uri dir = DocumentsContract.createDocument(cr, DocumentsContract.buildDocumentUriUsingTree(treeUri, parentId),
                DocumentsContract.Document.MIME_TYPE_DIR, sub);
        return dir == null ? parentId : DocumentsContract.getDocumentId(dir);
    }

    private static Map<String, String> listSafChildren(ContentResolver cr, Uri treeUri, String parentId) {
        Map<String, String> map = new HashMap<>();
        try (Cursor c = cr.query(DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentId),
                new String[]{DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME}, null, null, null)) {
            while (c != null && c.moveToNext()) {
                String id = c.getString(0), n = c.getString(1);
                if (id != null && n != null) map.put(n.toLowerCase(Locale.ROOT), id);
            }
        } catch (RuntimeException ignored) {}
        return map;
    }

    private static Uri findMediaStoreItem(ContentResolver cr, String relPath, String name) {
        if (Build.VERSION.SDK_INT < 29) return null;
        String sel = MediaStore.Downloads.RELATIVE_PATH + "=? AND " + MediaStore.Downloads.DISPLAY_NAME + "=?";
        try (Cursor c = cr.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI, new String[]{MediaStore.Downloads._ID}, sel, new String[]{relPath, name}, null)) {
            if (c != null && c.moveToFirst()) return Uri.withAppendedPath(MediaStore.Downloads.EXTERNAL_CONTENT_URI, String.valueOf(c.getLong(0)));
        } catch (RuntimeException ignored) {}
        return null;
    }

    private static String uniqueMediaName(ContentResolver cr, String relPath, String name) {
        int dot = name.lastIndexOf('.');
        String stem = dot > 0 ? name.substring(0, dot) : name, ext = dot > 0 ? name.substring(dot) : "";
        for (int i = 1; i <= 99; i++) {
            String cand = stem + " (" + i + ")" + ext;
            if (findMediaStoreItem(cr, relPath, cand) == null) return cand;
        }
        return stem + "-" + System.currentTimeMillis() + ext;
    }

    private static String nextUniqueName(Set<String> lowerNames, String name) {
        int dot = name.lastIndexOf('.');
        String stem = dot > 0 ? name.substring(0, dot) : name, ext = dot > 0 ? name.substring(dot) : "";
        for (int i = 1; i <= 99; i++) {
            String cand = stem + " (" + i + ")" + ext;
            if (!lowerNames.contains(cand.toLowerCase(Locale.ROOT))) return cand;
        }
        return stem + "-" + System.currentTimeMillis() + ext;
    }

    private static void copyStream(File src, OutputStream out) throws IOException {
        if (out == null) throw new IOException("无法打开目标写入流");
        try (OutputStream target = out; FileInputStream in = new FileInputStream(src)) {
            long expected = in.getChannel().size();
            long copied = 0;
            byte[] buf = new byte[131072];
            for (int n; (n = in.read(buf)) != -1;) {
                target.write(buf, 0, n);
                copied += n;
            }
            target.flush();
            if (copied != expected) throw new IOException("下载文件长度已变化");
        }
    }

    private static String formatSavedLocation(String label, String sub, String name) {
        String base = (label == null || label.isEmpty()) ? "Download/MaobuFetch" : label.replaceAll("/+$", "");
        return sub.isEmpty() ? (base + "/" + name) : (base + "/" + sub + "/" + name);
    }
}
