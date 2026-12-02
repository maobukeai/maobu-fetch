package app.maobu.fetch;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

/** Routes a system selection to the existing app task without replacing the source text. */
public final class SelectedTextActivity extends Activity {
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        Intent source = getIntent();
        if (state == null && Intent.ACTION_PROCESS_TEXT.equals(source.getAction())
                && "text/plain".equals(source.getType())) {
            Intent viewer = new Intent(Intent.ACTION_PROCESS_TEXT)
                    .setClass(this, MainActivity.class)
                    .setType("text/plain")
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            try { viewer.putExtra(Intent.EXTRA_PROCESS_TEXT, source.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT)); }
            catch (RuntimeException malformed) { /* MainActivity reports empty or unreadable selected text. */ }
            startActivity(viewer);
        }
        finish();
    }
}
