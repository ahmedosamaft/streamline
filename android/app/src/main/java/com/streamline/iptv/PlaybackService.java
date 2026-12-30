package com.streamline.iptv;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.graphics.drawable.Icon;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.util.Log;
import androidx.core.content.ContextCompat;

/** Keeps playback going once the app is left. The player itself keeps running in the WebView (which also manages the
 *  audio focus: it pauses for a call or another media app); this foreground service only stops Android from freezing
 *  the process, and owns the media session (lock screen, headset and Bluetooth buttons) and its notification.
 *  Every button is relayed back to the player through MediaActions. */
public class PlaybackService extends Service {

    private static final String CHANNEL_ID = "playback";
    private static final int NOTIFICATION_ID = 1;
    private static final String TAG = "PlaybackService";

    private static volatile PlaybackService running;

    /** Set when Android refused to run the service (background start restrictions, missing permission...): the plugin does
     *  not keep retrying for the rest of the session. */
    static volatile boolean refused;

    private NotificationManager notifications;
    private MediaSession session;
    private boolean foreground;

    /** Headphones were unplugged: stop the sound before it comes out of the speaker. */
    private final BroadcastReceiver noisy = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            MediaActions.send(context, MediaActions.PAUSE);
        }
    };

    /** Updates the running service in place; false when it is not running (the caller then has to start it). */
    static boolean update(NowPlaying now) {
        PlaybackService service = running;
        if (service == null) return false;
        try {
            service.showNotification(now);
            service.publish(now);
        } catch (RuntimeException failure) {
            Log.w(TAG, "playback notification unavailable", failure);
            refused = true;
            service.shutDown();
        }
        return true;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = this;
        notifications = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            notifications.createNotificationChannel(
                new NotificationChannel(CHANNEL_ID, getString(R.string.playback_channel), NotificationManager.IMPORTANCE_LOW)
            );
        }
        session = new MediaSession(this, "Streamline");
        session.setSessionActivity(openApp());
        session.setCallback(
            new MediaSession.Callback() {
                @Override
                public void onPlay() {
                    MediaActions.send(PlaybackService.this, MediaActions.PLAY);
                }

                @Override
                public void onPause() {
                    MediaActions.send(PlaybackService.this, MediaActions.PAUSE);
                }

                @Override
                public void onStop() {
                    MediaActions.send(PlaybackService.this, MediaActions.STOP);
                }

                @Override
                public void onRewind() {
                    MediaActions.send(PlaybackService.this, MediaActions.SEEK_BACK);
                }

                @Override
                public void onFastForward() {
                    MediaActions.send(PlaybackService.this, MediaActions.SEEK_FORWARD);
                }

                @Override
                public void onSeekTo(long positionMs) {
                    MediaActions.seekTo(PlaybackService.this, positionMs);
                }

                /** The extra buttons of the media panel (Android 13+ shows these instead of the notification's own). */
                @Override
                public void onCustomAction(String action, Bundle extras) {
                    MediaActions.send(PlaybackService.this, action);
                }
            }
        );
        session.setActive(true);
        ContextCompat.registerReceiver(
            this,
            noisy,
            new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
            ContextCompat.RECEIVER_NOT_EXPORTED
        );
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        NowPlaying now = NowPlaying.readFrom(intent);
        try {
            // The notification first: startForegroundService() obliges the service to call startForeground() within seconds,
            // whatever else goes wrong afterwards.
            showNotification(now);
            publish(now);
        } catch (RuntimeException failure) {
            // Typically ForegroundServiceStartNotAllowedException (Android 12+) or a missing permission: the player in the
            // WebView is unaffected, it only loses its notification and lock-screen controls.
            Log.w(TAG, "playback notification unavailable", failure);
            refused = true;
            shutDown();
        }
        return START_NOT_STICKY;
    }

    /** Swiped away from the recents: the page is gone with the task, so is the notification. */
    @Override
    public void onTaskRemoved(Intent rootIntent) {
        shutDown();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        running = null;
        try {
            unregisterReceiver(noisy);
        } catch (IllegalArgumentException notRegistered) {
            // onCreate did not get that far
        }
        if (session != null) {
            session.setActive(false);
            session.release();
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void shutDown() {
        foreground = false;
        stopForeground(Service.STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    /** First call: turns the service into a foreground service. Later calls: refreshes the notification in place. */
    private void showNotification(NowPlaying now) {
        Notification notification = notification(now);
        if (foreground) {
            notifications.notify(NOTIFICATION_ID, notification);
            return;
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (RuntimeException typed) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) throw typed;
            // A service stopped before it ever became a foreground one makes Android kill the app, so try once more with the
            // service type taken from the manifest before giving up.
            startForeground(NOTIFICATION_ID, notification);
        }
        foreground = true;
    }

    private void publish(NowPlaying now) {
        MediaMetadata.Builder metadata = new MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, now.title)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, now.subtitle);
        if (!now.live) metadata.putLong(MediaMetadata.METADATA_KEY_DURATION, now.durationMs);
        session.setMetadata(metadata.build());

        long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_STOP;
        if (!now.live) actions |= PlaybackState.ACTION_SEEK_TO | PlaybackState.ACTION_REWIND | PlaybackState.ACTION_FAST_FORWARD;
        PlaybackState.Builder state = new PlaybackState.Builder()
            .setActions(actions)
            .setState(
                now.playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                now.live ? PlaybackState.PLAYBACK_POSITION_UNKNOWN : now.positionMs,
                now.playing ? 1f : 0f
            );
        if (!now.live) {
            state.addCustomAction(customAction(MediaActions.SEEK_BACK, R.string.playback_back, R.drawable.ic_media_rewind));
            state.addCustomAction(customAction(MediaActions.SEEK_FORWARD, R.string.playback_forward, R.drawable.ic_media_forward));
        }
        state.addCustomAction(customAction(MediaActions.STOP, R.string.playback_stop, R.drawable.ic_media_stop));
        session.setPlaybackState(state.build());
    }

    private Notification notification(NowPlaying now) {
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this).setPriority(Notification.PRIORITY_LOW);
        builder
            .setSmallIcon(R.drawable.ic_stat_playback)
            .setContentTitle(now.title)
            .setContentText(now.subtitle)
            .setContentIntent(openApp())
            .setCategory(Notification.CATEGORY_TRANSPORT)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setOngoing(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        }
        if (!now.live) builder.addAction(button(R.drawable.ic_media_rewind, R.string.playback_back, MediaActions.SEEK_BACK));
        if (now.playing) builder.addAction(button(R.drawable.ic_media_pause, R.string.playback_pause, MediaActions.PAUSE));
        else builder.addAction(button(R.drawable.ic_media_play, R.string.playback_play, MediaActions.PLAY));
        if (!now.live) builder.addAction(button(R.drawable.ic_media_forward, R.string.playback_forward, MediaActions.SEEK_FORWARD));
        builder.addAction(button(R.drawable.ic_media_stop, R.string.playback_stop, MediaActions.STOP));
        builder.setStyle(
            new Notification.MediaStyle()
                .setMediaSession(session.getSessionToken())
                .setShowActionsInCompactView(now.live ? new int[] { 0, 1 } : new int[] { 0, 1, 2 })
        );
        return builder.build();
    }

    private Notification.Action button(int icon, int label, String name) {
        return new Notification.Action.Builder(Icon.createWithResource(this, icon), getString(label), MediaActions.pending(this, name)).build();
    }

    /** Identified by the same name as the equivalent notification button, so onCustomAction can relay it as is. */
    private PlaybackState.CustomAction customAction(String name, int label, int icon) {
        return new PlaybackState.CustomAction.Builder(name, getString(label), icon).build();
    }

    private PendingIntent openApp() {
        Intent launch = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(this, 0, launch, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }
}
