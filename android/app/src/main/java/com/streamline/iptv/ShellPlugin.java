package com.streamline.iptv;

import android.app.ActivityManager;
import android.content.BroadcastReceiver;
import android.content.ComponentCallbacks2;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.res.Configuration;
import android.graphics.Color;
import android.os.PowerManager;
import android.util.Log;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Native shell services for js/native-bridge.js that are not about playback.
 *
 *  JS → native: ready() (the page painted its first frame: take the launch splash away),
 *  setBackdrop({color, remember}) (the page's background colour, for the window and the WebView),
 *  deviceState() (what the device can afford: {powerSave, lowRam, memoryGb}).
 *  native → JS event "memory" {level: "moderate" | "low" | "critical", background, trim}: Android is short of memory
 *  (onTrimMemory); `background` tells whether the app is out of sight, `trim` is the raw ComponentCallbacks2 level;
 *  "device" (the deviceState() object) when battery saver is switched on or off. */
@CapacitorPlugin(name = "Shell")
public class ShellPlugin extends Plugin implements ComponentCallbacks2 {

    private static final String TAG = "Shell";

    private final BroadcastReceiver powerSaveReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            notifyListeners("device", describeDevice());
        }
    };

    @Override
    public void load() {
        Context app = getContext().getApplicationContext();
        app.registerComponentCallbacks(this);
        ContextCompat.registerReceiver(app, powerSaveReceiver, new IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED), ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    @Override
    protected void handleOnDestroy() {
        Context app = getContext().getApplicationContext();
        app.unregisterComponentCallbacks(this);
        app.unregisterReceiver(powerSaveReceiver);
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
    public void deviceState(PluginCall call) {
        call.resolve(describeDevice());
    }

    private JSObject describeDevice() {
        PowerManager power = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        ActivityManager activities = (ActivityManager) getContext().getSystemService(Context.ACTIVITY_SERVICE);
        ActivityManager.MemoryInfo memory = new ActivityManager.MemoryInfo();
        activities.getMemoryInfo(memory);
        // the kernel keeps part of the memory for itself (a 6 GB phone reports about 5.5): round up to what the box says
        return new JSObject()
            .put("powerSave", power.isPowerSaveMode())
            .put("lowRam", activities.isLowRamDevice())
            .put("memoryGb", (int) Math.ceil(memory.totalMem / (1024.0 * 1024 * 1024)));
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
