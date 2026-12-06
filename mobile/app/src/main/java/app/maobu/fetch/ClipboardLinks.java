package app.maobu.fetch;

import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.SharedPreferences;
import android.os.PersistableBundle;
import java.net.URI;
import java.util.LinkedHashSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Reads link text only while the user is in the foreground window. */
final class ClipboardLinks {
    private static final Pattern LINKS = Pattern.compile(
            "(?i)(?:https?://|magnet:\\?|tg://(?:resolve|privatepost)\\?|(?<![A-Za-z0-9_.@/-])(?:t\\.me|telegram\\.me)/)[^\\s<>\"“”《》，。；、【】]+");
    private static final Pattern MAGNET_XT = Pattern.compile("(?i)^magnet:\\?(?:.*&)?xt=[^&\\s]+");
    private static final Pattern SHARE_PASS_CODE = Pattern.compile(
            "(?i)(?:提取[码碼]|密[码碼]|访[问問][码碼]|取件[码碼]|口令|\\b(?:passcode|password|pwd|code)\\b)\\s*[:：=]?\\s*[A-Za-z0-9]{3,16}");
    private final ClipboardManager clipboard;
    private final MainActivity activity;
    private final SharedPreferences prefs;
    private boolean watching;
    private boolean skipCurrentClip;
    private String ignoredOwnPayload;
    private String unstampedLinks;
    private long observedStamp = Long.MIN_VALUE;
    private final ClipboardManager.OnPrimaryClipChangedListener changes = this::inspect;

    ClipboardLinks(MainActivity activity) {
        this.activity = activity;
        clipboard = activity.getSystemService(ClipboardManager.class);
        prefs = activity.getSharedPreferences("clipboard", 0);
    }

    boolean enabled() { return prefs.getBoolean("recognize", true); }
    void setEnabled(boolean value) {
        prefs.edit().putBoolean("recognize", value).apply();
        focus(activity.hasWindowFocus());
    }
    void sharedIntent() { skipCurrentClip = true; }
    void ignoreCopiedText(String text) {
        String p = payload(text);
        if (!p.isEmpty()) ignoredOwnPayload = p;
    }
    void stopped() { focus(false); skipCurrentClip = false; ignoredOwnPayload = null; }

    void focus(boolean focused) {
        boolean wanted = focused && enabled() && MainActivity.visible;
        if (wanted && !watching) {
            clipboard.addPrimaryClipChangedListener(changes);
            watching = true;
        } else if (!wanted && watching) {
            clipboard.removePrimaryClipChangedListener(changes);
            watching = false;
        }
        if (wanted) inspect();
    }

    void inspect() {
        if (!watching || !activity.canReadClipboard() || !activity.hasWindowFocus()) return;
        try {
            ClipDescription description = clipboard.getPrimaryClipDescription();
            if (description == null) { skipCurrentClip=false;unstampedLinks=null;return; }
            long stamp = description.getTimestamp();
            boolean skip=skipCurrentClip;
            skipCurrentClip=false;
            if (skip && stamp>0) {
                remember(stamp);
                return;
            }
            if (stamp > 0 && (observedStamp == stamp || prefs.getLong("lastTimestamp", -1) == stamp)) return;
            PersistableBundle flags = description.getExtras();
            if (flags != null && flags.getBoolean("android.content.extra.IS_SENSITIVE", false)) return;
            if (!description.hasMimeType("text/plain") && !description.hasMimeType("text/uri-list") &&
                    !description.hasMimeType("text/html")) return;
            ClipData clip = clipboard.getPrimaryClip();
            if (clip == null || clip.getItemCount() == 0) return;
            ClipData.Item item = clip.getItemAt(0);
            CharSequence text = item.getText();
            if (text == null && item.getUri() != null) text = item.getUri().toString();
            String links = payload(text);
            if (stamp > 0) remember(stamp);
            else {
                if (links.equals(unstampedLinks)) return;
                unstampedLinks=links;
            }
            if (ignoredOwnPayload != null && ignoredOwnPayload.equals(links)) {
                ignoredOwnPayload = null;
                return;
            }
            ignoredOwnPayload = null;
            if (!skip && !links.isEmpty()) activity.onClipboardLinks(links);
        } catch (SecurityException denied) {
            // Android may revoke access between focus notification and reading the clip.
        }
    }

    private void remember(long stamp) {
        if (stamp != observedStamp) {
            observedStamp = stamp;
            prefs.edit().putLong("lastTimestamp", stamp).apply();
        }
    }

    static boolean hasSharePassCode(CharSequence input) {
        if (input == null || input.length() == 0 || input.length() > 65536) return false;
        String outsideLinks = LINKS.matcher(input).replaceAll(" ");
        return SHARE_PASS_CODE.matcher(outsideLinks).find();
    }

    static String payload(CharSequence input) {
        String links = extract(input);
        if (links.isEmpty()) return "";
        return hasSharePassCode(input) ? input.toString().trim() : links;
    }

    static String extract(CharSequence input) {
        if (input == null || input.length() > 65536) return "";
        LinkedHashSet<String> urls = new LinkedHashSet<>();
        Matcher matcher = LINKS.matcher(input);
        while (matcher.find() && urls.size() < 100) {
            String raw = trimTrailingPunctuation(matcher.group());
            if (raw.regionMatches(true, 0, "t.me/", 0, 5)
                    || raw.regionMatches(true, 0, "telegram.me/", 0, 12)) {
                raw = "https://" + raw;
            }
            try {
                URI uri = URI.create(raw);
                boolean http = "https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme());
                boolean telegram = raw.regionMatches(true, 0, "tg://resolve?", 0, 13)
                        || raw.regionMatches(true, 0, "tg://privatepost?", 0, 17);
                if ((http && uri.getHost() != null) || MAGNET_XT.matcher(raw).find() || telegram)
                    urls.add(raw);
            } catch (IllegalArgumentException invalid) { /* Other clipboard text is not a download. */ }
        }
        return String.join("\n", urls);
    }

    private static String trimTrailingPunctuation(String raw) {
        int end = raw.length();
        while (end > 0) {
            char c = raw.charAt(end - 1);
            if ("，。；、！？：,;!）)】》」』’”".indexOf(c) >= 0) {
                if (c == ')' && hasBalancedParens(raw, end)) break;
                end--;
            } else {
                break;
            }
        }
        return raw.substring(0, end);
    }

    private static boolean hasBalancedParens(String s, int end) {
        int open = 0, close = 0;
        for (int i = 0; i < end; i++) {
            char ch = s.charAt(i);
            if (ch == '(') open++;
            else if (ch == ')') close++;
        }
        return open >= close;
    }
}
