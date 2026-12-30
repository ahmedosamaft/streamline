/* SafetyNet: the last line of defence against a dead or blank screen.
 *  - window "error" / "unhandledrejection" are logged (the app forwards them into its log buffer through
 *    subscribe()) and shown as a small non-blocking toast; one failing feature never takes the rest down.
 *  - Boot guard: if the app script dies before markReady(), a card offers Reload / Clear cached catalog / Reset settings instead of
 *    leaving the loading screen up forever.
 *  - Connectivity: offline banner + "net:offline"/"net:online" events (Events bus) so features can retry by themselves.
 * Loaded first (before the app) from <head>; it only needs the DOM lazily. */
(function(global){
  'use strict';
  const doc=global.document;
  const CACHE_KEYS=['fastBootV1','cacheV2','cache'];   // saved catalog snapshots only: logins, favourites and history stay
  // Preferences only; the registry (Core.Storage.KEYS, `setting: true`) names the same keys and a unit test keeps the lists equal.
  const SETTING_KEYS=['proxyUrl','uaChoice','workingUA','tvMode','hideFooter','vol','subSize','subColor','subBgColor','subBgAlpha','subLang','subLangPref','theme','fx','style','glassSlow'];
  const CACHE_DB='streamline_cache_db';
  const BOOT_WATCHDOG_MS=25000;
  const BENIGN=/ResizeObserver loop|^Script error\.?$|The play\(\) request was interrupted|The operation was aborted|AbortError/i;
  const MAX_BUFFER=200;

  const buffer=[];
  const listeners=new Set();
  const seen=new Map();
  let ready=false,fatalShown=false,watchdog=0;
  const toastTimes=[];

  // The shared redactor (js/core/redact.js, loaded just before this file); the two rules are what is left if it ever fails to load.
  const redactBasic=s=>String(s==null?'':s)
    .replace(/([?&](?:password|pass|pwd|token)=)[^&#\s"']*/gi,'$1***')
    .replace(/(\/(?:live|movie|series)\/[^/\s"']+\/)[^/\s"']+(\/)/gi,'$1***$2');
  const redact=s=>{
    try{const R=global.StreamlineCore&&global.StreamlineCore.Redact;if(R)return R.text(s)}catch{}
    return redactBasic(s);
  };

  function describe(err){
    if(err&&typeof err==='object'&&('message' in err||'stack' in err))return{name:err.name||'Error',message:String(err.message||''),stack:String(err.stack||'')};
    let text;
    try{text=typeof err==='string'?err:JSON.stringify(err)}catch{}
    return{name:'',message:String(text??err),stack:''};
  }

  function push(entry){
    buffer.push(entry);
    if(buffer.length>MAX_BUFFER)buffer.shift();
    listeners.forEach(fn=>{try{fn(entry)}catch{}});
  }

  /* ---------- toast ---------- */
  let host=null;
  function ensureUi(){
    if(host||!doc.body)return host;
    const style=doc.createElement('style');
    style.id='slSafetyNetStyle';
    style.textContent=`
.sl-host{position:fixed;left:50%;bottom:calc(22px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);z-index:2147483000;display:flex;flex-direction:column;gap:8px;align-items:center;max-width:min(92vw,760px);pointer-events:none}
.sl-toast{background:#1d1d1f;color:#fff;border:1px solid rgba(255,255,255,.18);border-radius:12px;padding:10px 16px;font:500 15px/1.4 system-ui,"Segoe UI",Roboto,sans-serif;box-shadow:0 8px 28px rgba(0,0,0,.5);opacity:0;transform:translateY(8px);transition:opacity .18s,transform .18s;overflow-wrap:anywhere;text-align:center}
.sl-toast.show{opacity:1;transform:none}
.sl-toast.error{border-color:#ff5c5c}.sl-toast.warn{border-color:#ffb020}
body.tv-mode .sl-toast{font-size:26px;padding:16px 28px;border-radius:16px}
.sl-offline{position:fixed;top:calc(10px + env(safe-area-inset-top,0px));left:50%;transform:translateX(-50%);z-index:2147483000;background:#7a4a00;color:#fff;border-radius:999px;padding:7px 18px;font:600 14px/1.3 system-ui,"Segoe UI",Roboto,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.45);pointer-events:none;max-width:92vw;text-align:center}
.sl-offline[hidden]{display:none}
body.tv-mode .sl-offline{font-size:24px;padding:12px 30px}
.sl-fatal{position:fixed;inset:0;z-index:2147483600;background:#0f0f10;color:#f1f1f1;display:flex;align-items:center;justify-content:center;padding:24px;font:16px/1.5 system-ui,"Segoe UI",Roboto,sans-serif;text-align:center}
.sl-fatal h2{margin:0 0 8px;font-size:1.5em}.sl-fatal p{margin:0 auto 20px;max-width:34em;color:#b9b9b9}
.sl-fatal button{font:inherit;font-weight:600;color:#fff;background:#303034;border:2px solid transparent;border-radius:12px;padding:12px 22px;margin:6px;cursor:pointer}
.sl-fatal button:focus{outline:none;border-color:#fff;background:#4a4a50}
body.tv-mode .sl-fatal{font-size:clamp(22px,1.46vw,28px)}`;
    doc.head.appendChild(style);
    host=doc.createElement('div');
    host.className='sl-host';
    host.setAttribute('role','status');
    host.setAttribute('aria-live','polite');
    doc.body.appendChild(host);
    return host;
  }

  function toast(text,{kind='info',ms=4200}={}){
    const h=ensureUi();
    if(!h)return;
    while(h.children.length>=3)h.firstChild.remove();
    const el=doc.createElement('div');
    el.className=`sl-toast ${kind}`;
    el.textContent=String(text);
    h.appendChild(el);
    global.requestAnimationFrame?.(()=>el.classList.add('show'));
    setTimeout(()=>{el.classList.remove('show');setTimeout(()=>el.remove(),260)},ms);
  }

  /** Error toasts are rate limited (one per 5 s, three per minute) so a failing timer cannot bury the screen. */
  function errorToast(text){
    const now=Date.now();
    while(toastTimes.length&&now-toastTimes[0]>60000)toastTimes.shift();
    if(toastTimes.length>=3||(toastTimes.length&&now-toastTimes[toastTimes.length-1]<5000))return;
    toastTimes.push(now);
    toast(text,{kind:'error',ms:5200});
  }

  /* ---------- boot guard ---------- */
  function clearCachesAndReload(){
    try{CACHE_KEYS.forEach(k=>global.localStorage.removeItem(k))}catch{}
    try{global.indexedDB?.deleteDatabase(CACHE_DB)}catch{}
    setTimeout(()=>global.location.reload(),150);
  }
  /** Back to the defaults: the saved preferences go, the logins, favourites, history and progress stay. */
  function resetSettingsAndReload(){
    try{SETTING_KEYS.forEach(k=>global.localStorage.removeItem(k))}catch{}
    setTimeout(()=>global.location.reload(),150);
  }

  function showFatal(reason){
    if(fatalShown||!doc.body)return;
    fatalShown=true;
    ensureUi();
    doc.getElementById('appLoadingScreen')?.setAttribute('hidden','');
    const card=doc.createElement('div');
    card.className='sl-fatal';
    card.setAttribute('role','alertdialog');
    card.setAttribute('aria-label','Streamline could not start');
    const box=doc.createElement('div');
    const title=doc.createElement('h2');
    title.textContent='Streamline hit a problem while starting';
    const msg=doc.createElement('p');
    msg.textContent=`${reason?`${reason} `:''}Your playlists, favourites and history are safe. Reload the app, or clear the cached catalog or reset the settings if it keeps happening.`;
    const reload=doc.createElement('button');
    reload.type='button';reload.textContent='Reload';
    reload.onclick=()=>global.location.reload();
    const clear=doc.createElement('button');
    clear.type='button';clear.textContent='Clear cached catalog';
    clear.onclick=clearCachesAndReload;
    const reset=doc.createElement('button');
    reset.type='button';reset.textContent='Reset settings';
    reset.onclick=resetSettingsAndReload;
    box.append(title,msg,reload,clear,reset);
    card.appendChild(box);
    // The app's own remote handling is not running here: arrows move between the buttons, Enter activates.
    const buttons=[reload,clear,reset];
    card.addEventListener('keydown',e=>{
      if(!/^Arrow/.test(e.key))return;
      e.preventDefault();
      const step=/Left|Up/.test(e.key)?-1:1;
      buttons[(buttons.indexOf(doc.activeElement)+step+buttons.length)%buttons.length].focus();
    });
    doc.body.appendChild(card);
    reload.focus();
  }

  /* ---------- reporting ---------- */
  /** `fatal`: a synchronous crash while the app script is still starting means the UI cannot be trusted. */
  function report(error,{source='app',fatal=false,toastText=''}={}){
    const info=describe(error);
    const line=`${info.name?info.name+': ':''}${info.message}`.trim();
    if(BENIGN.test(line))return;
    const key=`${source}|${line}`;
    const entry=seen.get(key)||{count:0};
    entry.count++;
    seen.set(key,entry);
    if(seen.size>150)seen.delete(seen.keys().next().value);
    // Log the first three occurrences of a message, then only every 50th: a faulty timer must not flood the buffer.
    if(entry.count<=3||entry.count%50===0){
      push({
        ts:new Date().toISOString(),level:'ERROR',source:'safety-net',
        message:redact(`${source}: ${line||'unknown error'}${entry.count>3?` (x${entry.count})`:''}`),
        details:redact(info.stack.split('\n').slice(0,4).join(' | ').slice(0,500))
      });
    }
    if(!ready&&fatal)showFatal('');
    else if(entry.count===1||toastText)errorToast(toastText||'Something went wrong, but the app kept running. Details are in Settings > Logs.');
  }

  global.addEventListener('error',ev=>{
    const t=ev.target;
    if(t&&t!==global){
      // A resource failed: only a missing app script matters, poster/stream/lazy-library errors are handled where they happen.
      if(t.tagName==='SCRIPT'&&!ready)report(new Error(`Could not load ${redact(t.src||'a script')}`),{source:'boot',fatal:true});
      return;
    }
    report(ev.error||ev.message,{source:'error',fatal:true});
  },true);
  global.addEventListener('unhandledrejection',ev=>report(ev.reason,{source:'promise'}));

  /* ---------- connectivity ---------- */
  let online=global.navigator?.onLine!==false;
  let banner=null;
  function showBanner(on){
    if(!ensureUi())return;
    if(!banner){
      banner=doc.createElement('div');
      banner.className='sl-offline';
      banner.setAttribute('role','status');
      banner.textContent='You are offline. Playback and playlists resume when the connection is back.';
      doc.body.appendChild(banner);
    }
    banner.hidden=!on;
  }
  function setOnline(next){
    if(next===online)return;
    online=next;
    showBanner(!online);
    if(online)toast('Back online',{kind:'info',ms:2400});
    try{global.Events?.emit(online?'net:online':'net:offline')}catch{}
  }
  global.addEventListener('offline',()=>setOnline(false));
  global.addEventListener('online',()=>setOnline(true));
  if(!online){
    if(doc.readyState==='loading')doc.addEventListener('DOMContentLoaded',()=>showBanner(true),{once:true});
    else showBanner(true);
  }

  /* ---------- public surface ---------- */
  const SafetyNet={
    report,
    toast,
    isOnline:()=>online,
    /** Calls back with every entry so far, then with each new one (the app feeds them to its log buffer). */
    subscribe(fn){
      buffer.forEach(e=>{try{fn(e)}catch{}});
      listeners.add(fn);
      return()=>listeners.delete(fn);
    },
    /** Wraps a feature entry point: when it throws, the error is reported and `fallback` is returned. */
    guard(name,fn,fallback){
      return function guarded(...args){
        try{return fn.apply(this,args)}
        catch(err){report(err,{source:name});return fallback}
      };
    },
    /** The app's main script reached its end: from now on a crash is a toast, not a boot failure. */
    markReady(){
      ready=true;
      clearTimeout(watchdog);
    },
    recent:()=>buffer.slice(),
    clearCachesAndReload,
    resetSettingsAndReload
  };
  global.SafetyNet=SafetyNet;

  // The page is alive when app.js reaches its end; if it never does (script lost or hung), do not strand the loader.
  const arm=()=>{watchdog=setTimeout(()=>{if(!ready)showFatal('The app did not finish starting.')},BOOT_WATCHDOG_MS)};
  if(doc.readyState==='loading')doc.addEventListener('DOMContentLoaded',arm,{once:true});
  else arm();
})(window);
