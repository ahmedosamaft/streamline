/* Glass: the second app style, next to the classic one (phones and desktop windows; never on a TV or in TV mode).
 * While it is on, <html> carries data-glass="light|dark" and data-glass-app="mobile|desktop"; every rule of styles/glass*.css hangs off
 * those attributes, so the classic style cannot be touched by it. This file decides when it is on, paints the page light once into a small
 * bitmap, builds the lens of each floating surface, and falls back to "simple glass" (body.glass-simple: no blur, no lens) where the full
 * one would not be smooth. Loaded right after platform.js, before the first layout. UMD: the pure part is also loaded by the Node tests. */
(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory(null);
  else root.Glass=factory(root);
})(typeof self!=='undefined'?self:this,function(win){
  'use strict';

  const STYLES=['classic','glass'];
  const STYLE_KEY='style',SLOW_KEY='glassSlow';

  /* ---------- page light ---------- */
  // Centres are fractions of the page, the radius a fraction of its longer side. The first light leans towards the theme's brand colour.
  const PAGE={
    scale:6,veil:{light:.72,dark:.78,simple:.93},radius:.42,mid:.45,midAlpha:.55,brandPull:.7,
    centers:[[.95,.04],[-.05,.36],[1.05,.68],[.08,1]],
    light:{top:'#F6F3FA',bottom:'#EAF1FB',lights:['#FFB79B','#C6B7FF','#9BD9F6','#FFB6CF']},
    dark:{top:'#0C1122',bottom:'#090D19',lights:['#42190F','#281C52','#0A303C','#371431']}
  };
  const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
  const rgbOf=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
  const mix=(a,b,t)=>a.map((v,i)=>v+(b[i]-v)*t);
  const toHsl=([r,g,b])=>{
    r/=255;g/=255;b/=255;
    const hi=Math.max(r,g,b),lo=Math.min(r,g,b),d=hi-lo,l=(hi+lo)/2;
    if(!d)return[0,0,l];
    const h=hi===r?(g-b)/d+(g<b?6:0):(hi===g?(b-r)/d+2:(r-g)/d+4);
    return[h/6,d/(1-Math.abs(2*l-1)),l];
  };
  const fromHsl=([h,s,l])=>{
    const a=s*Math.min(l,1-l);
    return[0,8,4].map(n=>{const k=(n+h*12)%12;return 255*(l-a*Math.max(-1,Math.min(k-3,9-k,1)))});
  };
  const luma=([r,g,b])=>.2126*(r/255)**2.2+.7152*(g/255)**2.2+.0722*(b/255)**2.2;
  /** A light with its own saturation, pulled towards the hue of the brand colour. It never gets brighter than it was in the dark: a green or
   *  a blue is much brighter than a red of the same lightness, and the text on top was chosen for the red. */
  const towardsBrand=(light,brand)=>{
    const [,s,l]=toHsl(light);
    const c=mix(light,fromHsl([toHsl(brand)[0],s,l]),PAGE.brandPull);
    const k=l<.5?Math.min(1,(luma(light)/luma(c))**(1/2.2)):1;
    return c.map(v=>v*k);
  };
  const lightsOf=(scheme,brand)=>PAGE[scheme].lights.map((hex,i)=>i||!brand?rgbOf(hex):towardsBrand(rgbOf(hex),brand));
  const falloff=d=>d>=1?0:(d<PAGE.mid?1+(PAGE.midAlpha-1)*d/PAGE.mid:PAGE.midAlpha*(1-(d-PAGE.mid)/(1-PAGE.mid)));
  /** The page colour at a fraction of the page, the way paintPage() draws it (the contrast tests walk the whole page with this). */
  function pageColorAt(fx,fy,{scheme='light',brand=null,width=412,height=915}={}){
    const radius=PAGE.radius*Math.max(width,height);
    let c=mix(rgbOf(PAGE[scheme].top),rgbOf(PAGE[scheme].bottom),fy);
    lightsOf(scheme,brand).forEach((light,i)=>{
      const [cx,cy]=PAGE.centers[i];
      c=mix(c,light,falloff(Math.hypot((fx-cx)*width,(fy-cy)*height)/radius));
    });
    return c;
  }
  /** `alpha` below 1 gives the veil: the same picture, see-through, for the bands behind the header and the tab bar (so they have no edge). */
  function paintPage(canvas,{scheme,brand,width,height,alpha=1}){
    const w=canvas.width=Math.max(1,Math.round(width/PAGE.scale)),h=canvas.height=Math.max(1,Math.round(height/PAGE.scale));
    const ctx=canvas.getContext('2d');
    const base=ctx.createLinearGradient(0,0,0,h);
    base.addColorStop(0,PAGE[scheme].top);
    base.addColorStop(1,PAGE[scheme].bottom);
    ctx.fillStyle=base;
    ctx.fillRect(0,0,w,h);
    lightsOf(scheme,brand).forEach((light,i)=>{
      const [cx,cy]=PAGE.centers[i],rgb=light.map(Math.round).join(',');
      const g=ctx.createRadialGradient(cx*w,cy*h,0,cx*w,cy*h,PAGE.radius*Math.max(w,h));
      g.addColorStop(0,`rgba(${rgb},1)`);
      g.addColorStop(PAGE.mid,`rgba(${rgb},${PAGE.midAlpha})`);
      g.addColorStop(1,`rgba(${rgb},0)`);
      ctx.fillStyle=g;
      ctx.fillRect(0,0,w,h);
    });
    if(alpha<1){
      ctx.globalCompositeOperation='destination-in';
      ctx.fillStyle=`rgba(0,0,0,${alpha})`;
      ctx.fillRect(0,0,w,h);
    }
    return canvas;
  }

  /* ---------- lens ---------- */
  const LENS={bend:14,bezel:22,split:[.86,1,1.14]};
  /** Where a lens of w x h with corner radius r takes the colour of point (x,y) from, as an offset in px: always towards the inside,
   *  growing with the square of the closeness to the edge (a rounded-rectangle distance field). */
  function lensShift(x,y,w,h,r){
    const px=x-w/2,py=y-h/2,sx=px<0?-1:1,sy=py<0?-1:1;
    const qx=Math.abs(px)-w/2+r,qy=Math.abs(py)-h/2+r;
    const out=Math.hypot(Math.max(qx,0),Math.max(qy,0));
    const dist=out+Math.min(Math.max(qx,qy),0)-r;
    const near=clamp(1+dist/Math.min(LENS.bezel,w/2,h/2),0,1);
    const pull=-LENS.bend*near*near;
    if(!pull)return[0,0];
    if(qx>0&&qy>0&&out)return[pull*sx*qx/out,pull*sy*qy/out];
    return qx>qy?[pull*sx,0]:[0,pull*sy];
  }
  /** The offsets as a picture for feDisplacementMap: red = x, green = y, mid grey = no offset. */
  function lensMap(canvas,w,h,r){
    canvas.width=w;canvas.height=h;
    const ctx=canvas.getContext('2d'),img=ctx.createImageData(w,h),px=img.data;
    for(let y=0,i=0;y<h;y++)for(let x=0;x<w;x++,i+=4){
      const [dx,dy]=lensShift(x+.5,y+.5,w,h,r);
      px[i]=Math.round(127.5+127.5*dx/LENS.bend);
      px[i+1]=Math.round(127.5+127.5*dy/LENS.bend);
      px[i+2]=128;px[i+3]=255;
    }
    ctx.putImageData(img,0,0);
    return canvas.toDataURL();
  }
  const CHANNEL=['1 0 0 0 0 0 0 0 0 0 0 0 0 0 0','0 0 0 0 0 0 1 0 0 0 0 0 0 0 0','0 0 0 0 0 0 0 0 0 0 0 0 1 0 0'];
  /** One displaced copy per colour channel (red bends a little less, blue a little more), added back together. */
  const lensFilter=(id,w,h,map)=>`<filter id="${id}" x="0" y="0" width="${w}" height="${h}" filterUnits="userSpaceOnUse" primitiveUnits="userSpaceOnUse" color-interpolation-filters="sRGB">`
    +`<feImage href="${map}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="m"/>`
    +LENS.split.map((k,i)=>`<feDisplacementMap in="SourceGraphic" in2="m" scale="${(2*LENS.bend*k).toFixed(2)}" xChannelSelector="R" yChannelSelector="G"/><feColorMatrix values="${CHANNEL[i]} 0 0 0 1 0" result="c${i}"/>`).join('')
    +'<feBlend in="c0" in2="c1" mode="screen" result="rg"/><feBlend in="rg" in2="c2" mode="screen"/></filter>';

  /** The mask of the blurred band behind the header or the tab bar: solid, fading out over `fade` px at one end, and thinner under every
   *  floating surface: that one shows the page itself, softened just enough not to turn grey over a dark poster. */
  function edgeMask(w,h,fade,holes,atTop){
    const stop=clamp(fade/Math.max(1,h),0,1);
    const shape=([x,y,hw,hh,r])=>`<rect x="${x}" y="${y}" width="${hw}" height="${hh}" rx="${r}"/>`;
    const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><linearGradient id="f" x1="0" x2="0" y1="${atTop?1:0}" y2="${atTop?0:1}"><stop stop-color="#fff" stop-opacity="0"/><stop offset="${stop.toFixed(3)}" stop-color="#fff"/></linearGradient>`
      +`<mask id="k"><rect width="100%" height="100%" fill="#fff"/><g fill="${atTop?'#aaa':'#777'}">${holes.map(shape).join('')}</g></mask></defs><rect width="100%" height="100%" fill="url(#f)" mask="url(#k)"/></svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  }

  /* ---------- full or simple ---------- */
  const NEEDS={memoryGb:6,cores:6};
  /** Why glass has to be the simple one, or '' for the full one. Battery saver, a missing lens and high contrast are not up to the viewer;
   *  after that the viewer's choice ("Visual effects": Full or Lite) wins over what the device looks like. */
  function simpleReason({powerSave=false,supported=true,highContrast=false,query='',mode='auto',lowRam=false,memoryGb=0,cores=0,slow=false}={}){
    if(powerSave)return 'battery saver is on';
    if(!supported)return 'this device cannot draw the lens';
    if(highContrast)return 'high contrast is on';
    if(query==='1')return 'chosen in the address';
    if(query==='0')return '';
    if(mode==='lite')return 'visual effects are set to Lite';
    if(mode==='full')return '';
    if(lowRam||(memoryGb>0&&memoryGb<NEEDS.memoryGb)||(cores>0&&cores<NEEDS.cores))return 'lighter on this device';
    if(slow)return 'full glass was not smooth here';
    return '';
  }

  const WATCH={stretch:60,share:.4,slowMs:24,strikes:3};
  /** Counts slow frames in stretches of 60. push(delta) returns true once, when 40 % of the frames of three stretches in a row took more than
   *  24 ms and at least twice the time the display gives a frame. The display's own pace is the quickest frame seen, 60 Hz at the least. */
  function createFrameWatch(){
    let frames=0,slow=0,strikes=0,deadline=1000/60;
    return{
      push(ms){
        if(!(ms>0)||ms>1000)return false; // a hidden page or a pause, not a slow frame
        if(ms>=4&&ms<deadline)deadline=ms;
        frames++;
        if(ms>WATCH.slowMs&&ms>=deadline*1.95)slow++;
        if(frames<WATCH.stretch)return false;
        strikes=slow>=WATCH.stretch*WATCH.share?strikes+1:0;
        frames=0;slow=0;
        if(strikes<WATCH.strikes)return false;
        strikes=0;
        return true;
      },
      reset(){frames=0;slow=0;strikes=0}
    };
  }

  const Glass={STYLES,PAGE,LENS,NEEDS,WATCH,pageColorAt,towardsBrand,lensShift,edgeMask,simpleReason,createFrameWatch,available:false,active:false,simple:false,style:'classic'};
  if(!win||!win.document||!win.Platform||!win.Theme||!win.Platform.profile.glass)return Glass;

  /* ---------- the page ---------- */
  const doc=win.document,html=doc.documentElement,{Platform,Theme}=win;
  const params=new URLSearchParams(win.location.search);
  const media=q=>win.matchMedia?win.matchMedia(q):{matches:false};
  const contrast=media('(prefers-contrast: more)');
  const app=Platform.isMobile?'mobile':'desktop';
  // The surfaces that hover over scrolling content; everything else on a page is a slab.
  const FLOATS=app==='mobile'?['.search','.m-icon-btn','#rail']:['.search'];
  const FADE={top:20,bottom:72};
  const device={powerSave:false,lowRam:false,memoryGb:Number(win.navigator.deviceMemory)||0,cores:Number(win.navigator.hardwareConcurrency)||0};
  const supported=Boolean(win.CSS&&win.CSS.supports&&win.CSS.supports('backdrop-filter','url(#a) blur(1px)'));
  const $=sel=>doc.querySelector(sel);

  const storedStyle=()=>{try{const v=JSON.parse(localStorage.getItem(STYLE_KEY));return STYLES.includes(v)?v:'classic'}catch{return 'classic'}};
  const storedSlow=()=>{try{return localStorage.getItem(SLOW_KEY)==='true'}catch{return false}};
  const saveSlow=on=>{try{on?localStorage.setItem(SLOW_KEY,'true'):localStorage.removeItem(SLOW_KEY)}catch{}};
  let slow=storedSlow();

  const theme=()=>Theme.get(html.dataset.theme)||Theme.get(Theme.defaultKey);
  const schemeOf=t=>t.light?'light':'dark';
  const brandOf=()=>{
    const v=(win.getComputedStyle(html).getPropertyValue('--acc-rgb').match(/\d+/g)||[]).map(Number);
    return v.length===3?v:null;
  };

  let painted='';
  function paint(){
    const scheme=schemeOf(theme()),brand=brandOf(),width=win.innerWidth,height=win.innerHeight;
    const key=[scheme,brand,width,height,Glass.simple].join();
    if(key===painted||!width||!height)return;
    painted=key;
    const image=alpha=>`url(${paintPage(doc.createElement('canvas'),{scheme,brand,width,height,alpha}).toDataURL()})`;
    try{
      html.style.setProperty('--page-light',image(1));
      html.style.setProperty('--page-veil',image(Glass.simple?PAGE.veil.simple:PAGE.veil[scheme]));
    }catch{html.style.removeProperty('--page-light');html.style.removeProperty('--page-veil')} // no canvas: the plain colours of glass.css stay
  }

  let defs=null;
  const lenses=new Map(); // size -> filter id
  function lensFor(w,h,r){
    const key=`${w}x${h}x${r}`;
    if(!lenses.has(key)){
      if(!defs){
        doc.body.insertAdjacentHTML('beforeend','<svg class="sprite" width="0" height="0" aria-hidden="true" focusable="false"><defs></defs></svg>');
        defs=doc.body.lastElementChild.firstElementChild;
      }
      if(lenses.size>=12){lenses.clear();defs.innerHTML=''} // a window being resized: only the sizes on screen are worth keeping
      const id=`lens-${key}`;
      defs.insertAdjacentHTML('beforeend',lensFilter(id,w,h,lensMap(doc.createElement('canvas'),w,h,r)));
      lenses.set(key,id);
    }
    return lenses.get(key);
  }

  const setVar=(name,value)=>{if(html.style.getPropertyValue(name)!==value)html.style.setProperty(name,value)};
  /** Everything that depends on where things are: how far the list reaches under the header and the chips, the lens of each floating surface
   *  and the holes of the blurred bands. Runs when one of those boxes changes size, never per frame. */
  function layout(){
    if(!Glass.active)return;
    const header=$('body>header'),aside=$('aside'),list=$('#list');
    if(!header||!aside||!list)return;
    const box=el=>el.getBoundingClientRect(),shown=el=>Boolean(el&&el.offsetWidth&&el.offsetHeight);
    const css=el=>win.getComputedStyle(el),top=box(header).top,num=parseFloat;
    const above=[$('#groups'),$('#seriesNav')].find(shown);
    const under=shown(header)?(above?box(above).bottom+(num(css(above).marginBottom)||0)+(num(css(aside).rowGap)||0):box(aside).top+(num(css(aside).paddingTop)||0))-top:0;
    setVar('--under',`${Math.max(0,Math.round(under))}px`);
    if(Glass.simple)return;
    const holes={top:[],bottom:[]};
    for(const sel of FLOATS){
      const el=$(sel);
      if(!shown(el))continue;
      const w=el.offsetWidth,h=el.offsetHeight,r=Math.round(Math.min(num(css(el).borderTopLeftRadius)||0,w/2,h/2)),b=box(el);
      el.style.setProperty('--lens',`url(#${lensFor(w,h,r)})`);
      if(sel==='#rail')holes.bottom.push([b.left,FADE.bottom,w,h,r]);
      else holes.top.push([b.left-railWidth(),b.top-top,w,h,r]);
    }
    const width=win.innerWidth-railWidth();
    setVar('--edge-top',edgeMask(width,Math.round(under)+FADE.top,FADE.top,holes.top,true));
    const rail=$('#rail');
    if(app==='mobile'&&shown(rail))setVar('--edge-bottom',edgeMask(width,Math.round(win.innerHeight-box(rail).top)+FADE.bottom,FADE.bottom,holes.bottom,false));
  }
  const railWidth=()=>app==='mobile'?0:($('#rail')?.offsetWidth||0);

  let queued=0;
  const relayout=()=>{if(!queued)queued=win.requestAnimationFrame(()=>{queued=0;layout()})};
  const boxes=win.ResizeObserver?new win.ResizeObserver(relayout):null;
  let watched=false;
  function observe(on){
    if(!boxes||on===watched)return;
    watched=on;
    if(!on)return boxes.disconnect();
    [...FLOATS,'body>header','#groups','#seriesNav'].forEach(sel=>{const el=$(sel);if(el)boxes.observe(el)});
  }

  /** Applies the current choice: attributes on <html>, the simple class on <body>, the page light, the lenses. */
  function sync(){
    const on=Glass.style==='glass'&&!(doc.body&&doc.body.classList.contains('tv-mode'));
    const reason=on?simpleReason({...device,supported,highContrast:contrast.matches,query:params.get('lite')||'',mode:Platform.fx.mode,slow}):'';
    Glass.active=on;
    Glass.simple=Boolean(reason);
    Glass.reason=reason;
    if(on){html.dataset.glass=schemeOf(theme());html.dataset.glassApp=app;paint()}
    else{
      delete html.dataset.glass;
      delete html.dataset.glassApp;
      ['--page-light','--page-veil','--under','--edge-top','--edge-bottom'].forEach(name=>html.style.removeProperty(name));
      painted='';
    }
    if(doc.body)doc.body.classList.toggle('glass-simple',Glass.simple);
    const meta=$('meta[name="theme-color"]');
    if(meta)meta.setAttribute('content',on?PAGE[schemeOf(theme())].top:theme().bg);
    observe(on&&doc.readyState!=='loading');
    layout();
    showChoice();
  }

  /** Remembers and applies a style ('classic' | 'glass'); anything else is ignored. */
  Glass.setStyle=name=>{
    if(!STYLES.includes(name))return;
    Glass.style=name;
    try{localStorage.setItem(STYLE_KEY,JSON.stringify(name))}catch{}
    sync();
    win.Events?.emit('theme:change',html.dataset.theme); // the status bar follows the page colour, which has just changed
  };
  Glass.refresh=sync;
  Glass.device=change=>{Object.assign(device,change);sync()};

  function showChoice(){
    const seg=doc.getElementById('styleSeg'),sub=doc.getElementById('styleSub');
    if(!seg)return;
    seg.closest('.set-row').hidden=false;
    seg.querySelectorAll('[data-style]').forEach(b=>{
      const chosen=b.dataset.style===Glass.style;
      b.classList.toggle('on',chosen);
      b.setAttribute('aria-checked',String(chosen));
    });
    const text=Glass.style!=='glass'?'Classic, or translucent glass'
      :(!Glass.active?'Glass shows once TV Mode is off':(Glass.simple?`Simple glass: ${Glass.reason}`:'Full glass with blur and lens'));
    if(sub&&sub.textContent!==text)sub.textContent=text;
  }

  /* Frame times are sampled only while something scrolls under full glass: that is when it costs, and an idle page stays idle. */
  const frames=createFrameWatch();
  let last=0,until=0,sampling=false;
  function sample(now){
    if(last&&frames.push(now-last)&&Platform.fx.mode==='auto'){
      slow=true;
      saveSlow(true);
      sync();
    }
    last=now;
    if(Glass.active&&!Glass.simple&&now<until)win.requestAnimationFrame(sample);
    else{sampling=false;last=0}
  }
  function onScroll(){
    if(!Glass.active||Glass.simple||doc.hidden)return;
    until=win.performance.now()+160;
    if(sampling)return;
    sampling=true;
    win.requestAnimationFrame(sample);
  }

  Glass.available=true;
  const asked=params.get('style');
  Glass.style=STYLES.includes(asked)?asked:storedStyle();
  sync();

  doc.addEventListener('DOMContentLoaded',()=>{
    const {Events,NativeBridge}=win;
    doc.getElementById('styleSeg')?.addEventListener('click',e=>{
      const b=e.target.closest('[data-style]');
      if(b)Glass.setStyle(b.dataset.style);
    });
    Events?.on('theme:change',sync);
    Events?.on('tv-mode:change',sync);
    // The viewer touched "Visual effects": what was measured before no longer counts.
    Events?.on('fx:change',()=>{slow=false;saveSlow(false);frames.reset();sync()});
    NativeBridge?.onDeviceState(state=>Glass.device(state));
    contrast.addEventListener?.('change',sync);
    doc.addEventListener('scroll',onScroll,{capture:true,passive:true});
    let resized=0;
    win.addEventListener('resize',()=>{
      clearTimeout(resized);
      resized=setTimeout(()=>{if(Glass.active){paint();layout()}},120); // until then the old picture is stretched
    });
    sync();
  });
  return Glass;
});
