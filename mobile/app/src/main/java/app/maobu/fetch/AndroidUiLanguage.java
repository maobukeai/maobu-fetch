package app.maobu.fetch;

import android.content.Context;
import android.content.res.Configuration;
import android.content.res.Resources;
import android.os.LocaleList;
import java.util.Locale;

public final class AndroidUiLanguage {
    private static volatile Locale locale = Locale.SIMPLIFIED_CHINESE;

    private AndroidUiLanguage() {}

    static boolean set(String language) {
        Locale next = "en".equals(language) ? Locale.ENGLISH : Locale.SIMPLIFIED_CHINESE;
        if (next.equals(locale)) return false;
        locale = next;
        return true;
    }

    public static Resources resources(Context context) {
        return resources(context, locale);
    }

    public static Resources defaultResources(Context context) {
        return resources(context, Locale.SIMPLIFIED_CHINESE);
    }

    private static Resources resources(Context context, Locale current) {
        Resources resources = context.getResources();
        Configuration configuration = new Configuration(resources.getConfiguration());
        LocaleList locales = new LocaleList(current);
        if (locales.equals(configuration.getLocales())) return resources;
        configuration.setLocales(locales);
        return context.createConfigurationContext(configuration).getResources();
    }
}
