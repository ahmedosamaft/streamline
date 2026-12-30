/* NativeBridge (Adapter pattern): a small, platform-neutral surface over native shell features.
 * The app talks to NativeBridge; the Capacitor (Android) adapter or the plain-web fallback does the work. */
(function(global){
  'use strict';

  const webAdapter={
    lockLandscape(on){
      const so=global.screen?.orientation;
      try{
        const p=on?so?.lock?.('landscape'):so?.unlock?.();
        p?.catch?.(()=>{});
      }catch{}
    },
    onHardwareBack(){},
    exitApp(){},
    setImmersive(){},
    setStatusBarBackdrop(){},
    setWindowBackdrop(){},
    /** Android reports memory pressure (onTrimMemory): listener({level:'moderate'|'low'|'critical',background,trim}). */
    onMemoryPressure(){},
    /** What the device can afford: listener({powerSave,lowRam,memoryGb}), now and whenever battery saver is switched. */
    onDeviceState(){},
    /** Playback outside the app window: native media session (notification, lock screen) and picture-in-picture. */
    playback:{
      supportsPip(){return Promise.resolve(false)},
      update(){},
      stop(){},
      enterPip(){},
      onAction(){},
      onPipChange(){}
    },
    appVersion(){return Promise.resolve('')}
  };

  const capacitorAdapter=()=>{
    const plugins=global.Capacitor.Plugins||{};
    /** Runs a plugin call and swallows both a missing plugin and a rejected promise. */
    const attempt=call=>{
      try{call()?.catch?.(()=>{})}catch{}
    };
    const rgbOf=css=>{
      const [r=0,g=0,b=0]=String(css).match(/[\d.]+/g)?.map(Number)||[];
      return[r,g,b];
    };
    const isLight=([r,g,b])=>(0.299*r+0.587*g+0.114*b)/255>.5;
    const hexOf=rgb=>'#'+rgb.map(c=>Math.round(c).toString(16).padStart(2,'0')).join('');
    /** The page painted its first content: the native shell can take its launch splash away. */
    const announceFirstPaint=()=>{
      const ready=()=>attempt(()=>plugins.Shell.ready());
      try{
        new PerformanceObserver((list,observer)=>{
          if(!list.getEntries().some(entry=>entry.name==='first-contentful-paint'))return;
          observer.disconnect();
          ready();
        }).observe({type:'paint',buffered:true});
      }catch{ready()}
    };
    announceFirstPaint();
    return{
      lockLandscape(on){
        const so=plugins.ScreenOrientation;
        if(!so)return webAdapter.lockLandscape(on);
        try{
          const p=on?so.lock({orientation:'landscape'}):so.unlock();
          p?.catch?.(()=>{});
        }catch{}
      },
      onHardwareBack(cb){attempt(()=>plugins.App?.addListener?.('backButton',cb))},
      /** Back with nothing left to close: park the task (the next launch is instant and the page is still there) instead
       *  of finishing the activity, as Android 12+ does by itself for a launcher activity that does not intercept Back. */
      exitApp(){attempt(()=>plugins.App?.minimizeApp?.())},
      /** Hides the system status bar while the player is fullscreen. */
      setImmersive(on){
        attempt(()=>on?plugins.StatusBar.hide():plugins.StatusBar.show());
      },
      /** Makes the status bar legible over the page painted behind it (any CSS colour): picks the icon style and,
       *  below Android 15 where the bar owns its colour, paints the bar with that colour. */
      setStatusBarBackdrop(color){
        const rgb=rgbOf(color);
        const style=isLight(rgb)?'LIGHT':'DARK'; // Capacitor names a style after its background: LIGHT = dark icons
        // SystemBars and StatusBar each re-apply the style they last received on every configuration change
        // (e.g. a rotation). They must always be told the same thing, or the stale one wins.
        attempt(()=>plugins.SystemBars.setStyle({style,bar:'StatusBar'}));
        attempt(()=>plugins.StatusBar.setStyle({style}));
        attempt(()=>plugins.StatusBar.setBackgroundColor({color:hexOf(rgb)}));
      },
      /** Tells the native window and WebView which colour the page paints behind itself (any CSS colour), so they never
       *  show another one (before the first frame, while resizing). With `remember` the next launch starts in that colour. */
      setWindowBackdrop(color,{remember=false}={}){
        attempt(()=>plugins.Shell.setBackdrop({color:hexOf(rgbOf(color)),remember}));
      },
      onMemoryPressure(listener){attempt(()=>plugins.Shell.addListener('memory',listener))},
      onDeviceState(listener){
        attempt(()=>plugins.Shell.addListener('device',listener));
        attempt(()=>plugins.Shell.deviceState().then(listener));
      },
      playback:{
        supportsPip(){
          return Promise.resolve().then(()=>plugins.Playback.isPipSupported()).then(r=>Boolean(r?.supported)).catch(()=>false);
        },
        update(state){attempt(()=>plugins.Playback.update(state))},
        stop(){attempt(()=>plugins.Playback.stop())},
        enterPip(){attempt(()=>plugins.Playback.enterPip())},
        onAction(listener){attempt(()=>plugins.Playback.addListener('action',listener))},
        onPipChange(listener){attempt(()=>plugins.Playback.addListener('pip',listener))}
      },
      appVersion(){
        return Promise.resolve(plugins.App?.getInfo?.()).then(info=>String(info?.version||'')).catch(()=>'');
      }
    };
  };

  const adapter=Platform.isNativeApp?capacitorAdapter():webAdapter;
  global.NativeBridge=adapter;
  // The OS asking for memory back becomes a plain app event: subscribers (caches, image lists) drop what they can rebuild.
  // Events.on('memory:low',({level,background})=>...) with level 'moderate' < 'low' < 'critical'.
  adapter.onMemoryPressure(info=>Events.emit('memory:low',info));
})(window);
