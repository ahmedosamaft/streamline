package com.streamline.iptv;

import android.Manifest;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Rect;
import android.os.Build;
import android.util.Log;
import android.webkit.WebView;
import androidx.core.app.PictureInPictureModeChangedInfo;
import androidx.core.content.ContextCompat;
import androidx.core.util.Consumer;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/** Playback outside the app window, for js/mobile.js: a foreground service with a media notification keeps the sound
 *  going in the background (PlaybackService), and picture-in-picture floats the player (PictureInPicture).
 *
 *  JS → native: isPipSupported(), update({title,subtitle,playing,live,position,duration,ratio,rect}), stop(), enterPip().
 *  native → JS events: "action" {action,position?} from the notification, PiP controls, lock screen and headset buttons,
 *  and "pip" {active} when the floating window opens or closes. */
@CapacitorPlugin(
    name = "Playback",
    permissions = { @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = PlaybackPlugin.NOTIFICATIONS) }
)
public class PlaybackPlugin extends Plugin {

    static final String NOTIFICATIONS = "notifications";
    private static final String TAG = "PlaybackPlugin";
    private static final String PREFS = "playback";
    private static final String ASKED_FOR_NOTIFICATIONS = "askedForNotifications";

    private PictureInPicture pip;
    private volatile boolean sessionActive;

    private final BroadcastReceiver actions = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            JSObject message = new JSObject().put("action", intent.getStringExtra(MediaActions.EXTRA_NAME));
            if (intent.hasExtra(MediaActions.EXTRA_POSITION_MS)) {
                message.put("position", intent.getLongExtra(MediaActions.EXTRA_POSITION_MS, 0) / 1000.0);
            }
            notifyListeners("action", message);
        }
    };

    private final Consumer<PictureInPictureModeChangedInfo> pipChanged = info ->
        notifyListeners("pip", new JSObject().put("active", info.isInPictureInPictureMode()));

    private final Runnable userLeaving = () -> pip.onUserLeaveHint();

    @Override
    public void load() {
        pip = new PictureInPicture(getActivity());
        ContextCompat.registerReceiver(getContext(), actions, new IntentFilter(MediaActions.BROADCAST), ContextCompat.RECEIVER_NOT_EXPORTED);
        getActivity().addOnPictureInPictureModeChangedListener(pipChanged);
        getActivity().addOnUserLeaveHintListener(userLeaving);
    }

    @Override
    protected void handleOnDestroy() {
        end();
        try {
            getContext().unregisterReceiver(actions);
        } catch (IllegalArgumentException notRegistered) {
            // load() did not get that far
        }
        getActivity().removeOnPictureInPictureModeChangedListener(pipChanged);
        getActivity().removeOnUserLeaveHintListener(userLeaving);
    }

    /** The player is gone (its renderer died): drop the notification, the media session and the floating window. Main thread. */
    void endSession() {
        end();
    }

    @PluginMethod
    public void isPipSupported(PluginCall call) {
        call.resolve(new JSObject().put("supported", pip.isSupported()));
    }

    @PluginMethod
    public void update(PluginCall call) {
        if (!sessionActive && needsNotificationPermission()) {
            getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(ASKED_FOR_NOTIFICATIONS, true).apply();
            requestPermissionForAlias(NOTIFICATIONS, call, "afterNotificationPermission");
            return;
        }
        publish(call);
    }

    /** Playback goes on whatever the answer is; without the permission only the notification is missing. */
    @PermissionCallback
    private void afterNotificationPermission(PluginCall call) {
        publish(call);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getBridge()
            .executeOnMainThread(() -> {
                end();
                call.resolve();
            });
    }

    @PluginMethod
    public void enterPip(PluginCall call) {
        getBridge()
            .executeOnMainThread(() -> {
                pip.enter();
                call.resolve();
            });
    }

    /** The notification permission is asked once, with the first playback, and never again after the answer. */
    private boolean needsNotificationPermission() {
        return (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            getPermissionState(NOTIFICATIONS) != PermissionState.GRANTED &&
            !getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(ASKED_FOR_NOTIFICATIONS, false)
        );
    }

    private void publish(PluginCall call) {
        NowPlaying now = new NowPlaying(
            call.getString("title", ""),
            call.getString("subtitle", ""),
            Boolean.TRUE.equals(call.getBoolean("playing", false)),
            Boolean.TRUE.equals(call.getBoolean("live", false)),
            Math.round(call.getDouble("position", 0.0) * 1000),
            Math.round(call.getDouble("duration", 0.0) * 1000)
        );
        double aspect = aspectOf(call.getArray("ratio"));
        JSObject rect = call.getObject("rect");
        getBridge()
            .executeOnMainThread(() -> {
                sessionActive = true;
                try {
                    pip.update(now.playing, now.live, aspect, windowRect(rect));
                    if (!PlaybackService.update(now)) start(now);
                } catch (RuntimeException failure) {
                    // The native surfaces are an extra: whatever fails here, the picture in the WebView keeps playing.
                    Log.w(TAG, "native playback session update failed", failure);
                }
                call.resolve();
            });
    }

    private void start(NowPlaying now) {
        if (PlaybackService.refused) return;
        try {
            ContextCompat.startForegroundService(getContext(), now.writeTo(new Intent(getContext(), PlaybackService.class)));
        } catch (RuntimeException refusedByAndroid) {
            // Android 12+ does not allow a foreground service to start while the app is in the background
            // (ForegroundServiceStartNotAllowedException); playback itself carries on, and the next update tries again.
        }
    }

    private void end() {
        sessionActive = false;
        PlaybackService.refused = false;
        if (pip != null) pip.disarm();
        try {
            getContext().stopService(new Intent(getContext(), PlaybackService.class));
        } catch (RuntimeException ignored) {
            // nothing to stop
        }
    }

    private static double aspectOf(JSArray ratio) {
        if (ratio == null) return 16.0 / 9.0;
        double width = ratio.optDouble(0, 16);
        double height = ratio.optDouble(1, 9);
        return height > 0 ? width / height : 16.0 / 9.0;
    }

    /** The picture's bounds in window pixels; the web app reports CSS pixels relative to its viewport. */
    private Rect windowRect(JSObject rect) {
        WebView web = getBridge().getWebView();
        if (rect == null || web == null) return null;
        float density = getContext().getResources().getDisplayMetrics().density;
        int[] origin = new int[2];
        web.getLocationInWindow(origin);
        double x = rect.optDouble("x", 0);
        double y = rect.optDouble("y", 0);
        Rect bounds = new Rect(
            origin[0] + Math.round((float) x * density),
            origin[1] + Math.round((float) y * density),
            origin[0] + Math.round((float) (x + rect.optDouble("width", 0)) * density),
            origin[1] + Math.round((float) (y + rect.optDouble("height", 0)) * density)
        );
        Rect window = new Rect(0, 0, web.getRootView().getWidth(), web.getRootView().getHeight());
        return bounds.intersect(window) && !bounds.isEmpty() ? bounds : null;
    }
}
