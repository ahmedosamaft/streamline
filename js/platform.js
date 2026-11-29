/* Platform detection + capability profiles (Strategy pattern).
 * Everything that differs between Desktop, Smart TV and Mobile is described here, so the rest of the
 * app asks "what does this platform do?" (Platform.profile.*) instead of sniffing user agents. */
(function(global){
  'use strict';

  const ua=navigator.userAgent||'';
  const params=new URLSearchParams(location.search);

  const PROFILES={
    desktop:{
      id:'desktop',
      dpadNavigation:false,      // mouse/keyboard; user may still opt in to TV mode
      onScreenKeyboard:false,
      dialogPresentation:'modal',
      nativeFullscreen:true,
      lockLandscapeInFullscreen:false,
      heroMeta:['rate','year','genre','group','ago']
    },
    tv:{
      id:'tv',
      dpadNavigation:true,
      onScreenKeyboard:true,
      dialogPresentation:'modal',
      nativeFullscreen:false,
      lockLandscapeInFullscreen:false,
      heroMeta:['rate','year','genre','group','ago']
    },
    mobile:{
      id:'mobile',
      dpadNavigation:false,
      onScreenKeyboard:false,    // the OS soft keyboard is used
      dialogPresentation:'page', // dialogs become full-screen pages with a back button
      nativeFullscreen:true,
      lockLandscapeInFullscreen:true,
      heroMeta:['rate','year','ago'] // the small hero card keeps a single short meta line
    }
  };

  const isSmartTv=/web0s|webos|netcast|smarttv|smart-tv|lgtv|hbbtv|tizen|vidaa|bravia|viera/i.test(ua)||Boolean(global.PalmSystem||global.webOS);
  const isNativeApp=Boolean(global.Capacitor?.isNativePlatform?.());
  const looksMobile=/android|iphone|ipad/i.test(ua)&&!/tv|aft[a-z]|bravia|crkey/i.test(ua)&&!global.PalmSystem;
  // Explicit query overrides (?mobile=1 / ?tv=1 / ?desktop=1) win over detection; handy for previews and tests.
  const forced=params.get('mobile')==='1'?'mobile':(params.get('tv')==='1'?'tv':(params.get('desktop')==='1'?'desktop':''));
  const isMobile=forced?forced==='mobile':(!isSmartTv&&(isNativeApp||looksMobile));

  const profile=isMobile?PROFILES.mobile:((isSmartTv||forced==='tv')?PROFILES.tv:PROFILES.desktop);

  global.Platform=Object.freeze({
    profile,
    isMobile,
    isSmartTv,
    isNativeApp,
    forceTvQuery:params.get('tv')==='1',
    /** Registers an extra profile (e.g. a future "tablet" or "tizen") without touching callers. */
    PROFILES
  });
})(window);
