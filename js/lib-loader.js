/* LibraryLoader: loads the playback libraries (hls.js, mpegts.js; ~630 KB together) the first time an engine needs
 * them instead of at page load, so a weak TV paints the UI before it has parsed a single byte of them.
 *  - Locations come from <script id="playback-libs" type="application/json"> in index.html. The LG/Android staging
 *    step rewrites those paths to vendor/…; the LAN server answers /vendor/… too.
 *  - One in-flight promise per library. A failure is not remembered, so the next play retries (e.g. back online).
 *  - load() never rejects: it resolves the library, or null, and the caller skips that engine.
 * UMD: also loaded by Node unit tests with a fake document. */
(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory;
  else root.LibraryLoader=factory(root,root.document);
}(typeof self!=='undefined'?self:this,function create(win,doc,options){
  'use strict';
  const timeoutMs=(options&&options.timeoutMs)||20000;
  const LIBS={
    hls:{global:'Hls',ready:lib=>typeof lib?.isSupported==='function'},
    mpegts:{global:'mpegts',ready:lib=>typeof lib?.isSupported==='function'}
  };
  const pending=new Map();
  let paths=null;

  function readPaths(){
    if(paths)return paths;
    paths={};
    try{
      const raw=doc?.getElementById?.('playback-libs')?.textContent;
      if(raw)Object.assign(paths,JSON.parse(raw));
    }catch{}
    return paths;
  }
  const current=name=>{
    const lib=win[LIBS[name].global];
    return LIBS[name].ready(lib)?lib:null;
  };

  function inject(name,url){
    return new Promise(resolve=>{
      const script=doc.createElement('script');
      let timer=0,settled=false;
      const finish=ok=>{
        if(settled)return;
        settled=true;
        clearTimeout(timer);
        script.onload=script.onerror=null;
        if(!ok)script.remove?.();
        resolve(ok?current(name):null);
      };
      script.async=true;
      script.onload=()=>finish(Boolean(current(name)));
      script.onerror=()=>finish(false);
      timer=setTimeout(()=>finish(false),timeoutMs);
      script.src=url;
      (doc.head||doc.documentElement).appendChild(script);
    });
  }

  const loader={
    /** Overrides library locations (tests, or a host page that serves them elsewhere). */
    configure(next){paths=Object.assign({},readPaths(),next)},
    /** The library when it is already available, else null. */
    get(name){return LIBS[name]?current(name):null},
    status(name){return current(name)?'ready':(pending.has(name)?'loading':'idle')},
    /** @returns {Promise<object|null>} the library (Hls, mpegts), or null when it cannot be used on this device. */
    load(name){
      if(!LIBS[name])return Promise.resolve(null);
      const ready=current(name);
      if(ready)return Promise.resolve(ready);
      if(pending.has(name))return pending.get(name);
      const url=readPaths()[name];
      if(!url)return Promise.resolve(null);
      const job=inject(name,url).then(lib=>{pending.delete(name);return lib});
      pending.set(name,job);
      return job;
    }
  };
  return loader;
}));
