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
      dialogPresentation:'modal',
      glass:true,                // the Glass style can be chosen (js/glass.js); it stays off in TV mode
      lockLandscapeInFullscreen:false,
      nativeVideoControls:true,  // the browser's own <video> controls (unless TV mode is on)
      fullscreenBar:true,        // the app's remote-friendly fullscreen bar (js/app.js showFsCtrlBar)
      fullscreenApi:true,
      heroMeta:['rate','year','genre','group','ago'],
      gridCap:500,               // cards drawn in one grid; the rest stays behind a "showing first N" note
      searchCap:500
    },
    tv:{
      id:'tv',
      dialogPresentation:'modal',
      glass:false,
      lockLandscapeInFullscreen:false,
      nativeVideoControls:true,  // shown only when TV mode is switched off; otherwise the app draws remote-friendly controls
      fullscreenBar:true,
      fullscreenApi:true,
      heroMeta:['rate','year','genre','group','ago'],
      gridCap:500,
      searchCap:120              // every typed letter re-draws the results on a slow CPU: the best 120 are plenty for a remote
    },
    mobile:{
      id:'mobile',
      dialogPresentation:'page', // dialogs become full-screen pages with a back button
      glass:true,
      lockLandscapeInFullscreen:true,
      nativeVideoControls:false, // touch controls are drawn inside the video frame (js/mobile-player.js)
      fullscreenBar:false,
      fullscreenApi:!isNativeApp, // Capacitor's WebChromeClient rejects HTML5 fullscreen: use the CSS one there
      heroMeta:['rate','year','ago'], // the small hero card keeps a single short meta line
      gridCap:500,
      searchCap:500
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
      const apply=()=>{const b=doc.body;if(b&&b.classList)b.classList.toggle('fx-lite',this.lite)};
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

  /* The platform classes go on <body> as early as possible: index.html loads this script as the first thing inside <body>, so the very
   * first layout is already the final one (TV, phone or desktop) instead of a desktop layout that app.js re-does once it has run
   * (about a quarter of the boot's main-thread work on a TV-class CPU, and a visible flash). app.js toggles the same classes later;
   * a class that is already right costs nothing. The stored TV-mode choice is read the way app.js reads it (default: on). */
  const tvChosen=()=>{try{const raw=localStorage.getItem('tvMode');return raw==null?true:Boolean(JSON.parse(raw))}catch{return true}};
  const early=global.document&&global.document.body;
  if(early&&early.classList){
    early.classList.toggle('mobile',isMobile);
    early.classList.toggle('tv-mode',!isMobile&&(tvChosen()||isSmartTv||params.get('tv')==='1'));
  }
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
