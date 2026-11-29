/* Minimal publish/subscribe bus (Observer pattern) so features can react to each other
 * without importing one another. Usage: Events.on('dialog:open',fn); Events.emit('dialog:open',dlg). */
(function(global){
  'use strict';
  const listeners=new Map();

  const Events={
    on(name,fn){
      if(!listeners.has(name))listeners.set(name,new Set());
      listeners.get(name).add(fn);
      return()=>Events.off(name,fn);
    },
    off(name,fn){listeners.get(name)?.delete(fn)},
    emit(name,payload){
      for(const fn of [...(listeners.get(name)||[])]){
        try{fn(payload)}catch(err){console.error(`[Events] listener for "${name}" failed`,err)}
      }
    }
  };

  global.Events=Events;
})(window);
