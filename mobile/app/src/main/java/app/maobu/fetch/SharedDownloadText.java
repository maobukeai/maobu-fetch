package app.maobu.fetch;

import android.content.ClipData;
import android.content.Intent;
import android.os.Bundle;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** Reads text explicitly sent by another app without opening any attached data. */
final class SharedDownloadText {
    private static final int MAX_ITEMS = 32;
    private static final int MAX_CHARS = 65_536;
    private static final String LIMIT = "分享文本过多。每次最多接收 32 段、共 65536 个字符，请分批分享。";
    private static final String UNREADABLE = "无法读取分享的文本，请重新分享或复制到新建下载。";
    private static final Result EMPTY = new Result("", null);

    static final class Result {
        final String text;
        final String error;

        Result(String text, String error) {
            this.text = text;
            this.error = error;
        }

        boolean hasContent() { return !text.isEmpty() || error != null; }
    }

    private SharedDownloadText() {}

    static Result read(Intent intent) {
        String action = intent.getAction();
        if (Intent.ACTION_PROCESS_TEXT.equals(action)) return readSelection(intent);
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) return EMPTY;
        try {
            Collector content = new Collector();
            Bundle extras = intent.getExtras();
            Object value = extras == null ? null : extras.get(Intent.EXTRA_TEXT);
            if (value instanceof List<?> items) {
                if (items.size() > MAX_ITEMS) return new Result("", LIMIT);
                for (Object item : items) if (item instanceof CharSequence text) content.append(text, true);
            } else if (value instanceof CharSequence text) {
                content.append(text, true);
            }
            ClipData clip = intent.getClipData();
            if (clip != null) {
                if (clip.getItemCount() > MAX_ITEMS) return new Result("", LIMIT);
                for (int index = 0; index < clip.getItemCount(); index++) {
                    content.append(clip.getItemAt(index).getText(), false);
                }
            }
            Object subjectValue = extras == null ? null : extras.get(Intent.EXTRA_SUBJECT);
            if (content.text.length() > 0 && subjectValue instanceof CharSequence subject
                    && ClipboardLinks.hasSharePassCode(subject)
                    && content.text.indexOf(subject.toString().trim()) < 0) {
                content.append(subject, false);
            }
            return new Result(content.text.toString(), null);
        } catch (LimitExceeded ignored) {
            return new Result("", LIMIT);
        } catch (RuntimeException malformed) {
            return new Result("", UNREADABLE);
        }
    }

    private static Result readSelection(Intent intent) {
        if (!"text/plain".equals(intent.getType())) return EMPTY;
        try {
            CharSequence selected = intent.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT);
            if (selected != null && selected.length() > MAX_CHARS) {
                return new Result("", "所选文字过长，请分段选择链接。");
            }
            if (ClipboardLinks.extract(selected).isEmpty()) return new Result("", "所选文字没有可下载的链接。");
            return new Result(selected.toString(), null);
        } catch (RuntimeException malformed) {
            return new Result("", "无法读取所选文字，请复制链接后重试。");
        }
    }

    private static final class Collector {
        final StringBuilder text = new StringBuilder();
        final Set<String> extras = new HashSet<>();
        int count;

        void append(CharSequence raw, boolean fromExtra) throws LimitExceeded {
            if (raw == null || raw.length() == 0) return;
            if (raw.length() > MAX_CHARS) throw new LimitExceeded();
            String next = raw.toString();
            if (next.trim().isEmpty() || (!fromExtra && extras.contains(next))) return;
            if (count >= MAX_ITEMS || next.length() > MAX_CHARS - text.length() - (count == 0 ? 0 : 1)) {
                throw new LimitExceeded();
            }
            if (count++ > 0) text.append('\n');
            text.append(next);
            if (fromExtra) extras.add(next);
        }
    }

    private static final class LimitExceeded extends Exception {}
}
