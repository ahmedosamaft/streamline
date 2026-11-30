package com.streamline.iptv;

import android.app.Application;

/** The process-wide Application: nothing to set up, it only stamps the startup timeline (see Startup). (Starting the
 *  WebView's own start-up work here, WebViewCompat.startUpWebView, was measured and did not make the launch faster.) */
public class StreamlineApplication extends Application {

    @Override
    public void onCreate() {
        super.onCreate();
        Startup.mark("application onCreate");
    }
}
