package com.streamline.iptv;

import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;

/** Capacitor tells its WebViewListeners about every request that fails, a poster image on a dead host included, as if
 *  the page itself had failed. The listeners here (MainActivity.renderGuard) only care about the page, so a failing
 *  subresource is not passed on: it must not release the launch splash before the page has painted. */
final class MainFrameWebViewClient extends BridgeWebViewClient {

    MainFrameWebViewClient(Bridge bridge) {
        super(bridge);
    }

    @Override
    public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
        if (request.isForMainFrame()) super.onReceivedError(view, request, error);
    }
}
