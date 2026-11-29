/* BackNavigator (Chain of Responsibility): every layer of the UI that can be "backed out of"
 * (keyboard, dialogs, fullscreen, series view, player...) registers a handler. Handlers are asked in
 * priority order and the first one that can handle the event consumes it. Adding a new layer means
 * registering one more handler; nothing else changes. */
(function(global){
  'use strict';
  const handlers=[];

  const BackNavigator={
    /** @param {{id:string, priority:number, canHandle:()=>boolean, handle:()=>void}} h  lower priority runs first */
    register(h){
      handlers.push(h);
      handlers.sort((a,b)=>a.priority-b.priority);
      return()=>{const i=handlers.indexOf(h);if(i>=0)handlers.splice(i,1)};
    },
    /** @returns {boolean} true when a layer consumed the back action */
    dispatch(){
      for(const h of handlers){
        if(h.canHandle()){h.handle();return true}
      }
      return false;
    }
  };

  global.BackNavigator=BackNavigator;
})(window);
