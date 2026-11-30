package com.streamline.iptv;

import android.os.Process;
import android.os.SystemClock;
import android.util.Log;

/** Startup timeline for diagnosis: `adb logcat -s Startup` prints how long after the process was forked each step of a
 *  cold start happened (activity created, bridge up, first frame, page painted...). Cheap enough to leave on. */
final class Startup {

    private static final String TAG = "Startup";

    private Startup() {}

    static void mark(String step) {
        Log.i(TAG, "+" + (SystemClock.elapsedRealtime() - Process.getStartElapsedRealtime()) + " ms  " + step);
    }
}
