package com.streamline.iptv;

import android.content.ComponentCallbacks2;
import android.content.res.Configuration;
import android.graphics.Color;
import android.util.Log;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Native shell services for js/native-bridge.js that are not about playback.
 *
 *  JS → native: ready() (the page painted its first frame: take the launch splash away),
 *  setBackdrop({color, remember}) (the page's background colour, for the window and the WebView).
 *  native → JS event "memory" {level: "moderate" | "low" | "critical", background, trim}: Android is short of memory
 *  (onTrimMemory); `background` tells whether the app is out of sight, `trim` is the raw ComponentCallbacks2 level. */
@CapacitorPlugin(name = "Shell")
public class ShellPlugin extends Plugin implements ComponentCallbacks2 {

    private static final String TAG = "Shell";

    @Override
    public void load() {
        getContext().getApplicationContext().registerComponentCallbacks(this);
    }

    @Override
    protected void handleOnDestroy() {
        getContext().getApplicationContext().unregisterComponentCallbacks(this);
    }

    @Override
    public void onTrimMemory(int trim) {
        report(trim);
    }

    @Override
    public void onLowMemory() {
        report(TRIM_MEMORY_COMPLETE);
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {}

    @PluginMethod
    public void ready(PluginCall call) {
        getBridge()
            .executeOnMainThread(() -> {
                if (getActivity() instanceof MainActivity) ((MainActivity) getActivity()).onFirstPaint();
                call.resolve();
            });
    }

    @PluginMethod
    public void setBackdrop(PluginCall call) {
        final int color;
        try {
            color = Color.parseColor(call.getString("color", ""));
        } catch (IllegalArgumentException invalid) {
            call.reject("color must be a #rrggbb string");
            return;
        }
        boolean remember = Boolean.TRUE.equals(call.getBoolean("remember", false));
        getBridge()
            .executeOnMainThread(() -> {
                Backdrop.apply(getActivity(), getBridge().getWebView(), color);
                if (remember) Backdrop.save(getContext(), color);
                call.resolve();
            });
    }

    private void report(int trim) {
        boolean background = trim >= TRIM_MEMORY_BACKGROUND;
        String level;
        if (trim >= TRIM_MEMORY_COMPLETE) level = "critical";
        else if (trim >= TRIM_MEMORY_MODERATE) level = "low";
        else if (trim >= TRIM_MEMORY_BACKGROUND) level = "moderate";
        else if (trim >= TRIM_MEMORY_UI_HIDDEN) level = null; // the UI left the screen, which the page already hears as visibilitychange
        else if (trim >= TRIM_MEMORY_RUNNING_CRITICAL) level = "critical";
        else if (trim >= TRIM_MEMORY_RUNNING_LOW) level = "low";
        else if (trim >= TRIM_MEMORY_RUNNING_MODERATE) level = "moderate";
        else level = null;
        Log.d(TAG, "onTrimMemory(" + trim + ") -> " + (level == null ? "ignored" : level + (background ? ", background" : ", foreground")));
        if (level == null) return;
        notifyListeners("memory", new JSObject().put("level", level).put("background", background).put("trim", trim));
    }
}
