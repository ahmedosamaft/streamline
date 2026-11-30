package com.streamline.iptv;

import android.app.Activity;
import android.content.Context;
import android.graphics.drawable.ColorDrawable;
import android.webkit.WebView;

/** The colour behind the page: the window and the WebView paint it wherever the page does not (before its first frame,
 *  while it resizes after a rotation, behind the system bars). The web app reports its own background so the native
 *  surfaces always match it, and the last one is remembered so the next launch starts with it instead of a default. */
final class Backdrop {

    private static final String PREFS = "backdrop";
    private static final String COLOR = "color";

    private Backdrop() {}

    /** The remembered colour, brand ink on the very first launch. */
    static int saved(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getInt(COLOR, context.getColor(R.color.brand_ink));
    }

    static void save(Context context, int color) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putInt(COLOR, color).apply();
    }

    static void apply(Activity activity, WebView web, int color) {
        activity.getWindow().setBackgroundDrawable(new ColorDrawable(color));
        if (web != null) web.setBackgroundColor(color);
    }
}
