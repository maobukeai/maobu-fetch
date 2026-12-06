package app.maobu.fetch;

import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ProviderInfo;
import android.net.Uri;
import android.os.Process;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

/** Receives files explicitly shared from official and mainstream Android Telegram clients. */
final class TelegramSharedAttachments {
    private static final int READ = Intent.FLAG_GRANT_READ_URI_PERMISSION;
    private static final int MAX_ATTACHMENTS = 32;
    private static final String[] PROVIDER_SUFFIXES = {
            ".provider", ".fileprovider", ".fileProvider", ".files"
    };
    private static final Set<String> ALLOWED_PACKAGES = new HashSet<>(Arrays.asList(
            "org.telegram.messenger",
            "org.telegram.messenger.web",
            "org.telegram.messenger.beta",
            "org.telegram.messenger.foss",
            "org.telegram.group",
            "org.thunderdog.challegram",
            "tw.nekomimi.nekogram",
            "tw.nekomimi.nekogram.beta",
            "nekox.messenger",
            "xyz.nextalone.nagram",
            "org.forkclient.messenger",
            "org.forkclient.messenger.beta",
            "com.exteragram.messenger",
            "com.radolyn.ayugram",
            "org.telegram.plus",
            "app.nicegram",
            "com.kotatogram.android",
            "uz.unnarsx.cherrygram",
            "it.octogram.android",
            "org.vidogram.messenger",
            "com.iMe.android",
            "org.nift4.catgram",
            "com.telegram.messenger"
    ));
    private static final String UNAVAILABLE = "请在 Telegram 客户端的附件菜单中使用「分享文件」（支持官方、Telegram X、Nekogram 等），或保存后通过「选择已保存附件」导入";
    private static final AtomicBoolean RECEIVING = new AtomicBoolean();

    private TelegramSharedAttachments() {}

    static boolean accept(MainActivity activity, Intent intent, boolean hasSharedText) {
        try {
            boolean multiple = Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction());
            List<Uri> files = streams(intent, multiple);
            if (files.isEmpty()) return false;
            if (!files.stream().allMatch(uri -> isTelegramGrant(activity, uri))) {
                // Some apps include a thumbnail alongside a shared webpage link.
                if (hasSharedText) return false;
                activity.documentNotice(UNAVAILABLE);
                return true;
            }
            if (!RECEIVING.compareAndSet(false, true)) {
                activity.documentNotice("正在接收 Telegram 附件，请完成后再分享");
                return true;
            }
            long handoff = activity.telegramImports.recentHandoff();
            activity.documentNotice("正在接收 Telegram 附件…");
            try {
                activity.io.execute(() -> importFiles(activity, files, handoff));
            } catch (RuntimeException unavailable) {
                RECEIVING.set(false);
                activity.documentNotice("猫步下载器正在关闭，请重新分享附件");
            }
        } catch (IllegalArgumentException invalid) {
            if (hasSharedText) return false;
            activity.documentNotice(invalid.getMessage());
        } catch (RuntimeException unreadable) {
            if (hasSharedText) return false;
            activity.documentNotice(UNAVAILABLE);
        }
        return true;
    }

    static List<Uri> streams(Intent intent, boolean multiple) {
        List<?> input;
        if (intent.hasExtra(Intent.EXTRA_STREAM)) {
            Object stream = intent.getExtras().get(Intent.EXTRA_STREAM);
            if (multiple && stream instanceof ArrayList<?> list) input = list;
            else if (!multiple && stream instanceof Uri uri) input = Collections.singletonList(uri);
            else throw new IllegalArgumentException(UNAVAILABLE);
        } else {
            input = clipStreams(intent.getClipData(), multiple);
        }
        if (input.size() > MAX_ATTACHMENTS) throw new IllegalArgumentException("请每次分享最多 32 个 Telegram 附件");
        Set<Uri> result = new LinkedHashSet<>();
        for (Object item : input) {
            if (!(item instanceof Uri uri)) throw new IllegalArgumentException(UNAVAILABLE);
            result.add(uri);
        }
        return new ArrayList<>(result);
    }

    private static List<Uri> clipStreams(ClipData clip, boolean multiple) {
        if (clip == null) return Collections.emptyList();
        int count = clip.getItemCount();
        if (count > MAX_ATTACHMENTS) throw new IllegalArgumentException("请每次分享最多 32 个 Telegram 附件");
        List<Uri> files = new ArrayList<>();
        for (int i = 0; i < count; i++) {
            Uri uri = clip.getItemAt(i).getUri();
            if (uri != null) files.add(uri);
        }
        if (!multiple && files.size() > 1) throw new IllegalArgumentException(UNAVAILABLE);
        return files;
    }

    private static boolean isTelegramGrant(Context context, Uri uri) {
        String provider = telegramPackage(uri);
        if (provider == null || provider.equals(context.getPackageName())) return false;
        return isOfficialProvider(uri,
                context.getPackageManager().resolveContentProvider(uri.getAuthority(), 0)) && canRead(context, uri);
    }

    static boolean isOfficialProvider(Uri uri, ProviderInfo provider) {
        String name = telegramPackage(uri);
        return name != null && provider != null && name.equals(provider.packageName)
                && provider.name != null && provider.name.toLowerCase(java.util.Locale.ROOT).contains("fileprovider")
                && uri.getAuthority().equals(provider.authority) && provider.grantUriPermissions && !provider.exported;
    }

    static String telegramPackage(Uri uri) {
        String authority = uri.getAuthority();
        if (!"content".equals(uri.getScheme()) || authority == null
                || uri.getEncodedQuery() != null || uri.getEncodedFragment() != null || uri.getPathSegments().isEmpty()) {
            return null;
        }
        for (String suffix : PROVIDER_SUFFIXES) {
            if (authority.endsWith(suffix)) {
                String name = authority.substring(0, authority.length() - suffix.length());
                if (ALLOWED_PACKAGES.contains(name)) return name;
            }
        }
        return null;
    }

    static boolean canRead(Context context, Uri uri) {
        return context.checkUriPermission(uri, Process.myPid(), Process.myUid(), READ) == PackageManager.PERMISSION_GRANTED;
    }

    private static void importFiles(MainActivity activity, List<Uri> files, long handoff) {
        int imported = 0;
        try {
            for (Uri uri : files) {
                try {
                    if (!canRead(activity, uri)) continue;
                    TelegramAttachmentImports.importAttachment(activity, uri, null);
                    imported++;
                } catch (Exception unavailable) {
                    // Continue with the other granted attachments.
                }
            }
        } finally {
            RECEIVING.set(false);
        }
        int count = imported;
        activity.runOnUiThread(() -> showResult(activity, count, files.size(), handoff));
    }

    private static void showResult(MainActivity activity, int imported, int total, long handoff) {
        if (imported == 0) {
            activity.documentNotice("无法接收 Telegram 附件，请检查手机剩余空间后重新分享");
            return;
        }
        activity.telegramImports.clearSharedHandoff(handoff);
        try { activity.deliver(NativeEngine.args("telegramShared", true)); }
        catch (org.json.JSONException impossible) { throw new IllegalStateException(impossible); }
        String result = "已导入 " + imported + " 个 Telegram 附件";
        if (imported < total) result += "，" + (total - imported) + " 个附件可重新分享";
        activity.documentNotice(result);
    }
}
