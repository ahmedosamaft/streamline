/* Mobile-only behaviour (YouTube-style shell). Loads on every platform but does nothing unless
 * Platform.profile is "mobile", so the desktop and TV builds are unaffected. */
(function(){
  'use strict';
  if(!Platform.isMobile)return;

  // Top-bar profile/settings button reuses the existing Settings flow.
  document.getElementById('mSettingsBtn')?.addEventListener('click',()=>document.getElementById('settingsBtn')?.click());

  // YouTube-style top bar: hide on scroll down, show on scroll up (only the feed list scrolls).
  const list=document.getElementById('list');
  let lastY=0;
  list?.addEventListener('scroll',()=>{
    const y=list.scrollTop;
    document.body.classList.toggle('m-bar-hidden',y>lastY+6&&y>80);
    if(y<lastY-6||y<=80)document.body.classList.remove('m-bar-hidden');
    lastY=y;
  },{passive:true});
})();
