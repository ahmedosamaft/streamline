package com.streamline.iptv;

import android.app.PictureInPictureParams;
import android.app.RemoteAction;
import android.content.pm.PackageManager;
import android.graphics.Rect;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.util.Rational;
import androidx.appcompat.app.AppCompatActivity;
import java.util.ArrayList;
import java.util.List;

/** Picture-in-picture for the player. The whole activity floats, so the web app shows only the picture while it does
 *  (see "pip" in styles/mobile.css). The window parameters are kept in step with the playback, which lets Android 12+
 *  float the app by itself when the user leaves it while something is playing. */
final class PictureInPicture {

    private static final double MAX_ASPECT = 2.38; // the system rejects ratios wider (or taller) than about 2.39

    private final AppCompatActivity activity;
    private boolean armed;
    private boolean playing;
    private boolean live;
    private Rational ratio = new Rational(16, 9);
    private Rect sourceRect;

    PictureInPicture(AppCompatActivity activity) {
        this.activity = activity;
    }

    boolean isSupported() {
        return (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            activity.getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)
        );
    }

    /** A title is open. `sourceRect` (window pixels) is where its picture sits, for the shrink animation; null keeps the last one. */
    void update(boolean playing, boolean live, double aspect, Rect sourceRect) {
        this.armed = true;
        this.playing = playing;
        this.live = live;
        this.ratio = ratioOf(aspect);
        if (sourceRect != null) this.sourceRect = sourceRect;
        apply();
    }

    /** No title any more: the app must not float. */
    void disarm() {
        armed = false;
        playing = false;
        apply();
    }

    void enter() {
        if (!isSupported() || activity.isFinishing() || activity.isDestroyed() || activity.isInPictureInPictureMode()) return;
        try {
            activity.enterPictureInPictureMode(params());
        } catch (IllegalStateException | IllegalArgumentException ignored) {
            // The activity cannot float right now, e.g. the user turned picture-in-picture off for the app.
        }
    }

    /** Before Android 12 nothing floats the app on its own, so do it when the user leaves while it plays. */
    void onUserLeaveHint() {
        if (armed && playing && Build.VERSION.SDK_INT < Build.VERSION_CODES.S) enter();
    }

    private void apply() {
        if (!isSupported() || activity.isFinishing() || activity.isDestroyed()) return;
        try {
            activity.setPictureInPictureParams(params());
        } catch (IllegalStateException | IllegalArgumentException ignored) {
            // Parameters are only a hint; entering still works with whatever the system last accepted.
        }
    }

    private PictureInPictureParams params() {
        PictureInPictureParams.Builder builder = new PictureInPictureParams.Builder().setAspectRatio(ratio).setActions(actions());
        if (sourceRect != null) builder.setSourceRectHint(sourceRect);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) builder.setAutoEnterEnabled(armed && playing);
        return builder.build();
    }

    /** The controls of the floating window: back 10 s, play/pause, forward 10 s (live TV has no seeking). */
    private List<RemoteAction> actions() {
        List<RemoteAction> actions = new ArrayList<>();
        if (!armed) return actions;
        if (!live) actions.add(action(R.drawable.ic_media_rewind, R.string.playback_back, MediaActions.SEEK_BACK));
        if (playing) actions.add(action(R.drawable.ic_media_pause, R.string.playback_pause, MediaActions.PAUSE));
        else actions.add(action(R.drawable.ic_media_play, R.string.playback_play, MediaActions.PLAY));
        if (!live) actions.add(action(R.drawable.ic_media_forward, R.string.playback_forward, MediaActions.SEEK_FORWARD));
        return actions;
    }

    private RemoteAction action(int icon, int label, String name) {
        String text = activity.getString(label);
        return new RemoteAction(Icon.createWithResource(activity, icon), text, text, MediaActions.pending(activity, name));
    }

    private static Rational ratioOf(double aspect) {
        double clamped = Math.max(1 / MAX_ASPECT, Math.min(MAX_ASPECT, aspect));
        return new Rational((int) Math.round(clamped * 1000), 1000);
    }
}
