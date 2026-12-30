/* ListChunks: progressive list painting. A long list is written as its first entries (one parse, one style pass, one layout) and the
 * rest follows in short chunks while the page is idle, so a list of hundreds of cards no longer costs one task of hundreds of
 * milliseconds on a TV. The next write of the list cancels what is left. UMD: also loaded by the Node unit tests. */
(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory();
  else root.ListChunks=factory();
})(typeof self!=='undefined'?self:this,function(){
  'use strict';

  const browserIdle={
    request:(cb,timeout=250)=>typeof requestIdleCallback==='function'?requestIdleCallback(cb,{timeout}):setTimeout(cb,16),
    cancel:h=>typeof cancelIdleCallback==='function'?cancelIdleCallback(h):clearTimeout(h)
  };
  const clock=()=>typeof performance!=='undefined'?performance.now():Date.now();

  /**
   * One tail at a time (a list has one end). Options:
   *   budgetMs  work per chunk, measured with a forced layout so it is the real cost (default 8)
   *   chunk     first guess of parts per chunk (default 24); it adapts to budgetMs between minChunk and maxChunk (default 6..96)
   *   idle      { request(cb) -> handle, cancel(handle) }  (default requestIdleCallback with a 250 ms timeout)
   *   timer     { set(cb, ms) -> handle, clear(handle) }   (default setTimeout: the quiet time of start({ after }))
   *   now       () -> ms      measure  (host) => void  (default reads host.offsetHeight)
   * start() can override `chunk` and `minChunk` for a list whose parts are much bigger or smaller than the last one's (a whole row of cards).
   */
  function create(options){
    const o=options||{};
    const now=o.now||clock;
    const idle=o.idle||browserIdle;
    const timer=o.timer||{set:(cb,ms)=>setTimeout(cb,ms),clear:h=>clearTimeout(h)};
    let budget=o.budgetMs>0?o.budgetMs:8;
    const defaultMin=Math.max(1,o.minChunk||6),maxChunk=Math.max(defaultMin,o.maxChunk||96);
    let minChunk=defaultMin;
    const clampSize=n=>Math.min(maxChunk,Math.max(minChunk,n));
    const measure=o.measure||(h=>{void h.offsetHeight});
    let size=clampSize(o.chunk||24);
    let host=null,parts=[],last=null,from=0,next=0,until=null,token=0,handle=null,waiting=null,onDone=null;

    const unschedule=()=>{
      if(handle!==null){idle.cancel(handle);handle=null}
      if(waiting!==null){timer.clear(waiting);waiting=null}
    };
    function settle(){unschedule();const done=onDone;onDone=null;if(done)done()}
    /** Whether the idle slots may write part i on their own: it starts inside the range start() allowed (all parts without one). */
    const eligible=i=>until===null||(last?(i>0?last[i-1]+1:from):i)<=until;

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
      size=Math.round(clampSize(Math.min(size*2,Math.max(size/2,count*budget/ms))));
      if(next>=parts.length)settle();
      return count;
    }
    function schedule(tok,after){
      if(tok!==token||!host||next>=parts.length||!eligible(next))return;
      if(after>0)waiting=timer.set(()=>{waiting=null;schedule(tok,0)},after);
      else handle=idle.request(()=>pump(tok));
    }
    function pump(tok){
      handle=null;
      if(tok!==token)return;
      let n=0;
      while(next+n<parts.length&&n<size&&eligible(next+n))n++;
      if(n>0)flush(n);
      schedule(tok);
    }
    /** Stops writing and forgets the parts (the list is being replaced by something else). */
    function cancel(){unschedule();token++;host=null;parts=[];last=null;from=0;next=0;until=null;onDone=null}

    return{
      /**
       * Appends `list` (HTML strings) to `el` in chunks from now on, replacing any earlier tail. `opts.last[i]` is the highest card
       * index that part i holds (non-decreasing) and `opts.from` the index of the first card of the tail: together they let through()
       * stop at the part it needs. `opts.done` runs once the last part is in; `opts.chunk` / `opts.minChunk` size this list's chunks;
       * `opts.until` is the highest card index the idle slots write on their own (without it: all of them): the rest waits for
       * flush(), through() or a newer list, so a list nobody scrolls costs no more than the screens in front of it; `opts.after` is a
       * quiet time in ms before the first idle slot is asked for (a list that is replaced sooner, like search results while somebody types,
       * never costs its tail).
       */
      start(el,list,opts){
        cancel();
        const p=opts||{};
        host=el;parts=list;last=p.last||null;from=p.from||0;next=0;onDone=p.done||null;
        until=p.until==null?null:p.until;
        minChunk=Math.min(maxChunk,Math.max(1,p.minChunk||defaultMin));
        size=clampSize(p.chunk>0?p.chunk:size);
        if(!parts.length){settle();return}
        schedule(token,p.after);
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
      get size(){return size},
      /** Work per chunk in ms (read and write: the app tunes it, and tests and measurements can change it). */
      get budgetMs(){return budget},
      set budgetMs(ms){if(ms>0)budget=ms}
    };
  }

  /**
   * Idle slots that are not asked for until open() (or `maxWaitMs` after creation, whichever comes first): while the first screen is still
   * being completed, work that nobody waits for (the tail of a list, an index, a decoration) keeps out of the way, because an idle slot that
   * falls between two answers of the provider delays the next answer by the length of its task. request(cb, timeout) and cancel(handle) have
   * the shape create() wants as `idle`; a handle can be cancelled before and after the gate opens.
   *   idle   { request(cb, timeout) -> handle, cancel(handle) }  (default requestIdleCallback)
   *   timer  { set(cb, ms) -> handle, clear(handle) }            (default setTimeout)
   */
  function gate(options){
    const o=options||{};
    const idle=o.idle||browserIdle;
    const timer=o.timer||{set:(cb,ms)=>setTimeout(cb,ms),clear:h=>clearTimeout(h)};
    const waiting=[];
    let opened=false,failsafe=null;
    function open(){
      if(opened)return;
      opened=true;
      if(failsafe!==null){timer.clear(failsafe);failsafe=null}
      for(const start of waiting.splice(0))start();
    }
    if(o.maxWaitMs>0)failsafe=timer.set(open,o.maxWaitMs);
    return{
      open,
      get opened(){return opened},
      request(cb,timeout){
        if(opened)return idle.request(cb,timeout);
        const job={inner:null,cancelled:false};
        waiting.push(()=>{if(!job.cancelled)job.inner=idle.request(cb,timeout)});
        return job;
      },
      cancel(handle){
        if(handle&&typeof handle==='object'){handle.cancelled=true;if(handle.inner!==null)idle.cancel(handle.inner)}
        else idle.cancel(handle);
      }
    };
  }

  return{create,gate};
});
