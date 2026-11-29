/* Minimal publish/subscribe bus (Observer pattern) so features can react to each other
 * without importing one another. Usage: Events.on('dialog:open',fn); Events.emit('dialog:open',dlg).
 * Late subscribers can ask for the most recent payload with Events.on(name,fn,{replay:true}). */
(function(global){
  'use strict';
  const listeners=new Map();
  const latest=new Map();

  const notify=(name,fn,payload)=>{
    try{fn(payload)}catch(err){console.error(`[Events] listener for "${name}" failed`,err)}
  };

  const Events={
    on(name,fn,{replay=false}={}){
      if(!listeners.has(name))listeners.set(name,new Set());
      listeners.get(name).add(fn);
      if(replay&&latest.has(name))notify(name,fn,latest.get(name));
      return()=>Events.off(name,fn);
    },
    off(name,fn){listeners.get(name)?.delete(fn)},
    emit(name,payload){
      latest.set(name,payload);
      for(const fn of [...(listeners.get(name)||[])])notify(name,fn,payload);
    }
  };

  global.Events=Events;
})(window);
