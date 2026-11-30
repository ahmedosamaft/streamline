package com.streamline.iptv;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;

/** The one channel every native media surface (notification, picture-in-picture window, lock screen, headset buttons)
 *  uses to ask the player for something. PlaybackPlugin turns each broadcast into an "action" event for the web app. */
final class MediaActions {

    static final String BROADCAST = "com.streamline.iptv.MEDIA_ACTION";
    static final String EXTRA_NAME = "name";
    static final String EXTRA_POSITION_MS = "positionMs";

    static final String PLAY = "play";
    static final String PAUSE = "pause";
    static final String SEEK_BACK = "seekBack";
    static final String SEEK_FORWARD = "seekForward";
    static final String SEEK_TO = "seekTo";
    static final String STOP = "stop";

    private MediaActions() {}

    private static Intent intent(Context context, String name) {
        return new Intent(BROADCAST).setPackage(context.getPackageName()).putExtra(EXTRA_NAME, name);
    }

    static void send(Context context, String name) {
        context.sendBroadcast(intent(context, name));
    }

    static void seekTo(Context context, long positionMs) {
        context.sendBroadcast(intent(context, SEEK_TO).putExtra(EXTRA_POSITION_MS, positionMs));
    }

    /** For buttons drawn by the system (notification actions, picture-in-picture controls). */
    static PendingIntent pending(Context context, String name) {
        return PendingIntent.getBroadcast(
            context,
            name.hashCode(),
            intent(context, name),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
    }
}
