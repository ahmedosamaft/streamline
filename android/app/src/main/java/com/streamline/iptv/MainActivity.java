package com.streamline.iptv;

import android.content.res.Configuration;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Log;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import android.widget.Toast;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.PluginHandle;
import com.getcapacitor.WebViewListener;
import java.util.ArrayDeque;

/** The app's single activity: Capacitor's BridgeActivity plus what keeps it alive and presentable on a real phone.
 *
 *  - Launch: the brand splash covers the WebView until the page has painted (LaunchSplash), and the window and WebView
 *    start in the colour the page used last time (Backdrop).
 *  - A WebView renderer that crashes or is killed for memory must not take the app with it: the activity is recreated
 *    (a fresh WebView boots from the cached catalog), unless it keeps happening, which ends the app quietly instead
 *    of looping. */
public class MainActivity extends BridgeActivity {

    private static final String TAG = "Streamline";
    private static final int MAX_RENDERER_LOSSES = 3;
    private static final long RENDERER_LOSS_WINDOW_MS = 60_000;

    /** When the renderer was lost recently. Static on purpose: recreate() keeps the process, and so must the count. */
    private static final ArrayDeque<Long> rendererLosses = new ArrayDeque<>();

    private LaunchSplash launchSplash;
    private boolean visible;
    private boolean recreateWhenVisible;
    private float fontScaleAtStart;

    private final WebViewListener renderGuard = new WebViewListener() {
        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            recoverFromRendererLoss(detail.didCrash());
            return true; // handled: the app process carries on
        }

        @Override
        public void onReceivedError(WebView view) {
            releaseSplash("page failed to load: splash goes"); // nothing will paint (MainFrameWebViewClient: the page itself, not a poster)
        }

        @Override
        public void onPageStarted(WebView view) {
            Startup.mark("page started");
        }

        @Override
        public void onPageCommitVisible(WebView view, String url) {
            Startup.mark("page commit visible");
        }

        @Override
        public void onPageLoaded(WebView view) {
            Startup.mark("page loaded");
        }
    };

    @Override
    public void onCreate(Bundle savedInstanceState) {
        Startup.mark("activity onCreate");
        registerPlugin(PlaybackPlugin.class);
        registerPlugin(ShellPlugin.class);
        bridgeBuilder.addWebViewListener(renderGuard);
        super.onCreate(savedInstanceState);
        Startup.mark("bridge up (WebView created, plugins loaded)");
        if (getBridge() == null) return; // no WebView on this device: BridgeActivity shows its own message
        getBridge().setWebViewClient(new MainFrameWebViewClient(getBridge()));
        fontScaleAtStart = getResources().getConfiguration().fontScale;
        launchSplash = new LaunchSplash(this);
        Backdrop.apply(this, getBridge().getWebView(), Backdrop.saved(this));
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) Startup.mark("window focused (first frame is up)");
    }

    /** The system font size changed while the app runs. The activity handles that itself (recreating it would reload the
     *  page and stop the player), but a WebView only reads the font scale when it is created: scale its text from here. */
    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if (getBridge() == null || getBridge().getWebView() == null || fontScaleAtStart <= 0) return;
        getBridge().getWebView().getSettings().setTextZoom(Math.round(100f * newConfig.fontScale / fontScaleAtStart));
    }

    /** The page painted its first frame: the launch splash can go. */
    void onFirstPaint() {
        releaseSplash("page painted: splash goes");
    }

    private void releaseSplash(String why) {
        Startup.mark(why);
        if (launchSplash != null) launchSplash.dismiss();
    }

    @Override
    public void onStart() {
        super.onStart();
        visible = true;
        if (recreateWhenVisible) {
            recreateWhenVisible = false;
            getWindow().getDecorView().post(this::recreate);
        }
    }

    @Override
    public void onStop() {
        visible = false;
        super.onStop();
    }

    @Override
    public void onDestroy() {
        if (launchSplash != null) launchSplash.release();
        WebView web = getBridge() == null ? null : getBridge().getWebView();
        super.onDestroy();
        // BridgeActivity destroys the WebView from onDetachedFromWindow, which Android skips for an activity that is
        // being recreated: a WebView whose renderer died would stay alive (with this activity) and keep getting callbacks.
        if (web != null) {
            web.removeAllViews();
            web.destroy();
        }
    }

    private void recoverFromRendererLoss(boolean crashed) {
        Log.w(TAG, "WebView renderer " + (crashed ? "crashed" : "was killed") + "; recovering");
        endPlaybackSession();

        long now = SystemClock.elapsedRealtime();
        while (!rendererLosses.isEmpty() && now - rendererLosses.peekFirst() > RENDERER_LOSS_WINDOW_MS) rendererLosses.pollFirst();
        rendererLosses.addLast(now);

        if (rendererLosses.size() > MAX_RENDERER_LOSSES) {
            rendererLosses.clear();
            Toast.makeText(getApplicationContext(), R.string.recovery_failed, Toast.LENGTH_LONG).show();
            finishAndRemoveTask();
        } else if (isInPictureInPictureMode()) {
            finishAndRemoveTask(); // a whole app does not belong in the floating window; the next launch starts clean
        } else if (visible) {
            recreate();
        } else {
            recreateWhenVisible = true; // rebuilding the WebView while out of sight would only compete for memory
        }
    }

    /** The player lived in the dead renderer: its notification, media session and picture-in-picture have to go too. */
    private void endPlaybackSession() {
        PluginHandle handle = getBridge() == null ? null : getBridge().getPlugin("Playback");
        if (handle != null && handle.getInstance() instanceof PlaybackPlugin) ((PlaybackPlugin) handle.getInstance()).endSession();
    }
}
