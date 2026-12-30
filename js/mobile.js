/* Mobile-only behaviour (YouTube-style shell). Loads on every platform but does nothing unless
 * Platform.profile is "mobile", so the desktop and TV builds are unaffected.
 * Each feature is a small module with init(); add new mobile features the same way. */
(function(){
  'use strict';
  if(!Platform.isMobile)return;

  const byId=id=>document.getElementById(id);
  const BACKGROUND_RESUME_MS=10000; // after the page is hidden, the WebView's own pauses are expected for this long
  const BACKGROUND_RESUME_TRIES=5;  // ...and are answered with at most this many resumes

  /** Top-bar profile/settings button reuses the existing Settings flow. */
  const SettingsEntry={
    init(){byId('mSettingsBtn')?.addEventListener('click',()=>byId('settingsBtn')?.click())}
  };

  /** The phone's search field is narrow, so it gets a shorter hint than the desktop one. */
  const SearchHint={
    init(){const q=byId('q');if(q)q.placeholder='Search titles & channels'}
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

  /** Keeps the system status bar legible. The strip behind it is black on the watch page and the theme background
   *  everywhere else (including while the player is shrunk to the mini bar), so NativeBridge is told which colour sits
   *  there and picks the matching icon style. */
  const StatusBarTone={
    titleOpen:false,
    mini:false,
    last:'',
    init(){
      Events.on('player:open',()=>this.set({titleOpen:true}));
      Events.on('player:close',()=>this.set({titleOpen:false}));
      Events.on('player:mini',({active})=>this.set({mini:active}));
      Events.on('theme:change',()=>this.apply());
      this.apply();
    },
    set(change){
      Object.assign(this,change);
      this.apply();
    },
    backdrop(){
      if(this.titleOpen&&!this.mini)return 'rgb(0, 0, 0)';
      const probe=document.createElement('i');
      probe.style.cssText='position:absolute;visibility:hidden;color:var(--bg)';
      document.body.appendChild(probe);
      const color=getComputedStyle(probe).color;
      probe.remove();
      return color;
    },
    apply(){
      const color=this.backdrop();
      if(color===this.last)return;
      this.last=color;
      NativeBridge.setStatusBarBackdrop(color);
      // The window and WebView behind the page take the same colour; the black of the watch page must not become the next launch's start colour.
      NativeBridge.setWindowBackdrop(color,{remember:!(this.titleOpen&&!this.mini)});
    }
  };

  /** Playback outside the app window (Android). Mirrors the player into the native media session, a foreground
   *  service with a notification and lock-screen controls that keeps the sound going once the app is left, and into
   *  the picture-in-picture window. The buttons of both come back here as player actions. Nothing is sent before the
   *  picture actually plays, and the session ends with the player, a failure, or the end of the title. */
  const PlaybackSession={
    item:null,
    started:false,    // the open title has begun to play
    sent:false,       // the native session exists; it outlives a title change until the next title plays or the player closes
    userPaused:false, // a native pause button was pressed: the background resume must leave the picture alone
    /** Native button → the same buttons / intents the on-screen controls use (js/app.js owns the playback logic). */
    ACTIONS:{
      play:()=>{PlaybackSession.userPaused=false;byId('v').play().catch(()=>{})},
      pause:()=>{PlaybackSession.userPaused=true;byId('v').pause()},
      seekBack:()=>byId('seekBackBtn')?.click(),
      seekForward:()=>byId('seekFwdBtn')?.click(),
      seekTo:({position})=>Events.emit('player:seek-to',{time:position}),
      stop:()=>byId('closePlayerBtn')?.click()
    },
    init(){
      const video=byId('v');
      Events.on('player:open',item=>{this.item=item;this.started=false});
      Events.on('player:status',({state})=>{if(state==='error')this.end()});
      Events.on('player:close',()=>{this.item=null;this.end()});
      Events.on('player:enter-pip',()=>{this.push();NativeBridge.playback.enterPip()});
      video.addEventListener('playing',()=>{this.started=true;this.push()});
      ['pause','seeked','durationchange','loadedmetadata'].forEach(type=>video.addEventListener(type,()=>this.push()));
      video.addEventListener('ended',()=>this.end());
      new ResizeObserver(()=>this.push()).observe(byId('stage'));
      NativeBridge.playback.onAction(message=>this.ACTIONS[message?.action]?.(message));
      NativeBridge.playback.onPipChange(({active})=>{
        document.body.classList.toggle('pip',active);
        Events.emit('player:pip',{active});
      });
      if(Platform.isNativeApp)this.carryOnInBackground(video);
    },
    /** The WebView pauses the picture when the page is hidden (app left, floating window closed, screen off), and may
     *  do so again a moment after the first resume. It plays on when asked, so a title that was playing is resumed, for
     *  a few tries inside a short window; the foreground service is what keeps the process alive. A pause the user asked
     *  for (notification, headset, lock screen) is respected, and so is the end of the title. */
    carryOnInBackground(video){
      let leftAt=0;
      let carrying=false;
      let resumes=0;
      document.addEventListener('visibilitychange',()=>{
        carrying=document.hidden&&this.started&&!video.paused;
        leftAt=performance.now();
        resumes=0;
        this.userPaused=false;
      });
      video.addEventListener('pause',()=>{
        if(!carrying||!document.hidden||this.userPaused||video.ended)return;
        if(performance.now()-leftAt>BACKGROUND_RESUME_MS||resumes>=BACKGROUND_RESUME_TRIES)return;
        resumes++;
        video.play().catch(()=>{});
      });
    },
    end(){
      this.started=false;
      if(!this.sent)return;
      this.sent=false;
      NativeBridge.playback.stop();
    },
    push(){
      if(!this.item||!this.started)return;
      this.sent=true;
      const video=byId('v');
      const box=byId('stage').getBoundingClientRect();
      NativeBridge.playback.update({
        title:byId('title')?.textContent||this.item.name||'',
        subtitle:this.item.group||'',
        playing:!video.paused&&!video.ended,
        live:!this.item.isVod,
        position:video.currentTime||0,
        duration:Number.isFinite(video.duration)?video.duration:0,
        ratio:[video.videoWidth||16,video.videoHeight||9],
        // The window shrinks to the picture while floating; the native side keeps the last full-size rect as its animation hint.
        rect:document.body.classList.contains('pip')?undefined:{x:box.x,y:box.y,width:box.width,height:box.height}
      });
    }
  };

  [SettingsEntry,SearchHint,HidingTopBar,SettingsPage,StatusBarTone,PlaybackSession].forEach(feature=>feature.init());
})();
