package com.streamline.iptv;

import android.content.Intent;

/** What the native media surfaces (notification, lock screen, picture-in-picture) show about the current playback. */
final class NowPlaying {

    final String title;
    final String subtitle;
    final boolean playing;
    final boolean live;
    final long positionMs;
    final long durationMs;

    NowPlaying(String title, String subtitle, boolean playing, boolean live, long positionMs, long durationMs) {
        this.title = title;
        this.subtitle = subtitle;
        this.playing = playing;
        this.live = live;
        this.positionMs = positionMs;
        this.durationMs = durationMs;
    }

    Intent writeTo(Intent intent) {
        return intent
            .putExtra("title", title)
            .putExtra("subtitle", subtitle)
            .putExtra("playing", playing)
            .putExtra("live", live)
            .putExtra("positionMs", positionMs)
            .putExtra("durationMs", durationMs);
    }

    static NowPlaying readFrom(Intent intent) {
        if (intent == null) return new NowPlaying("", "", false, false, 0, 0);
        String title = intent.getStringExtra("title");
        String subtitle = intent.getStringExtra("subtitle");
        return new NowPlaying(
            title == null ? "" : title,
            subtitle == null ? "" : subtitle,
            intent.getBooleanExtra("playing", false),
            intent.getBooleanExtra("live", false),
            intent.getLongExtra("positionMs", 0),
            intent.getLongExtra("durationMs", 0)
        );
    }
}
