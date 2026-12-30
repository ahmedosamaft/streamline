/* Mobile player controls (YouTube style): a touch overlay drawn inside the video frame, replacing the
 * button row that used to sit under it. It is a thin view over the existing player:
 *   - state comes from the <video>, the app's own action buttons and the "player:*" events (js/app.js);
 *   - commands go back through those same buttons / "player:*" intents, so playback logic stays in app.js.
 * Loads on every platform but does nothing unless Platform.profile is "mobile". */
(function(){
  'use strict';
  if(!Platform.isMobile)return;

  const byId=id=>document.getElementById(id);
  const video=byId('v');
  const stage=byId('stage');
  const statusLine=byId('msg');
  if(!video||!stage||!statusLine)return;

  const AUTO_HIDE_MS=3500;  // controls fade out this long after the last touch while playing
  const DOUBLE_TAP_MS=280;  // a second tap inside this window skips instead of toggling the controls
  const SKIP_SECONDS=10;    // matches #seekBackBtn / #seekFwdBtn in js/app.js
  const DRAG_SLOP=8;        // a touch must travel this far before it counts as a drag
  const MINIMIZE_FLING=.45; // px per ms: a flick faster than this counts even when it is short
  const SYSTEM_EDGE=24;     // in fullscreen a touch this close to the top pulls the status bar down: that one is the system's
  const MINI_MOVE_MS=240;   // length of the shrink / grow animation of the mini player
  const LANDSCAPE=window.matchMedia('(orientation:landscape) and (max-height:500px)');

  const isFullscreen=()=>document.body.classList.contains('stage-fs');
  const clamp=(n,lo,hi)=>Math.min(hi,Math.max(lo,n));
  const clock=seconds=>{
    const s=Math.max(0,Math.floor(Number(seconds)||0));
    const h=Math.floor(s/3600),m=Math.floor(s%3600/60),r=String(s%60).padStart(2,'0');
    return h?`${h}:${String(m).padStart(2,'0')}:${r}`:`${m}:${r}`;
  };

  /** What the overlay knows about the current playback; fed by the "player:*" events and the <video>. */
  const model={item:null,status:'idle',statusText:'',buffering:false};

  // ---- icons (stroke style; the .f class marks the filled shapes) ----
  const icon=(body,cls='')=>`<svg viewBox="0 0 24 24" aria-hidden="true"${cls?` class="${cls}"`:''}>${body}</svg>`;
  const HEART='M12 21.5C5 16.5 2 12.5 2 8.6 2 5.6 4.3 3.5 7 3.5c2 0 3.9 1.1 5 2.9 1.1-1.8 3-2.9 5-2.9 2.7 0 5 2.1 5 5.1 0 3.9-3 7.9-10 12.9z'; // same shape as the catalog hearts
  const SKIP_ARROW='<path d="M12 6a7 7 0 1 1-7 7"/><path class="f" d="M12 2.5 7.5 6 12 9.5z"/>';
  const ICONS={
    close:icon('<path d="M6 6l12 12M18 6L6 18"/>','i-close'),
    collapse:icon('<path d="M6 9l6 6 6-6"/>','i-down'),
    episodes:icon('<path d="M3 6h12M3 12h8M3 18h8"/><path class="f" d="M15 11.5v7l6-3.5z"/>'),
    restart:icon('<path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5"/><path d="M3.5 3.5v5h5"/>'),
    captions:icon('<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M10 10.2a2 2 0 1 0 0 3.6M17 10.2a2 2 0 1 0 0 3.6"/>'),
    pip:icon('<rect x="3" y="5" width="18" height="14" rx="2.5"/><rect class="f" x="12" y="11.5" width="6" height="4.5" rx="1"/>'),
    heart:icon(`<path d="${HEART}"/>`),
    rewind:icon(`${SKIP_ARROW}<text x="12" y="16.6" text-anchor="middle">${SKIP_SECONDS}</text>`),
    forward:icon(`<g transform="matrix(-1 0 0 1 24 0)">${SKIP_ARROW}</g><text x="12" y="16.6" text-anchor="middle">${SKIP_SECONDS}</text>`),
    play:icon('<path class="f" d="M8 5.5v13l11-6.5z"/>','i-play'),
    pause:icon('<rect class="f" x="6.5" y="5" width="4" height="14" rx="1.2"/><rect class="f" x="13.5" y="5" width="4" height="14" rx="1.2"/>','i-pause'),
    expand:icon('<path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M16 21h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/>','i-expand'),
    shrink:icon('<path d="M8 3v3a2 2 0 0 1-2 2H3M21 8h-3a2 2 0 0 1-2-2V3M16 21v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/>','i-shrink'),
    skipBack:icon('<path d="M11 17l-5-5 5-5M18 17l-5-5 5-5"/>'),
    skipForward:icon('<path d="M13 17l5-5-5-5M6 17l5-5-5-5"/>'),
    skipNext:icon('<path class="f" d="M6 5.5v13l9.5-6.5z"/><path d="M18.5 5.5v13"/>')
  };

  const MARKUP=`
    <div class="mp-top">
      <button type="button" class="mp-btn" data-act="dismiss" aria-label="Minimize player">${ICONS.collapse}${ICONS.close}</button>
      <div class="mp-title" dir="auto"></div>
      <div class="mp-tools">
        <button type="button" class="mp-btn" data-act="episodes" aria-label="Episodes">${ICONS.episodes}</button>
        <button type="button" class="mp-btn" data-act="restart" aria-label="Start over">${ICONS.restart}</button>
        <button type="button" class="mp-btn" data-act="subtitles" aria-label="Subtitles">${ICONS.captions}</button>
        <button type="button" class="mp-btn" data-act="pip" aria-label="Picture in picture">${ICONS.pip}</button>
        <button type="button" class="mp-btn" data-act="favorite" aria-label="Favorite">${ICONS.heart}</button>
      </div>
    </div>
    <div class="mp-center">
      <button type="button" class="mp-btn mp-skip" data-act="rewind" aria-label="Back ${SKIP_SECONDS} seconds">${ICONS.rewind}</button>
      <button type="button" class="mp-btn mp-play" data-act="toggle" aria-label="Play or pause">${ICONS.play}${ICONS.pause}</button>
      <button type="button" class="mp-btn mp-skip" data-act="forward" aria-label="Forward ${SKIP_SECONDS} seconds">${ICONS.forward}</button>
      <div class="mp-spinner"></div>
    </div>
    <div class="mp-caption"></div>
    <div class="mp-bottom">
      <div class="mp-row">
        <span class="mp-time"><b class="mp-now">0:00</b><span class="mp-total"></span></span>
        <span class="mp-live">LIVE</span>
        <button type="button" class="mp-btn" data-act="next" aria-label="Next episode">${ICONS.skipNext}</button>
        <button type="button" class="mp-btn" data-act="fullscreen" aria-label="Fullscreen">${ICONS.expand}${ICONS.shrink}</button>
      </div>
      <div class="mp-seek" role="slider" aria-label="Seek"><div class="mp-track"><div class="mp-fill"></div><div class="mp-knob"></div></div></div>
    </div>
    <div class="mp-mini"></div>
    <div class="mp-flash mp-flash-left">${ICONS.skipBack}<b></b></div>
    <div class="mp-flash mp-flash-right">${ICONS.skipForward}<b></b></div>`;

  /** The mini player's bar (see MiniPlayer): the picture itself stays in the stage and docks to the left of this. */
  const MINI_MARKUP=`
    <div class="mini-text"><b class="mini-title" dir="auto"></b><span class="mini-sub" dir="auto"></span></div>
    <button type="button" class="mini-btn" data-act="toggle" aria-label="Play or pause">${ICONS.play}${ICONS.pause}</button>
    <button type="button" class="mini-btn" data-act="close" aria-label="Close player">${ICONS.close}</button>`;

  /** The app keeps its own (desktop/TV) action buttons up to date. The overlay mirrors them and presses them,
   *  so "what can this item do" (episodes? start over? favorited?) lives in one place: js/app.js. */
  const AppButtons={
    ids:{toggle:'playPauseBtn',rewind:'seekBackBtn',forward:'seekFwdBtn',subtitles:'subBtn',favorite:'favCur',restart:'restartBtn',episodes:'openSeriesCurBtn',next:'nextEpBtn',fullscreen:'fs',close:'closePlayerBtn'},
    el(name){return byId(this.ids[name])},
    press(name){this.el(name)?.click()},
    shown(name){const el=this.el(name);return Boolean(el)&&!el.hidden},
    on(name){return Boolean(this.el(name)?.classList.contains('pri'))},
    /** Calls back whenever the app re-labels, hides or shows one of these buttons. */
    observe(names,callback){
      const observer=new MutationObserver(callback);
      for(const name of names){
        const el=this.el(name);
        if(el)observer.observe(el,{attributes:true,attributeFilter:['class','hidden']});
      }
    }
  };

  /** The overlay view: builds the markup and mirrors the player state into classes (see styles/mobile.css). */
  const Overlay={
    root:null,
    parts:{},
    queued:0,
    init(){
      const root=document.createElement('div');
      root.className='mp paused';
      root.innerHTML=MARKUP;
      root.addEventListener('contextmenu',e=>e.preventDefault());
      // Kept in front of the subtitles so ".mp.show ~ .subov" can lift them above the controls.
      stage.insertBefore(root,byId('subOv'));
      const part=selector=>root.querySelector(selector);
      this.root=root;
      this.parts={
        title:part('.mp-title'),now:part('.mp-now'),total:part('.mp-total'),seek:part('.mp-seek'),caption:part('.mp-caption'),
        flash:{left:part('.mp-flash-left'),right:part('.mp-flash-right')}
      };
      AppButtons.observe(['subtitles','favorite','restart','episodes','next'],()=>this.queueSync());
      NativeBridge.playback.supportsPip().then(supported=>this.set('can-pip',supported));
      const title=byId('title');
      if(title)new MutationObserver(()=>this.queueSync()).observe(title,{childList:true,characterData:true,subtree:true});
    },
    set(name,on){this.root.classList.toggle(name,Boolean(on))},
    has(name){return this.root.classList.contains(name)},
    queueSync(){
      if(this.queued)return;
      this.queued=requestAnimationFrame(()=>{this.queued=0;this.sync()});
    },
    sync(){
      const {item,status}=model;
      this.set('paused',video.paused||video.ended);
      this.set('live',Boolean(item)&&!item.isVod);
      this.set('loading',status==='loading'||(status==='ready'&&model.buffering));
      this.set('err',status==='error');
      this.set('fav',AppButtons.on('favorite'));
      this.set('cc',AppButtons.on('subtitles'));
      this.set('can-restart',AppButtons.shown('restart'));
      this.set('can-episodes',AppButtons.shown('episodes'));
      this.set('can-next',AppButtons.shown('next'));
      this.parts.title.textContent=byId('title')?.textContent||'';
      this.parts.caption.textContent=status==='loading'?model.statusText:'';
      this.renderProgress();
    },
    renderProgress(){
      if(Scrubber.active)return;
      const duration=video.duration;
      const known=Number.isFinite(duration)&&duration>0;
      const position=video.currentTime||0;
      this.paint(known?position/duration:0,position,known?duration:0);
    },
    paint(fraction,position,duration){
      this.root.style.setProperty('--p',(clamp(fraction,0,1)*100).toFixed(2));
      this.parts.now.textContent=clock(position);
      this.parts.total.textContent=duration?` / ${clock(duration)}`:'';
    },
    /** Double-tap feedback ("10 seconds" on the tapped side); restarts the CSS animation on every tap. */
    flash(side,seconds){
      const el=this.parts.flash[side];
      el.querySelector('b').textContent=`${seconds} seconds`;
      el.classList.remove('go');
      void el.offsetWidth;
      el.classList.add('go');
    }
  };

  /** Show / auto-hide of the controls. Nothing hides while paused, loading, failed or scrubbing. */
  const Controls={
    timer:0,
    show(){
      Overlay.sync();
      Overlay.set('show',true);
      this.schedule();
    },
    hide(){
      clearTimeout(this.timer);
      Overlay.set('show',false);
    },
    toggle(){Overlay.has('show')?this.hide():this.show()},
    schedule(){
      clearTimeout(this.timer);
      if(!Overlay.has('show')||this.pinned())return;
      this.timer=setTimeout(()=>this.hide(),AUTO_HIDE_MS);
    },
    pinned(){return video.paused||video.ended||model.status!=='ready'||Scrubber.active}
  };

  /** What each overlay button does. Playback logic stays in js/app.js; these only press its buttons or send intents. */
  const COMMANDS={
    toggle:()=>AppButtons.press('toggle'),
    rewind:()=>AppButtons.press('rewind'),
    forward:()=>AppButtons.press('forward'),
    subtitles:()=>AppButtons.press('subtitles'),
    favorite:()=>AppButtons.press('favorite'),
    restart:()=>AppButtons.press('restart'),
    next:()=>AppButtons.press('next'),
    pip:()=>Events.emit('player:enter-pip'),
    fullscreen(){
      Orientation.reset();
      AppButtons.press('fullscreen');
    },
    /** Top-left chevron: leaves fullscreen first, then shrinks the player into the mini bar (its ✕ closes it).
     *  A failed stream has nothing worth keeping, so there it closes the player instead. */
    dismiss(){
      Orientation.reset();
      if(isFullscreen())Events.emit('player:set-fullscreen',{on:false});
      else if(MiniPlayer.canMinimize())MiniPlayer.minimize();
      else AppButtons.press('close');
    },
    /** The episode list sits in the page below the player, so fullscreen is left first. */
    episodes(){
      if(isFullscreen())Events.emit('player:set-fullscreen',{on:false});
      AppButtons.press('episodes');
    }
  };
  const execute=name=>{
    COMMANDS[name]?.();
    Overlay.sync();
    Controls.schedule();
  };

  /** Taps on the picture: one tap toggles the controls, a quick second tap on the left/right third skips ±10s
   *  (keep tapping to keep skipping, like YouTube). */
  const Gestures={
    last:{at:0,zone:''},
    chain:{side:'',seconds:0,at:0},
    pendingToggle:0,
    zoneAt(clientX){
      const box=Overlay.root.getBoundingClientRect();
      const x=(clientX-box.left)/box.width;
      return x<.33?'left':(x>.67?'right':'center');
    },
    tap(e){
      const at=performance.now();
      const zone=this.zoneAt(e.clientX);
      const repeated=zone!=='center'&&zone===this.last.zone&&at-this.last.at<DOUBLE_TAP_MS;
      this.last={at,zone};
      clearTimeout(this.pendingToggle);
      if(repeated)return this.skip(zone,at);
      this.pendingToggle=setTimeout(()=>Controls.toggle(),DOUBLE_TAP_MS);
    },
    skip(side,at){
      AppButtons.press(side==='left'?'rewind':'forward');
      const continued=this.chain.side===side&&at-this.chain.at<900;
      this.chain={side,seconds:(continued?this.chain.seconds:0)+SKIP_SECONDS,at};
      Overlay.flash(side,this.chain.seconds);
      Overlay.renderProgress();
    }
  };

  /** Drag the progress bar to seek (VOD only). The position is committed on release through "player:seek-to". */
  const Scrubber={
    active:false,
    fraction:0,
    init(){
      const bar=Overlay.parts.seek;
      bar.addEventListener('pointerdown',e=>this.start(e));
      bar.addEventListener('pointermove',e=>{if(this.active)this.move(e)});
      bar.addEventListener('pointerup',()=>this.finish(true));
      bar.addEventListener('pointercancel',()=>this.finish(false));
    },
    seekable(){return Boolean(model.item?.isVod)&&Number.isFinite(video.duration)&&video.duration>0},
    start(e){
      if(!this.seekable())return;
      e.preventDefault();
      this.active=true;
      try{Overlay.parts.seek.setPointerCapture(e.pointerId)}catch{}
      Overlay.set('scrub',true);
      clearTimeout(Controls.timer);
      this.move(e);
    },
    move(e){
      const box=Overlay.parts.seek.getBoundingClientRect();
      this.fraction=clamp((e.clientX-box.left)/box.width,0,1);
      Overlay.paint(this.fraction,this.fraction*video.duration,video.duration);
    },
    finish(commit){
      if(!this.active)return;
      this.active=false;
      Overlay.set('scrub',false);
      if(commit)Events.emit('player:seek-to',{time:this.fraction*video.duration});
      Overlay.renderProgress();
      Controls.schedule();
    }
  };

  /** Turning the phone sideways while watching enters fullscreen; turning it back leaves it (only if we entered it).
   *  "Sideways" needs both a landscape-shaped window and a rotated screen: the floating picture-in-picture window is
   *  landscape-shaped too, but the screen underneath is not rotated. */
  const Orientation={
    autoEntered:false,
    init(){
      LANDSCAPE.addEventListener('change',()=>this.apply());
      screen.orientation?.addEventListener?.('change',()=>this.apply());
    },
    sideways(){return LANDSCAPE.matches&&(screen.orientation?.type?.startsWith('landscape')??true)},
    apply(){
      if(!model.item||MiniPlayer.active)return; // the mini player stays a bar when the phone is turned
      if(this.sideways()){
        if(isFullscreen())return;
        this.autoEntered=true;
        Events.emit('player:set-fullscreen',{on:true,lock:false});
      }else if(this.autoEntered){
        this.autoEntered=false;
        Events.emit('player:set-fullscreen',{on:false});
      }
    },
    reset(){this.autoEntered=false}
  };

  /** Playback failure card (#msg): adds the Try again / Close buttons. The app rewrites #msg on every status change.
   *  Retrying is pointless when the device simply cannot open the file format, so only Close is offered then. */
  const FailureCard={
    init(){
      Events.on('player:status',({state,retryable})=>{
        if(state!=='error')return;
        const canRetry=retryable!==false;
        const actions=document.createElement('div');
        actions.className='mp-msg-actions';
        actions.innerHTML=(canRetry?'<button type="button" class="pill pri" data-msg-act="retry">Try again</button>':'')
          +`<button type="button" class="pill${canRetry?'':' pri'}" data-msg-act="close">Close</button>`;
        statusLine.appendChild(actions);
      });
      statusLine.addEventListener('click',e=>{
        const action=e.target.closest('[data-msg-act]')?.dataset.msgAct;
        if(action==='retry')Events.emit('player:retry');
        else if(action==='close')AppButtons.press('close');
      });
    }
  };

  /** In-app mini player (YouTube style). Dragging the picture down shrinks it into a bar above the bottom navigation, so
   *  the catalog can be browsed while the title keeps playing; tapping the bar (or dragging it up) brings the player back.
   *  Layout and gestures only: playback is untouched and the <video> never leaves its element. The moves are animated
   *  with "FLIP": measure the picture, switch the layout, then play the difference back as a transform. */
  const MiniPlayer={
    active:false,
    animating:false,
    swallowClick:false, // a drag ends with a click on the same element (mouse); that click is not a tap
    clickTimer:0,
    drag:null,
    main:document.querySelector('main'),
    init(){
      const bar=document.createElement('div');
      bar.className='mini-bar paused';
      bar.innerHTML=MINI_MARKUP;
      this.main.appendChild(bar);
      this.bar=bar;
      this.title=bar.querySelector('.mini-title');
      this.sub=bar.querySelector('.mini-sub');
      bar.addEventListener('click',e=>{
        if(this.swallowClick)return;
        const action=e.target.closest('[data-act]')?.dataset.act;
        if(action==='toggle')AppButtons.press('toggle');
        else if(action==='close')AppButtons.press('close');
        else this.expand();
      });
      [Overlay.root,bar].forEach(el=>this.track(el));
      // Back peels the layers from the top: fullscreen, the expanded player (-> mini bar; closed after a failure), the
      // series page below it, and last the docked mini bar, which the app's own "player" handler closes.
      BackNavigator.register({id:'miniplayer',priority:85,canHandle:()=>this.covering(),handle:()=>this.canMinimize()?this.minimize():AppButtons.press('close')});

      Events.on('player:open',item=>{
        this.label(item);
        if(this.active)this.expand(); // picking another title brings the player back
      });
      Events.on('player:close',()=>this.reset());
      // The failure card lives in the picture, which is too small here: show it.
      Events.on('player:status',({state})=>{if(state==='error'&&this.active)this.expand()});
      ['play','pause','ended','emptied'].forEach(type=>video.addEventListener(type,()=>this.syncState()));
      ['timeupdate','durationchange','loadedmetadata','seeked'].forEach(type=>video.addEventListener(type,()=>this.paint()));
    },
    /** The expanded player is on screen: not docked as the mini bar, not fullscreen, not the floating window. */
    covering(){
      return Boolean(model.item)&&!this.active&&!isFullscreen()&&!document.body.classList.contains('pip');
    },
    /** Only the plain inline player can shrink: not in fullscreen or the floating window, not once the stream failed. */
    canMinimize(){
      return this.covering()&&model.status!=='error';
    },
    minimize(){
      if(!this.canMinimize()||this.animating)return;
      this.flip(()=>this.set(true));
    },
    expand(){
      if(!this.active||this.animating)return;
      const arrived=()=>{Controls.show();Orientation.apply()};
      if(Orientation.sideways()){ // the phone is turned: fullscreen follows at once, nothing to animate towards
        this.set(false);
        arrived();
        return;
      }
      this.flip(()=>this.set(false),arrived);
    },
    set(active){
      this.active=active;
      document.body.classList.toggle('mini',active);
      if(active){Controls.hide();this.paint()}
      this.syncState();
      Events.emit('player:mini',{active});
    },
    /** The player closed: leave the mini state at once, whatever was in flight. */
    reset(){
      this.drag=null;
      stage.getAnimations().forEach(animation=>animation.cancel());
      stage.style.transform='';
      stage.style.transformOrigin='';
      document.body.classList.remove('mini-drag','mini-anim');
      this.animating=false;
      if(this.active)this.set(false);
    },

    label(item){
      this.title.textContent=byId('title')?.textContent||item.name||'';
      this.sub.textContent=item.group||'';
    },
    syncState(){this.bar.classList.toggle('paused',video.paused||video.ended)},
    /** The hairline along the top of the bar: how far the title is (a live channel has no end, so its line is full). */
    paint(){
      if(!this.active)return;
      const live=Boolean(model.item)&&!model.item.isVod;
      const known=Number.isFinite(video.duration)&&video.duration>0;
      const fraction=live?1:(known?clamp(video.currentTime/video.duration,0,1):0);
      this.bar.style.setProperty('--p',(fraction*100).toFixed(2));
    },

    // ---- gestures: one tracker for every state, and the picture follows the finger. On the picture: down minimizes, up goes
    //      fullscreen; in fullscreen down leaves it again; on the docked bar up brings the player back. ----
    track(el){
      el.addEventListener('pointerdown',e=>this.onDown(e));
      el.addEventListener('pointermove',e=>this.onMove(e));
      el.addEventListener('pointerup',e=>this.onUp(e));
      el.addEventListener('pointercancel',e=>this.onUp(e,true));
    },
    onDown(e){
      if(this.animating||(e.pointerType==='mouse'&&e.button!==0))return;
      if(e.target.closest('.mp-seek'))return; // the progress bar has its own drag; a drag that starts on any button still counts
      const full=isFullscreen()&&!document.body.classList.contains('pip');
      if(full?e.clientY<SYSTEM_EDGE:!this.active&&!this.canMinimize())return;
      this.drag={full,up:false,id:e.pointerId,x:e.clientX,y:e.clientY,moving:false,done:false,samples:[[performance.now(),e.clientY]]};
    },
    onMove(e){
      const d=this.drag;
      if(!d||d.done||e.pointerId!==d.id)return;
      const dx=e.clientX-d.x,dy=e.clientY-d.y;
      d.samples.push([performance.now(),e.clientY]);
      if(d.samples.length>6)d.samples.shift();
      if(!d.moving){
        if(Math.hypot(dx,dy)<DRAG_SLOP)return;
        const wanted=this.active?dy<0:(!d.full||dy>0);
        d.up=dy<0;
        if(!wanted||Math.abs(dx)>Math.abs(dy)){this.drag=null;return} // sideways or the wrong way: not ours
        d.moving=true;
        this.holdClick();
        if(this.active){d.done=true;this.expand();return} // a swipe up on the bar needs no follow-through
        e.currentTarget.setPointerCapture?.(e.pointerId);
        this.startFollow(d);
      }
      if(d.up||d.full)this.stretch(d,dy);
      else this.follow(d,dy);
    },
    onUp(e,cancelled=false){
      const d=this.drag;
      if(!d||e.pointerId!==d.id)return;
      this.drag=null;
      if(!d.moving)return;
      this.holdClick();
      if(d.done)return;
      const way=d.up?-1:1;
      const travelled=way*(e.clientY-d.y);
      const far=travelled>Math.min(d.from.height*.3,90);
      const flung=travelled>DRAG_SLOP*3&&way*this.velocity(d)>MINIMIZE_FLING; // a quick flick counts, a twitch does not
      if(cancelled||!(far||flung))this.settleBack();
      else if(d.up||d.full)this.setFullscreen(d.up);
      else this.minimize();
    },
    /** The click that closes a drag must not count as a tap. */
    holdClick(){
      this.swallowClick=true;
      clearTimeout(this.clickTimer);
      this.clickTimer=setTimeout(()=>{this.swallowClick=false},350);
    },
    velocity(d){
      const [t0,y0]=d.samples[0];
      const [t1,y1]=d.samples[d.samples.length-1];
      return (y1-y0)/Math.max(1,t1-t0);
    },
    /** Where the picture ends up: the left end of the bar, right above the bottom navigation. */
    dock(){
      const rail=byId('rail');
      const bottom=rail.offsetHeight?rail.getBoundingClientRect().top:innerHeight;
      const height=parseFloat(getComputedStyle(document.body).getPropertyValue('--mini-h'))||60;
      return{left:0,top:bottom-height,width:height*16/9,height};
    },
    startFollow(d){
      Controls.hide();
      document.body.classList.add('mini-drag');
      d.from=stage.getBoundingClientRect();
      d.to=this.dock();
      stage.style.transformOrigin='0 0';
    },
    /** The picture trails the finger and shrinks on its way to the dock, so letting go anywhere is already close. */
    follow(d,dy){
      const travel=Math.max(1,d.to.top-d.from.top);
      const moved=clamp(dy,0,travel);
      const progress=moved/travel;
      const scale=1+(d.to.width/d.from.width-1)*progress;
      stage.style.transform=`translate(${(d.to.left-d.from.left)*progress}px,${moved}px) scale(${scale})`;
    },
    /** On the way into fullscreen the picture swells under the finger, on the way out it shrinks: a hint of what letting go will do. */
    stretch(d,dy){
      const {width,height}=d.from;
      const moved=clamp(d.up?-dy:dy,0,height*.5);
      const scale=1+(d.up?.24:-.24)*moved/height;
      const shift=d.up?-moved*.2:moved*.4;
      stage.style.transform=`translate(${width*(1-scale)/2}px,${height*(1-scale)/2+shift}px) scale(${scale})`;
    },
    setFullscreen(on){
      stage.style.transform='';
      stage.style.transformOrigin='';
      document.body.classList.remove('mini-drag');
      Orientation.reset(); // the viewer chose: turning the phone no longer undoes it
      Events.emit('player:set-fullscreen',{on});
    },
    settleBack(){
      const current=stage.style.transform;
      stage.style.transform='';
      this.run([{transform:current},{transform:'none'}]);
    },
    /** Runs `change` (which switches the layout) and animates the picture from where it was to where it ends up. */
    flip(change,done){
      const first=stage.getBoundingClientRect(); // includes the drag transform, so a released drag carries on from its spot
      stage.style.transform='';
      document.body.classList.add('mini-anim');
      change();
      const last=stage.getBoundingClientRect();
      if(!last.width||!last.height){this.run([],done);return}
      this.run([
        {transform:`translate(${first.left-last.left}px,${first.top-last.top}px) scale(${first.width/last.width},${first.height/last.height})`},
        {transform:'none'}
      ],done);
    },
    run(keyframes,done){
      this.animating=true;
      document.body.classList.remove('mini-drag');
      document.body.classList.add('mini-anim');
      stage.style.transformOrigin='0 0';
      let ended=false;
      const finish=()=>{
        if(ended)return;
        ended=true;
        stage.style.transformOrigin='';
        document.body.classList.remove('mini-anim');
        this.animating=false;
        done?.();
      };
      if(!keyframes.length)return finish();
      const animation=stage.animate(keyframes,{duration:MINI_MOVE_MS,easing:'cubic-bezier(.2,.8,.2,1)'});
      animation.onfinish=animation.oncancel=finish;
      setTimeout(finish,MINI_MOVE_MS+200); // a hidden page does not tick animations
    }
  };

  /** Connects the app's player events and the <video> to the overlay. */
  const Session={
    init(){
      Events.on('player:open',item=>{
        model.item=item;
        model.buffering=false;
        Orientation.apply();
        Controls.show();
      });
      Events.on('player:status',({state,text})=>{
        model.status=state;
        model.statusText=text;
        if(state!=='ready')model.buffering=false;
        Overlay.sync();
        if(state==='ready')Controls.schedule();
        else if(model.item)Controls.show();
      });
      Events.on('player:close',()=>{
        Object.assign(model,{item:null,status:'idle',statusText:'',buffering:false});
        Orientation.reset();
        Controls.hide();
        Overlay.sync();
      });
      // A page (subtitles, settings) was closed: bring the controls back so the new state is visible.
      Events.on('dialog:close',()=>{if(model.item)Controls.show()});
      // The floating window shows the bare picture: the controls step aside and come back with the page.
      Events.on('player:pip',({active})=>{
        if(active)Controls.hide();
        else if(model.item)Controls.show();
      });

      const onVideo=(types,handler)=>types.forEach(type=>video.addEventListener(type,handler));
      onVideo(['play'],()=>{Overlay.sync();Controls.schedule()});
      onVideo(['playing'],()=>{model.buffering=false;Overlay.sync();Controls.schedule()});
      onVideo(['pause','ended'],()=>{Overlay.sync();if(model.item)Controls.show()});
      onVideo(['waiting'],()=>{model.buffering=true;Overlay.sync()});
      onVideo(['canplay','seeked'],()=>{model.buffering=false;Overlay.sync()});
      onVideo(['timeupdate','durationchange','loadedmetadata'],()=>Overlay.renderProgress());
    }
  };

  Overlay.init();
  Overlay.root.addEventListener('click',e=>{
    e.stopPropagation(); // the app's own stage click handler (fullscreen play/pause) must not see touches on the overlay
    if(MiniPlayer.swallowClick)return;
    if(MiniPlayer.active){MiniPlayer.expand();return}
    const command=e.target.closest('[data-act]')?.dataset.act;
    if(command)execute(command);
    else if(!e.target.closest('.mp-seek'))Gestures.tap(e);
  });
  [Scrubber,Orientation,FailureCard,MiniPlayer,Session].forEach(feature=>feature.init());
})();
