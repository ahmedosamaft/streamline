/* UI kit: small, dependency-free helpers shared by every screen (poster placeholders, bidi direction, badges, icons,
 * brand "streamlines", empty/skeleton states) plus the few DOM hooks that belong to no single screen.
 * Loaded from <head>; the builders are pure string functions, so the Node unit tests load this file too (UMD). */
(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory();
  else root.UI=factory();
})(typeof self!=='undefined'?self:this,function(){
  'use strict';

  const ESC={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
  const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>ESC[c]);

  /* ---------- text: deterministic hue, monogram, reading direction ---------- */
  const hash=s=>{let h=2166136261;for(const ch of String(s))h=Math.imul(h^ch.codePointAt(0),16777619);return h>>>0};
  /** Stable 0-359 hue for a title: the same item always gets the same placeholder colour. */
  const hue=name=>hash(String(name||'').trim().toLowerCase())%360;
  /** The same colour as one of 24 static CSS classes (hu0..hu23): no per-thumbnail custom property or inline style to resolve. */
  const hueClass=name=>'hu'+Math.floor(hue(name)/15);

  const RTL_CHAR=/[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
  /** 'rtl' when the first letter is Arabic/Hebrew (the Unicode "first strong" rule), else 'ltr'. */
  const dir=text=>{
    for(const ch of String(text||'')){
      if(/\p{L}/u.test(ch))return RTL_CHAR.test(ch)?'rtl':'ltr';
    }
    return 'ltr';
  };

  const STOP=new Set(['the','a','an','of','and','in','on','to','for','with']);
  const AR_ARTICLE=/^(?:\u0627\u0644|\u0671\u0644)[\u064B-\u065F\u0670]*(?=\S)/; // "ال" prefix (with its diacritics)
  const LEAD_SYMBOLS=/^[^\p{L}\p{N}]+/u;                      // flags, emoji, bullets and brackets before the first letter or digit
  const COUNTRY_TAG=/^[A-Z]{2,3}(?:\s*[|:]\s*|\s+[-–—]\s+)/;  // provider tags: "AR| ", "|AR| ", "UK: ", "US - " ("MBC-1" is a name, not a tag)
  const WORD_BREAK=/[\s\-–—|·:,،.()[\]{}_/\\"'“”]+/;
  /** One or two characters that stand for a title on a poster placeholder ("The Last Horizon" -> "LH", "ظل القمر" -> "ظق").
   *  Provider tags and symbols are not part of the name: "AR| قناة الجزيرة" -> "قج", "🇪🇬 Nile TV" -> "NT" (flags and emoji
   *  render as boxes on a TV, and a tag would give every channel of a country the same monogram). Only letters, digits and
   *  their marks are used, so a joined Arabic word is never cut apart. */
  const initials=name=>{
    let text=String(name||'');
    for(let i=0;i<3;i++){
      const next=text.replace(LEAD_SYMBOLS,'').replace(COUNTRY_TAG,'');
      if(next===text)break;
      text=next;
    }
    const words=text.split(WORD_BREAK)
      .map(w=>w.replace(/[^\p{L}\p{N}\p{M}]/gu,'').replace(AR_ARTICLE,'').replace(/^\p{M}+/u,''))
      .filter(w=>/[\p{L}\p{N}]/u.test(w));
    if(!words.length)return '?';
    const first=words[0];
    if(words.length===1||(/^[A-Z0-9]{2,4}$/.test(first)&&words.length<=3))return first.length<=4?first:Array.from(first)[0];
    const keep=words.filter(w=>!STOP.has(w.toLowerCase()));
    return (keep.length>=2?keep:words).slice(0,2).map(w=>Array.from(w)[0]||'').join('').toUpperCase()||'?';
  };

  /* ---------- badges ---------- */
  const DAY=86400;
  /** Quality / freshness flags for a catalog item. "NEW" needs the provider's `added` timestamp (seconds). */
  const flags=(it,now=Date.now())=>{
    const text=`${it&&it.name||''} ${it&&it.group||''}`;
    const added=Number(it&&it.added)||0;
    return{
      k4:/(^|[^a-z0-9])(?:4k|uhd|2160p?)(?![a-z0-9])/i.test(text),
      isNew:added>0&&now/1000-added<21*DAY&&now/1000-added>=-DAY
    };
  };
  /** Overlay chips for the bottom-left of a poster. */
  const badgesHtml=(it,now)=>{
    if(!it||it.kind==='live'||it.kind==='episode')return '';
    const f=flags(it,now);
    const out=[];
    if(f.isNew)out.push('<i class="bdg new">NEW</i>');
    if(f.k4)out.push('<i class="bdg k4">4K</i>');
    return out.length?`<span class="bdgs">${out.join('')}</span>`:'';
  };
  const ratingValue=r=>{const n=parseFloat(r);return n>0?n.toFixed(1):''};

  /* ---------- markup builders ---------- */
  const ico=(name,cls='')=>`<svg class="ic${cls?' '+cls:''}" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-${name}"/></svg>`;

  // The seven rounded bars of the brand mark (x = 132 for all): [y, width]
  const BARS=[[115,76],[157,148],[199,220],[241,262],[283,220],[325,148],[367,76]];
  /** The brand mark drawn as animated "streamlines" (loading and empty states). */
  const streams=(cls='')=>`<svg class="streams${cls?' '+cls:''}" viewBox="124 107 278 298" aria-hidden="true">${BARS.map(([y,w],i)=>`<rect x="132" y="${y}" width="${w}" height="30" rx="15" style="--i:${i}"/>`).join('')}</svg>`;

  /** Empty / error / first-run block. `.empty` stays on the root: the TV D-pad focuses its buttons. */
  const state=({icon='film',art='',title='',text='',actions=[],tone=''}={})=>
    `<div class="empty state${tone?' '+tone:''}"><div class="state-art">${art==='streams'?streams():ico(icon)}</div><h3 class="state-title">${esc(title)}</h3>${text?`<p class="state-text">${esc(text)}</p>`:''}${actions.length?`<div class="state-actions">${actions.join('')}</div>`:''}</div>`;

  /** One quiet line above search results ("Showing results for matrix"). The term can be Arabic inside an English sentence, so
   *  it is a bidi-isolated run (<bdi dir="auto">): it keeps its own reading direction and never reorders the words around it. */
  const hint=(lead,term)=>`<p class="hint" role="status">${ico('search')}<span>${esc(lead)} <bdi dir="auto">${esc(term)}</bdi></span></p>`;
  /** The typo-corrected search text the data layer attaches to a result array (`corrected`), as a hint, or nothing. */
  const correctedHint=matches=>{
    const term=matches&&matches.corrected;
    return term?hint('Showing results for',term):'';
  };

  /** A category / season chip. The name can be 300 characters long (it is clipped with an ellipsis, the full text stays in the
   *  tooltip) while the count always stays visible. <bdi> keeps an Arabic name and the digits next to it from reordering. */
  const chip=(attr,label,count,{on=false,zero=false}={})=>{
    const name=String(label==null?'':label);
    return `<button class="g${on?' on':''}${zero?' zero':''}" ${attr}${name.length>28?` title="${esc(name)}"`:''}><bdi class="gn" dir="auto">${esc(name)}</bdi><span>${count}</span></button>`;
  };

  /** Placeholder layout while a catalog loads. One shimmer sweeps the whole block (see .sk in app.css). */
  const skeleton=(kind='home',label='Loading…')=>{
    const card=wide=>`<i class="sk-card${wide?' wide':''}"></i>`;
    const row=(wide,n)=>`<div class="sk-row"><b class="sk-title"></b><div class="sk-strip">${Array.from({length:n},()=>card(wide)).join('')}</div></div>`;
    const head=`<div class="sk" role="status"><span class="sr">${esc(label)}</span>`;
    if(kind==='grid')return `${head}<b class="sk-title"></b><div class="sk-grid">${Array.from({length:14},()=>card(false)).join('')}</div></div>`;
    if(kind==='live')return `${head}${row(true,6)}${row(true,6)}</div>`;
    if(kind==='list')return `${head}${Array.from({length:7},()=>'<i class="sk-line"></i>').join('')}</div>`;
    return `${head}<div class="sk-hero"></div>${row(false,9)}${row(false,9)}</div>`;
  };

  /* ---------- DOM hooks ---------- */
  const FADE_BURST=8;
  function watchImages(doc){
    // A failed image falls back to the generated placeholder behind it. Image events do not bubble, so this listens in the
    // capture phase on the document, which also covers images inserted before the page has finished loading.
    const thumbImg=el=>el&&el.tagName==='IMG'&&el.parentElement&&el.parentElement.classList.contains('thumb');
    doc.addEventListener('error',e=>{
      const el=e.target;
      // the hero's poster has no placeholder behind it: without a picture the hero simply shows its gradient
      if(el&&el.tagName==='IMG'&&el.classList.contains('hero-poster')){el.remove();return}
      if(!thumbImg(el))return;
      const thumb=el.parentElement;
      // a card carries no monogram while its picture is expected to load (renderThumb, lazyIni): it is the initials of its title
      if(thumb.dataset&&thumb.dataset.ini===undefined){
        const card=thumb.closest&&thumb.closest('.ch'),title=card&&card.querySelector('b');
        thumb.dataset.ini=initials(title?title.textContent:'');
      }
      thumb.classList.add('nop');
      el.remove();
    },true);
    // Pictures are visible as soon as they load, so a phone or a TV never touches a loaded image (a class per image dirtied style
    // and paint once for each of them). Only a desktop with full effects fades the first few of a burst in (class .fi, all of them in
    // one animation frame): a whole page of posters arriving together would put hundreds of animations on the main thread.
    const fades=()=>{const b=doc.body;return Boolean(b)&&!b.classList.contains('mobile')&&!b.classList.contains('fx-lite')};
    let burstAt=-1e9,burstCount=0,queue=[],frame=0;
    const flush=()=>{frame=0;const batch=queue;queue=[];for(const img of batch)img.classList.add('fi')};
    doc.addEventListener('load',e=>{
      if(!thumbImg(e.target)||!fades())return;
      if(e.timeStamp-burstAt>300){burstAt=e.timeStamp;burstCount=0}
      if(++burstCount>FADE_BURST)return;
      queue.push(e.target);
      if(!frame)frame=(doc.defaultView||globalThis).requestAnimationFrame(flush);
    },true);
  }

  function wireSearchBox(doc){
    const q=doc.getElementById('q'),clear=doc.getElementById('qClear');
    if(!q||!clear)return;
    const sync=()=>{clear.hidden=!q.value};
    ['input','change','keyup','focus'].forEach(type=>q.addEventListener(type,sync));
    clear.addEventListener('click',()=>{
      q.value='';
      q.dispatchEvent(new Event('input',{bubbles:true}));
      sync();
      q.focus();
    });
    sync();
  }

  function wireEffectsSwitch(doc,win){
    const seg=doc.getElementById('fxSeg');
    const fx=win.Platform&&win.Platform.fx;
    if(!seg||!fx)return;
    const sync=()=>seg.querySelectorAll('[data-fx]').forEach(b=>{
      const on=b.dataset.fx===fx.mode;
      b.classList.toggle('on',on);
      b.setAttribute('aria-checked',String(on));
    });
    seg.addEventListener('click',e=>{
      const b=e.target.closest('[data-fx]');
      if(b){fx.set(b.dataset.fx);sync()}
    });
    if(win.Events)win.Events.on('fx:change',sync);
    sync();
  }

  const UI={esc,hash,hue,hueClass,dir,initials,flags,badgesHtml,ratingValue,ico,streams,state,hint,correctedHint,chip,skeleton,watchImages};

  if(typeof document!=='undefined'){
    watchImages(document);
    document.addEventListener('DOMContentLoaded',()=>{
      wireSearchBox(document);
      wireEffectsSwitch(document,window);
    });
  }
  return UI;
});
