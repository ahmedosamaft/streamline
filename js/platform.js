/* Platform detection + capability profiles (Strategy pattern).
 * Everything that differs between Desktop, Smart TV and Mobile is described here, so the rest of the
 * app asks "what does this platform do?" (Platform.profile.*) instead of sniffing user agents. */
(function(global){
  'use strict';

  const ua=navigator.userAgent||'';
  const params=new URLSearchParams(location.search);

  const isSmartTv=/web0s|webos|netcast|smarttv|smart-tv|lgtv|hbbtv|tizen|vidaa|bravia|viera/i.test(ua)||Boolean(global.PalmSystem||global.webOS);
  const isNativeApp=Boolean(global.Capacitor?.isNativePlatform?.());
  const looksMobile=/android|iphone|ipad/i.test(ua)&&!/tv|aft[a-z]|bravia|crkey/i.test(ua)&&!global.PalmSystem;
  // Explicit query overrides (?mobile=1 / ?tv=1 / ?desktop=1) win over detection; handy for previews and tests.
  const forced=params.get('mobile')==='1'?'mobile':(params.get('tv')==='1'?'tv':(params.get('desktop')==='1'?'desktop':''));
  const isMobile=forced?forced==='mobile':(!isSmartTv&&(isNativeApp||looksMobile));

  const PROFILES={
    desktop:{
      id:'desktop',
      dpadNavigation:false,      // mouse/keyboard; user may still opt in to TV mode
      onScreenKeyboard:false,
      dialogPresentation:'modal',
      nativeFullscreen:true,
      lockLandscapeInFullscreen:false,
      nativeVideoControls:true,  // the browser's own <video> controls (unless TV mode is on)
      fullscreenBar:true,        // the app's remote-friendly fullscreen bar (js/app.js showFsCtrlBar)
      fullscreenApi:true,
      heroMeta:['rate','year','genre','group','ago']
    },
    tv:{
      id:'tv',
      dpadNavigation:true,
      onScreenKeyboard:true,
      dialogPresentation:'modal',
      nativeFullscreen:false,
      lockLandscapeInFullscreen:false,
      nativeVideoControls:true,  // shown only when TV mode is switched off; otherwise the app draws remote-friendly controls
      fullscreenBar:true,
      fullscreenApi:true,
      heroMeta:['rate','year','genre','group','ago']
    },
    mobile:{
      id:'mobile',
      dpadNavigation:false,
      onScreenKeyboard:false,    // the OS soft keyboard is used
      dialogPresentation:'page', // dialogs become full-screen pages with a back button
      nativeFullscreen:true,
      lockLandscapeInFullscreen:true,
      nativeVideoControls:false, // touch controls are drawn inside the video frame (js/mobile-player.js)
      fullscreenBar:false,
      fullscreenApi:!isNativeApp, // Capacitor's WebChromeClient rejects HTML5 fullscreen: use the CSS one there
      heroMeta:['rate','year','ago'] // the small hero card keeps a single short meta line
    }
  };

  const profile=isMobile?PROFILES.mobile:((isSmartTv||forced==='tv')?PROFILES.tv:PROFILES.desktop);

  /* Rendering profile ("fx-lite" class on <body>): drops backdrop blur, big shadows, long transitions and looping
   * animations (see styles/tokens.css). Auto = TV, <= 2 GB of memory or <= 4 cores; the user can force Full or Lite
   * in Settings, and ?lite=1 / ?lite=0 override everything (previews and tests). */
  const FX_MODES=['auto','full','lite'];
  const FX_KEY='fx';
  const wantsLite=({mode='auto',profileId='desktop',memory,cores,query=''}={})=>{
    if(query==='1')return true;
    if(query==='0')return false;
    if(mode==='lite')return true;
    if(mode==='full')return false;
    return profileId==='tv'||(memory>0&&memory<=2)||(cores>0&&cores<=4);
  };
  const storedFx=()=>{
    try{const v=JSON.parse(localStorage.getItem(FX_KEY));return FX_MODES.includes(v)?v:'auto'}catch{return 'auto'}
  };
  const fx={
    modes:FX_MODES,
    mode:storedFx(),
    lite:false,
    wantsLite,
    refresh(){
      this.lite=wantsLite({mode:this.mode,profileId:profile.id,memory:navigator.deviceMemory,cores:navigator.hardwareConcurrency,query:params.get('lite')||''});
      const doc=global.document;
      if(!doc)return;
      const apply=()=>doc.body.classList.toggle('fx-lite',this.lite);
      if(doc.body)apply();else if(doc.addEventListener)doc.addEventListener('DOMContentLoaded',apply,{once:true});
    },
    set(mode){
      if(!FX_MODES.includes(mode))return;
      this.mode=mode;
      try{localStorage.setItem(FX_KEY,JSON.stringify(mode))}catch{}
      this.refresh();
      global.Events?.emit('fx:change',{mode:this.mode,lite:this.lite});
    }
  };
  fx.refresh();

  global.Platform=Object.freeze({
    profile,
    isMobile,
    isSmartTv,
    isNativeApp,
    forceTvQuery:params.get('tv')==='1',
    fx,
    /** Registers an extra profile (e.g. a future "tablet" or "tizen") without touching callers. */
    PROFILES
  });
})(window);
