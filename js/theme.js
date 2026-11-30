/* Theme registry (single source of truth for theme keys, names, swatches and the migration of old keys).
 * Loaded from <head> so the stored theme is applied before first paint (no flash of the default theme).
 * UMD: also loaded by the Node unit tests. */
(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory();
  else root.Theme=factory();
})(typeof self!=='undefined'?self:this,function(){
  'use strict';

  // g = brand gradient stops (accent), bg / surf = swatch colours for the picker, light = colour scheme.
  const LIST=[
    {key:'ember',name:'Ember',g:['#FF4F6D','#FF8A4C','#FFC247'],bg:'#0B0C14',surf:'#1E2040'},
    {key:'daylight',name:'Daylight',g:['#FF4F6D','#FF8A4C','#FFC247'],bg:'#F2F3F9',surf:'#FFFFFF',light:true},
    {key:'noir',name:'Noir',g:['#FF4F6D','#FF8A4C','#FFC247'],bg:'#000000',surf:'#18181F'},
    {key:'orchid',name:'Orchid',g:['#7C5CFF','#B45CFF','#FF7AC8'],bg:'#0D0A1A',surf:'#221B3D'},
    {key:'jade',name:'Jade',g:['#10B981','#4ADE80','#BEF264'],bg:'#071310',surf:'#152F28'},
    {key:'tide',name:'Tide',g:['#22D3EE','#38A9FF','#8B8CFF'],bg:'#071320',surf:'#16304A'}
  ];
  const DEFAULT='ember',DEFAULT_LIGHT='daylight',STORAGE_KEY='theme';

  // Keys saved by earlier versions (themes named after other products) map to the closest current theme.
  const LEGACY={'yt-dark':'ember','yt-light':'daylight',netflix:'noir',twitch:'orchid',spotify:'jade',ocean:'tide'};

  const byKey=key=>LIST.find(t=>t.key===key)||null;
  /** Current key for a stored/legacy/unknown value, or null when it matches nothing. */
  const resolve=key=>{
    const k=typeof key==='string'?key:''; // String() of a stored array/object is pointless, and of a deeply nested one it overflows the stack
    return byKey(k)?k:(Object.prototype.hasOwnProperty.call(LEGACY,k)?LEGACY[k]:null);
  };

  function readStored(){
    try{
      const raw=localStorage.getItem(STORAGE_KEY);
      if(raw==null)return null;
      try{return JSON.parse(raw)}catch{return raw}
    }catch{return null}
  }
  /** What to show at startup: ?theme= override, else the stored (or migrated) choice, else the OS preference. */
  function initial(prefersLight){
    let query=null;
    try{query=new URLSearchParams(location.search).get('theme')}catch{}
    return resolve(query)||resolve(readStored())||(prefersLight?DEFAULT_LIGHT:DEFAULT);
  }
  /** Applies and remembers a theme; unknown keys fall back to the default. Returns the key actually applied. */
  function apply(key){
    const k=resolve(key)||DEFAULT;
    const doc=typeof document!=='undefined'?document:null;
    const rootEl=doc&&doc.documentElement;
    if(rootEl){
      rootEl.dataset.theme=k;
      const meta=doc.querySelector&&doc.querySelector('meta[name="theme-color"]');
      if(meta)meta.setAttribute('content',byKey(k).bg);
    }
    try{localStorage.setItem(STORAGE_KEY,JSON.stringify(k))}catch{}
    return k;
  }

  const Theme={list:LIST,legacy:LEGACY,defaultKey:DEFAULT,resolve,initial,apply,get:byKey};

  if(typeof document!=='undefined'&&typeof window!=='undefined'){
    Theme.apply(Theme.initial(Boolean(window.matchMedia&&window.matchMedia('(prefers-color-scheme: light)').matches)));
  }
  return Theme;
});
