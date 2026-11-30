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
    appVersion(){return Promise.resolve('')}
  };

  const capacitorAdapter=()=>{
    const plugins=global.Capacitor.Plugins||{};
    return{
      lockLandscape(on){
        const so=plugins.ScreenOrientation;
        if(!so)return webAdapter.lockLandscape(on);
        try{
          const p=on?so.lock({orientation:'landscape'}):so.unlock();
          p?.catch?.(()=>{});
        }catch{}
      },
      onHardwareBack(cb){plugins.App?.addListener?.('backButton',cb)},
      exitApp(){plugins.App?.exitApp?.()},
      /** Hides the system status bar while the player is fullscreen. */
      setImmersive(on){
        try{
          const bar=plugins.StatusBar;
          const p=on?bar?.hide?.():bar?.show?.();
          p?.catch?.(()=>{});
        }catch{}
      },
      appVersion(){
        return Promise.resolve(plugins.App?.getInfo?.()).then(info=>String(info?.version||'')).catch(()=>'');
      }
    };
  };

  global.NativeBridge=Platform.isNativeApp?capacitorAdapter():webAdapter;
})(window);
