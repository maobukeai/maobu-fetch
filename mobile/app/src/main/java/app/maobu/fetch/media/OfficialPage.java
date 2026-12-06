package app.maobu.fetch.media;

import android.app.Activity;
import android.app.Dialog;
import android.view.Gravity;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.util.function.Consumer;

/** An isolated browser for a provider's own login or access prompt. */
public final class OfficialPage {
    private OfficialPage() {}

    public static Dialog open(Activity activity, String url, Consumer<Boolean> finished) {
        java.net.URI target = MediaLinks.web(url);
        if (target == null || !"https".equalsIgnoreCase(target.getScheme())) { finished.accept(false); return null; }
        WebView web = new WebView(activity);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        TextView heading=new TextView(activity);
        web.setWebViewClient(new WebViewClient() {
            @Override public void onPageStarted(WebView view,String current,android.graphics.Bitmap icon) {
                String host=android.net.Uri.parse(current).getHost();
                if(host!=null) heading.setText("平台官方页面 · "+host);
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                return !("https".equalsIgnoreCase(req.getUrl().getScheme()));
            }
        });
        boolean[] confirmed = {false};
        Dialog dialog=new Dialog(activity);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        LinearLayout content=new LinearLayout(activity);
        content.setOrientation(LinearLayout.VERTICAL);
        heading.setText("平台官方页面 · "+android.net.Uri.parse(url).getHost());
        heading.setTextSize(16);
        int pad=Math.round(12*activity.getResources().getDisplayMetrics().density);
        heading.setPadding(pad,pad,pad,pad);
        content.addView(heading);
        content.addView(web,new LinearLayout.LayoutParams(-1,0,1));
        LinearLayout actions=new LinearLayout(activity);
        actions.setGravity(Gravity.END);
        Button back=new Button(activity);
        back.setText("返回");
        back.setOnClickListener(v->dialog.dismiss());
        Button retry=new Button(activity);
        retry.setText("已完成，重新解析");
        retry.setOnClickListener(v->{confirmed[0]=true;dialog.dismiss();});
        actions.addView(back);actions.addView(retry);content.addView(actions);
        dialog.setContentView(content,new ViewGroup.LayoutParams(-1,-1));
        dialog.setOnDismissListener(d -> {
            if (activity instanceof app.maobu.fetch.MainActivity) {
                ((app.maobu.fetch.MainActivity) activity).untrackDialog(dialog);
            }
            CookieManager.getInstance().flush();
            web.stopLoading();
            content.removeView(web);
            web.destroy();
            finished.accept(confirmed[0]);
        });
        if (activity instanceof app.maobu.fetch.MainActivity) {
            ((app.maobu.fetch.MainActivity) activity).trackDialog(dialog);
        }
        dialog.show();
        if (dialog.getWindow()!=null) {
            dialog.getWindow().setLayout(-1,-1);
            dialog.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        }
        app.maobu.fetch.LocalPage.applyDialogSafeInsets(activity, content);
        web.loadUrl(url);
        return dialog;
    }
}
