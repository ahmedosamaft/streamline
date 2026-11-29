/* DialogManager (Facade + Strategy): the single place that opens/closes <dialog> elements.
 * Presentation is a strategy chosen per platform:
 *   - "modal": classic centered modal (desktop / TV)
 *   - "page" : full-screen page with an app bar and back button (mobile)
 * App-specific side effects (focus restore, back-history) are injected through hooks. */
(function(global){
  'use strict';

  const isOpen=d=>Boolean(d&&(d.open||d.hasAttribute('open')));

  // Dialogs that always stay small overlays, whatever the platform prefers.
  const ALWAYS_MODAL=new Set(['vkbdDlg','tvSelectDlg','tvExitDlg']);

  const presenters={
    modal:{
      show(d){try{typeof d.showModal==='function'?d.showModal():d.setAttribute('open','')}catch{d.setAttribute('open','')}},
      hide(d){try{typeof d.close==='function'?d.close():d.removeAttribute('open')}catch{d.removeAttribute('open')}}
    },
    page:{
      show(d){
        decoratePage(d);
        d.classList.add('page');
        presenters.modal.show(d);
      },
      hide(d){presenters.modal.hide(d)}
    }
  };

  function decoratePage(d){
    if(d.querySelector(':scope>.page-bar'))return;
    const title=(d.querySelector('h3')?.textContent||d.getAttribute('aria-label')||'').trim();
    const bar=document.createElement('div');
    bar.className='page-bar';
    bar.innerHTML='<button type="button" class="page-back" aria-label="Back"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></button><span class="page-title"></span>';
    bar.querySelector('.page-title').textContent=title;
    bar.querySelector('.page-back').addEventListener('click',()=>DialogManager.close(d));
    d.prepend(bar);
  }

  let hooks={};
  let order=[];
  const returnFocus=[];

  const DialogManager={
    /** @param {{order?:string[], beforeOpen?:Function, afterOpen?:Function, afterClose?:Function, restoreFocus?:Function}} h */
    configure(h){hooks=h;order=h.order||order},
    isOpen,
    /** Highest-priority open dialog (priority = position in `order`). */
    active(){
      for(const id of order){
        const d=document.getElementById(id);
        if(isOpen(d))return d;
      }
      return null;
    },
    presenterFor(d){
      const wanted=ALWAYS_MODAL.has(d.id)?'modal':Platform.profile.dialogPresentation;
      return presenters[wanted]||presenters.modal;
    },
    open(d,focusTarget=null){
      if(!d)return;
      if(!isOpen(d)){
        hooks.beforeOpen?.(d,returnFocus);
        DialogManager.presenterFor(d).show(d);
        Events.emit('dialog:open',d);
      }
      hooks.afterOpen?.(d,focusTarget);
    },
    close(d){
      if(!d||!isOpen(d))return;
      DialogManager.presenterFor(d).hide(d);
      Events.emit('dialog:close',d);
      hooks.afterClose?.(d,returnFocus);
    }
  };

  global.DialogManager=DialogManager;
})(window);
