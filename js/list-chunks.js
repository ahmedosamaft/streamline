/* ListChunks: progressive list painting. A long list is written as its first entries (one parse, one style pass, one layout) and the
 * rest follows in short chunks while the page is idle, so a list of hundreds of cards no longer costs one task of hundreds of
 * milliseconds on a TV. The next write of the list cancels what is left. UMD: also loaded by the Node unit tests. */
(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory();
  else root.ListChunks=factory();
})(typeof self!=='undefined'?self:this,function(){
  'use strict';

  const browserIdle={
    request:cb=>typeof requestIdleCallback==='function'?requestIdleCallback(cb,{timeout:250}):setTimeout(cb,16),
    cancel:h=>typeof cancelIdleCallback==='function'?cancelIdleCallback(h):clearTimeout(h)
  };
  const clock=()=>typeof performance!=='undefined'?performance.now():Date.now();

  /**
   * One tail at a time (a list has one end). Options:
   *   budgetMs  work per chunk, measured with a forced layout so it is the real cost (default 8)
   *   chunk     first guess of parts per chunk (default 24); it adapts to budgetMs between minChunk and maxChunk (default 6..96)
   *   idle      { request(cb) -> handle, cancel(handle) }  (default requestIdleCallback with a 250 ms timeout)
   *   now       () -> ms      measure  (host) => void  (default reads host.offsetHeight)
   */
  function create(options){
    const o=options||{};
    const now=o.now||clock;
    const idle=o.idle||browserIdle;
    const budget=o.budgetMs>0?o.budgetMs:8;
    const minChunk=Math.max(1,o.minChunk||6),maxChunk=Math.max(minChunk,o.maxChunk||96);
    const measure=o.measure||(host=>{void host.offsetHeight});
    let size=Math.min(maxChunk,Math.max(minChunk,o.chunk||24));
    let host=null,parts=[],last=null,from=0,next=0,token=0,handle=null,onDone=null;

    const unschedule=()=>{if(handle!==null){idle.cancel(handle);handle=null}};
    function settle(){unschedule();const done=onDone;onDone=null;if(done)done()}

    /** Writes the next n parts (at least one) at once; returns how many went in. */
    function flush(n){
      if(!host||next>=parts.length)return 0;
      if(host.isConnected===false){cancel();return 0} // its list was replaced: nothing is waiting for these
      const end=Math.min(parts.length,next+(n===Infinity?parts.length:Math.max(1,Math.floor(n)||1)));
      const t0=now();
      host.insertAdjacentHTML('beforeend',end-next===1?parts[next]:parts.slice(next,end).join(''));
      const count=end-next;
      next=end;
      measure(host);
      const ms=Math.max(0.2,now()-t0);
      size=Math.round(Math.min(maxChunk,Math.max(minChunk,Math.min(size*2,Math.max(size/2,count*budget/ms)))));
      if(next>=parts.length)settle();
      return count;
    }
    function pump(tok){
      handle=null;
      if(tok!==token)return;
      flush(size);
      if(tok===token&&host&&next<parts.length)handle=idle.request(()=>pump(tok));
    }
    /** Stops writing and forgets the parts (the list is being replaced by something else). */
    function cancel(){unschedule();token++;host=null;parts=[];last=null;from=0;next=0;onDone=null}

    return{
      /**
       * Appends `list` (HTML strings) to `el` in chunks from now on, replacing any earlier tail. `opts.last[i]` is the highest card
       * index that part i holds (non-decreasing) and `opts.from` the index of the first card of the tail: together they let through()
       * stop at the part it needs. `opts.done` runs once the last part is in.
       */
      start(el,list,opts){
        cancel();
        const p=opts||{};
        host=el;parts=list;last=p.last||null;from=p.from||0;next=0;onDone=p.done||null;
        if(!parts.length){settle();return}
        const tok=token;
        handle=idle.request(()=>pump(tok));
      },
      flush,
      /** Writes whatever is needed for card `idx` to be in the list (all that is left when it is beyond the parts); returns the parts written. */
      through(idx){
        if(!host||next>=parts.length)return 0;
        let end=parts.length;
        if(last){
          if(idx<=(next>0?last[next-1]:from-1))return 0; // already in
          end=next;
          while(end<parts.length&&(last[end]===undefined||last[end]<idx))end++;
          end=Math.min(parts.length,end+1);
        }
        return flush(end-next);
      },
      cancel,
      /** True when `list` equals the parts of the last start(), whatever has been written of them so far. */
      same(list){
        if(!host||!list||list.length!==parts.length)return false;
        if(list===parts)return true;
        for(let i=0;i<list.length;i++)if(list[i]!==parts[i])return false;
        return true;
      },
      get active(){return host!==null},
      get pending(){return host?parts.length-next:0},
      get written(){return next},
      get size(){return size}
    };
  }

  return{create};
});
