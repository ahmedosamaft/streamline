package com.streamline.iptv;

import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.ImageView;

/** The brand splash drawn over the WebView until the page has painted. Android shows its own splash (12+) or the window
 *  background until the activity's first frame, but a WebView needs a while longer to paint its first content, and the
 *  blank WebView would be on screen in between. This overlay is the same picture, so the hand-over is invisible, and it
 *  goes away once the web app reports its first paint (ShellPlugin.ready), or after a safety delay if it never does. */
final class LaunchSplash {

    private static final long LONGEST_MS = 8000; // a slow phone with a big catalog may need this long; a hung page must not hold it longer
    private static final long FADE_MS = 160;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private FrameLayout overlay;
    private Bitmap picture;

    LaunchSplash(Activity activity) {
        FrameLayout layer = new FrameLayout(activity);
        layer.setBackgroundResource(R.color.brand_ink);
        layer.setClickable(true); // no taps reach the page behind it
        int size = activity.getResources().getDimensionPixelSize(R.dimen.splash_mark);
        picture = decodeMark(activity, size);
        if (picture != null) {
            ImageView mark = new ImageView(activity);
            mark.setImageBitmap(picture);
            layer.addView(mark, new FrameLayout.LayoutParams(size, size, Gravity.CENTER));
        }
        activity.addContentView(layer, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        overlay = layer;
        handler.postDelayed(this::dismiss, LONGEST_MS);
    }

    /** The mark at the size it is shown (the resource is a 1152 px square, 5 MB decoded), owned by the splash so it can be freed the moment it goes. */
    private static Bitmap decodeMark(Activity activity, int size) {
        Bitmap full = BitmapFactory.decodeResource(activity.getResources(), R.drawable.ic_splash_mark);
        if (full == null) return null;
        Bitmap fitted = Bitmap.createScaledBitmap(full, size, size, true);
        if (fitted != full) full.recycle();
        return fitted;
    }

    /** The page has painted (or will not): fade the splash out and let go of its picture. */
    void dismiss() {
        FrameLayout layer = overlay;
        if (layer == null) return;
        overlay = null;
        handler.removeCallbacksAndMessages(null);
        layer.animate().alpha(0f).setDuration(FADE_MS).withEndAction(() -> {
            if (layer.getParent() instanceof ViewGroup) ((ViewGroup) layer.getParent()).removeView(layer);
            layer.removeAllViews();
            if (picture != null) picture.recycle();
            picture = null;
        }).start();
    }

    /** The activity is going away with the splash still up: drop the pending timeout and the picture. */
    void release() {
        handler.removeCallbacksAndMessages(null);
        overlay = null;
        if (picture != null) picture.recycle();
        picture = null;
    }
}
