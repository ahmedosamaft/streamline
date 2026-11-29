/* Mobile-only behaviour (YouTube-style shell). Loads on every platform but does nothing unless
 * Platform.profile is "mobile", so the desktop and TV builds are unaffected.
 * Each feature is a small module with init(); add new mobile features the same way. */
(function(){
  'use strict';
  if(!Platform.isMobile)return;

  const byId=id=>document.getElementById(id);

  /** Top-bar profile/settings button reuses the existing Settings flow. */
  const SettingsEntry={
    init(){byId('mSettingsBtn')?.addEventListener('click',()=>byId('settingsBtn')?.click())}
  };

  /** YouTube-style top bar: hide on scroll down, show on scroll up (only the feed list scrolls). */
  const HidingTopBar={
    init(){
      const list=byId('list');
      let lastY=0;
      list?.addEventListener('scroll',()=>{
        const y=list.scrollTop;
        document.body.classList.toggle('m-bar-hidden',y>lastY+6&&y>80);
        if(y<lastY-6||y<=80)document.body.classList.remove('m-bar-hidden');
        lastY=y;
      },{passive:true});
    }
  };

  /** Settings page: the layout is pure CSS (styles/mobile.css); this fills in the live data
   *  (connected server + catalog size from the "catalog:change" event, installed app version). */
  const SettingsPage={
    summary:{server:'',live:0,vod:0,series:0},
    version:'',
    init(){
      Events.on('catalog:change',summary=>{this.summary=summary;this.render()},{replay:true});
      Events.on('dialog:open',dlg=>{if(dlg.id==='settingsDlg')this.render()});
      NativeBridge.appVersion().then(version=>{this.version=version;this.render()});
    },
    hostOf(url){
      try{return new URL(url).host}catch{return url}
    },
    render(){
      const {server,live,vod,series}=this.summary;
      const total=live+vod+series;
      const sub=byId('setPlaylistSub');
      if(sub)sub.textContent=server?this.hostOf(server):(total?'M3U playlist':'No playlist yet · tap to add one');
      const stats=byId('setStats');
      if(stats){
        stats.hidden=!total;
        const counts={vod,series,live};
        for(const key of Object.keys(counts)){
          const cell=stats.querySelector(`[data-stat="${key}"]`);
          if(cell)cell.textContent=counts[key].toLocaleString();
        }
      }
      const about=byId('setAbout');
      if(about)about.textContent=this.version?`Streamline · Version ${this.version}`:'Streamline';
    }
  };

  [SettingsEntry,HidingTopBar,SettingsPage].forEach(feature=>feature.init());
})();
