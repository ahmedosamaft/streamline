'use strict';
// Verbatim copies of the pre-refactor data-layer functions from js/app.js (commit 6afc7bf), used as golden masters:
// the new modules must produce identical results on inputs that avoid the documented, deliberate changes.
// Do not "improve" this file.

function norm(s){return String(s||'').toLowerCase().replace(/[._\-/|()[\]:,'"+]+/g,' ').replace(/\s+/g,' ').trim()}

function urlBaseName(u){
  try{
    const p=new URL(u).pathname;
    return decodeURIComponent(p.slice(p.lastIndexOf('/')+1));
  }catch{
    const clean=String(u||'').split('?')[0];
    return clean.slice(clean.lastIndexOf('/')+1);
  }
}

function hydrateCatalog(raw,sessionObj){
  const xs=sessionObj||raw?.xtSession||null;
  const eu=xs?encodeURIComponent(xs.user):'',ep=xs?encodeURIComponent(xs.pass):'';
  const base=xs?xs.base.replace(/\/+$/,''):'';
  const pExt=xs?.primaryExt||'m3u8',aExt=xs?.altExt||'';
  const live=(raw?.live||[]).map((c,idx)=>{
    const url=c.url||(xs&&c.sId?`${base}/live/${eu}/${ep}/${c.sId}.${pExt}`:'');
    const altUrl=c.altUrl!==undefined?c.altUrl:(xs&&c.sId&&aExt?`${base}/live/${eu}/${ep}/${c.sId}.${aExt}`:'');
    return{
      id:c.id||(c.sId?`live:${c.sId}`:url||`live:${idx}`),
      sId:c.sId,
      kind:'live',
      name:c.name||'Channel',
      logo:c.logo||'',
      group:c.group||'Live TV',
      file:c.file||(c.sId?`${c.sId}.${pExt}`:urlBaseName(url)),
      ext:c.ext||pExt,
      url,
      altUrl
    };
  });
  const vod=(raw?.vod||[]).map((m,idx)=>{
    const ext=String(m.ext||'mp4').replace(/^\./,'');
    const altExt=ext==='mp4'?'mkv':'mp4';
    const url=m.url||(xs&&m.sId?`${base}/movie/${eu}/${ep}/${m.sId}.${ext}`:'');
    const altUrl=m.altUrl!==undefined?m.altUrl:(xs&&m.sId?`${base}/movie/${eu}/${ep}/${m.sId}.${altExt}`:'');
    return{
      id:m.id||(m.sId?`vod:${m.sId}`:url||`vod:${idx}`),
      sId:m.sId,
      kind:'vod',
      isVod:true,
      name:m.name||'Movie',
      logo:m.logo||'',
      group:m.group||'Movies',
      ext,
      file:m.file||(m.sId?`${m.name}.${ext} ${m.sId}.${ext}`:urlBaseName(url)),
      rating:m.rating||'',
      year:m.year||'',
      url,
      altUrl
    };
  });
  const series=(raw?.series||[]).map((s,idx)=>({
    id:s.id||(s.seriesId?`series:${s.seriesId}`:`m3u-series:${idx}`),
    seriesId:s.seriesId,
    kind:'series',
    name:s.name||'Series',
    logo:s.logo||'',
    group:s.group||'Series',
    genre:s.genre||'',
    rating:s.rating||'',
    year:s.year||'',
    file:s.file||s.name||'',
    episodes:Array.isArray(s.episodes)?s.episodes.map(e=>({...e,isVod:true,seriesName:s.name})):null
  }));
  return{live,vod,series,xtSession:xs};
}

function serializeCatalogForDisk(cat,xs){
  if(!xs)return{live:cat.live,vod:cat.vod,series:cat.series,xtSession:null};
  return{
    xtSession:xs,
    live:cat.live.map(c=>c.sId?{id:c.id,sId:c.sId,name:c.name,logo:c.logo,group:c.group}:c),
    vod:cat.vod.map(m=>m.sId?{id:m.id,sId:m.sId,name:m.name,logo:m.logo,group:m.group,ext:m.ext,file:m.file,rating:m.rating,year:m.year}:m),
    series:cat.series.map(s=>s.seriesId?{id:s.id,seriesId:s.seriesId,name:s.name,logo:s.logo,group:s.group,genre:s.genre,rating:s.rating,year:s.year}:{...s})
  };
}

function parseM3UCatalog(t){
  const live=[],vod=[],seriesMap=new Map();
  const L=t.split(/\r?\n/);let m=null;
  for(const l of L){
    if(l.startsWith('#EXTINF')){
      const a=k=>(l.match(new RegExp(k+'="([^"]*)"'))||[])[1]||'';
      m={name:l.slice(l.lastIndexOf(',')+1).trim()||a('tvg-name'),logo:a('tvg-logo'),group:a('group-title')||'Other'};
    }else if(l&&!l.startsWith('#')&&m){
      const url=l.trim(),file=urlBaseName(url);
      const extMatch=file.match(/\.([a-z0-9]{2,4})$/i);
      const ext=extMatch?extMatch[1].toLowerCase():'';
      const sxxMatch=m.name.match(/^(.*?)[.\s_\-|]*\bS(\d{1,2})[\s._\-]*E(\d{1,3})\b[.\s_\-|]*(.*)$/i)
        ||m.name.match(/^(.*?)[.\s_\-|]*\b(\d{1,2})x(\d{1,3})\b[.\s_\-|]*(.*)$/i);
      const epOnlyMatch=!sxxMatch&&m.name.match(/^(.*?)\s*(?:[-|·]\s*)?(?:\b(?:Episode|Ep\.?)|الحلقة|حلقة)\s*(\d{1,4})\b(.*)$/i);
      const isSeriesUrl=/\/series\//i.test(url);
      const isSeriesGroup=/(?:\bseries\b|مسلسلات)/i.test(m.group)&&!/\/live\//i.test(url);

      if(sxxMatch||epOnlyMatch||isSeriesUrl||isSeriesGroup){
        let sName=m.name,sNum=1,eNum=1,epSub='';
        if(sxxMatch){
          sName=sxxMatch[1].replace(/[._]+/g,' ').trim()||m.group;
          sNum=Number(sxxMatch[2])||1;eNum=Number(sxxMatch[3])||1;epSub=sxxMatch[4].trim();
        }else if(epOnlyMatch){
          sName=epOnlyMatch[1].replace(/[._]+/g,' ').trim()||m.group;
          eNum=Number(epOnlyMatch[2])||1;epSub=epOnlyMatch[3].trim();
        }else{
          sName=m.name.replace(/\s+\d+$/,'').trim()||m.name;
        }
        const key=`${norm(sName)}::${m.group}`;
        if(!seriesMap.has(key)){
          seriesMap.set(key,{
            id:`m3u-series:${norm(sName)}:${seriesMap.size}`,
            kind:'series',
            name:sName,
            logo:m.logo||'',
            group:m.group||'Series',
            file:sName,
            episodes:[]
          });
        }
        const entry=seriesMap.get(key);
        if(!entry.logo&&m.logo)entry.logo=m.logo;
        const epLabel=`S${String(sNum).padStart(2,'0')}E${String(eNum).padStart(2,'0')}${epSub?' · '+epSub:''}`;
        entry.episodes.push({
          id:url,
          kind:'episode',
          isVod:true,
          seriesKey:entry.id,
          seriesName:sName,
          seasonNum:sNum,
          season:`Season ${sNum}`,
          epNum:eNum,
          name:sxxMatch||epOnlyMatch?epLabel:m.name,
          file:`${m.name} ${file}`,
          ext,
          logo:m.logo||entry.logo||'',
          group:`${sName} · Season ${sNum}`,
          url
        });
      }else if(/\/movie\//i.test(url)||(/\.(mp4|mkv|avi|mov|m4v|wmv|flv|webm)$/i.test(ext)&&!/\/live\//i.test(url))||(/(?:\b(?:vod|movies?|films?|cinema)\b|افلام|أفلام)/i.test(m.group)&&!/\.m3u8$/i.test(ext))){
        vod.push({id:url,kind:'vod',isVod:true,name:m.name,file:`${m.name} ${file}`,ext,logo:m.logo,group:m.group||'Movies',url});
      }else{
        live.push({id:url,kind:'live',name:m.name,file:`${m.name} ${file}`,ext,logo:m.logo,group:m.group||'Live TV',url});
      }
      m=null;
    }
  }
  const series=[...seriesMap.values()];
  series.forEach(s=>s.episodes.sort((a,b)=>(a.seasonNum-b.seasonNum)||(a.epNum-b.epNum)));
  return{live,vod,series};
}

function findPreferredVodGroup(vodList){
  if(!Array.isArray(vodList)||!vodList.length)return'All';
  const ar2026=vodList.find(m=>/(?:2026.*(?:arabic|عربي))|(?:(?:arabic|عربي).*2026)/i.test(m.group||''))?.group;
  if(ar2026)return ar2026;
  const imdb=vodList.find(m=>/top\s*100\s*imdb|افضل\s*100\s*فيلم/i.test(m.group||''))?.group
    ||vodList.find(m=>/\bimdb\b/i.test(m.group||''))?.group;
  return imdb||'All';
}
const SERIES_PIN_RES=[/(^|[^a-z])eg([^a-z]|$)|مصر/i,/مسلسلات\s*عربي[ةه]?\s*تعرض/];
const SERIES_PIN_EXCLUDE=/اجنب|أجنب|foreign|english|turk|تركي/i;
function buildCatalogGroupIndex(cat){
  const buildSec=(arr,isVod,isSeries)=>{
    const gs={};
    for(let i=0;i<arr.length;i++){
      const g=arr[i].group||'Other';
      gs[g]=(gs[g]||0)+1;
    }
    const pinned=[];
    if(isSeries){
      const used=new Set();
      for(const re of SERIES_PIN_RES){
        const k=Object.keys(gs).find(x=>!used.has(x)&&re.test(x)&&!SERIES_PIN_EXCLUDE.test(x));
        if(k){used.add(k);pinned.push([k,gs[k]])}
      }
    }
    if(isVod){
      const ar2026Key=Object.keys(gs).find(k=>/(?:2026.*(?:arabic|عربي))|(?:(?:arabic|عربي).*2026)/i.test(k));
      if(ar2026Key)pinned.push([ar2026Key,gs[ar2026Key]]);
      const imdbKey=Object.keys(gs).find(k=>k!==ar2026Key&&/top\s*100\s*imdb|افضل\s*100\s*فيلم|\bimdb\b/i.test(k));
      if(imdbKey)pinned.push([imdbKey,gs[imdbKey]]);
    }
    const pinnedSet=new Set(pinned.map(x=>x[0]));
    const sorted=Object.entries(gs).filter(([k])=>!pinnedSet.has(k)).sort((a,b)=>a[0].localeCompare(b[0]));
    return{gs,pinned,sorted};
  };
  return{
    live:buildSec(cat.live||[],false,false),
    vod:buildSec(cat.vod||[],true,false),
    series:buildSec(cat.series||[],false,true)
  };
}

function itemNameNorm(it){
  if(it._n!==undefined)return it._n;
  it._n=norm(it.name||'');
  return it._n;
}
function itemIndexText(it){
  if(it._q!==undefined)return it._q;
  let extra='';
  if(it.episodes?.length)extra=it.episodes.map(e=>`${e.name} ${e.file||''}`).join(' ');
  it._q=norm(`${it.name||''} ${it.file||''} ${it.seriesName||''} ${it.ext||''} ${it.year||''} ${it.genre||''} ${extra}`);
  return it._q;
}
function expandNonInitialAlef(word){
  if(!word||word.length<2||!word.slice(1).includes('ا'))return[word];
  let variants=[word[0]];
  for(let i=1;i<word.length;i++){
    const ch=word[i];
    if(ch==='ا'&&variants.length<=27){
      const next=[];
      for(const p of variants)next.push(p+'ا',p+'أ',p+'إ');
      variants=next;
    }else{
      for(let j=0;j<variants.length;j++)variants[j]+=ch;
    }
  }
  return[...new Set(variants)];
}
function expandPhraseVariants(tokens){
  if(!tokens.length)return[''];
  let phrases=[''];
  for(let i=0;i<tokens.length;i++){
    const tVars=expandNonInitialAlef(tokens[i]);
    const next=[];
    for(const p of phrases){
      for(const tv of tVars){
        if(next.length<45)next.push(p?`${p} ${tv}`:tv);
      }
    }
    phrases=next;
  }
  return[...new Set(phrases)];
}
function parseQuery(raw){
  const qLower=String(raw||'').toLowerCase().trim();
  const qNorm=norm(qLower);
  const tokens=qNorm.split(' ').filter(Boolean);
  const seriesTokens=tokens.filter(t=>!/^(?:s\d{1,2}(?:e\d{1,3})?|e\d{1,3}|ep\d{1,3}|season|episode)$/i.test(t));
  const effSeriesTokens=seriesTokens.length?seriesTokens:tokens;
  const tokenVariants=tokens.map(expandNonInitialAlef);
  const seriesTokenVariants=effSeriesTokens.map(expandNonInitialAlef);
  const phraseVariants=expandPhraseVariants(tokens);
  return{qLower,qNorm,tokens,seriesTokens:effSeriesTokens,tokenVariants,seriesTokenVariants,phraseVariants};
}
function scoreItemMatch(it,qp,forSeriesCard=false){
  if(!qp.tokens.length)return 1;
  const idx=itemIndexText(it);
  const tVarsList=forSeriesCard?qp.seriesTokenVariants:qp.tokenVariants;
  let allExactTokens=true;
  for(let i=0;i<tVarsList.length;i++){
    const vars=tVarsList[i];
    if(idx.includes(vars[0]))continue;
    allExactTokens=false;
    let foundVar=false;
    for(let j=1;j<vars.length;j++){
      if(idx.includes(vars[j])){foundVar=true;break}
    }
    if(!foundVar){
      const rawHay=`${it.name||''} ${it.file||''} ${it.seriesName||''}`.toLowerCase();
      if(!rawHay.includes(qp.qLower))return 0;
    }
  }
  const nNorm=itemNameNorm(it);
  const paddedName=` ${nNorm} `;
  const qNorm=qp.qNorm;
  if(nNorm===qNorm)return 1000;
  for(let i=1;i<qp.phraseVariants.length;i++){
    if(nNorm===qp.phraseVariants[i])return 960;
  }
  if(nNorm.startsWith(qNorm+' '))return 880;
  if(nNorm.startsWith(qNorm))return 840;
  for(let i=1;i<qp.phraseVariants.length;i++){
    const pv=qp.phraseVariants[i];
    if(nNorm.startsWith(pv+' ')||nNorm.startsWith(pv))return 800;
  }
  if(paddedName.includes(` ${qNorm} `))return 740;
  for(let i=1;i<qp.phraseVariants.length;i++){
    if(paddedName.includes(` ${qp.phraseVariants[i]} `))return 700;
  }
  if(nNorm.includes(qNorm))return 620;
  for(let i=1;i<qp.phraseVariants.length;i++){
    if(nNorm.includes(qp.phraseVariants[i]))return 580;
  }
  const allInName=tVarsList.every(vars=>vars.some(v=>nNorm.includes(v)));
  if(allInName)return allExactTokens?450:400;
  return allExactTokens?250:200;
}
function filterAndRankItems(pool,qp,forSeriesCard=false){
  if(!qp.tokens.length)return pool;
  const scored=[];
  const seen=new Set();
  for(let i=0;i<pool.length;i++){
    const it=pool[i];
    const uid=it.id||it.url||`${it.name}:${i}`;
    if(seen.has(uid))continue;
    const sc=scoreItemMatch(it,qp,forSeriesCard);
    if(sc>0){
      seen.add(uid);
      scored.push({it,sc,len:(it.name||'').length,idx:i});
    }
  }
  scored.sort((a,b)=>(b.sc-a.sc)||(a.len-b.len)||(a.idx-b.idx));
  return scored.map(x=>x.it);
}

function toArray(v){return Array.isArray(v)?v:(v&&typeof v==='object'?Object.values(v):[])}
// openSeries(): the part that turns a get_series_info answer into episodes (sItem = catalog series, xtSession = Xtream session).
function seriesEpisodes(data,sItem,xtSession){
    const eu=encodeURIComponent(xtSession.user),ep=encodeURIComponent(xtSession.pass);
    const seasonNames=new Map();
    toArray(data?.seasons).forEach(sn=>{
      if(sn?.season_number!=null&&sn?.name)seasonNames.set(String(sn.season_number),String(sn.name));
    });
    const rawEps=data?.episodes;
    const epList=[];
    const pushEp=(epObj,fallbackSeason,idx)=>{
      if(!epObj)return;
      const epId=epObj.id??epObj.stream_id;
      if(!epId)return;
      const sNum=Number(epObj.season??fallbackSeason)||1;
      const eNum=Number(epObj.episode_num)||(idx+1);
      const ext=String(epObj.container_extension||'mp4').replace(/^\./,'');
      const altExt=ext==='mp4'?'mkv':'mp4';
      const rawTitle=String(epObj.title||'').trim();
      const code=`S${String(sNum).padStart(2,'0')}E${String(eNum).padStart(2,'0')}`;
      const cleanSub=rawTitle.replace(new RegExp('^'+sItem.name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'[\\s._\\-|]*','i'),'')
        .replace(/\bS\d{1,2}[\s._\-]*E\d{1,3}\b[\s._\-|:]*/i,'').trim();
      const dispName=cleanSub?`${code} · ${cleanSub}`:(rawTitle||`${code} · Episode ${eNum}`);
      const sLabel=seasonNames.get(String(sNum))||`Season ${sNum}`;
      const dur=epObj.info?.duration||'';
      epList.push({
        id:`ep:${epId}`,
        epId:String(epId),
        seriesId:sItem.seriesId,
        seriesKey:sItem.id,
        kind:'episode',
        isVod:true,
        seriesName:sItem.name,
        seasonNum:sNum,
        season:sLabel,
        epNum:eNum,
        name:dispName,
        file:`${rawTitle} ${sItem.name}.${code}.${ext} ${epId}.${ext}`,
        ext,
        duration:dur,
        logo:epObj.info?.movie_image||data?.info?.cover||sItem.logo||'',
        group:`${sItem.name} · ${sLabel}${dur?' · '+dur:''}`,
        url:`${xtSession.base}/series/${eu}/${ep}/${epId}.${ext}`,
        altUrl:`${xtSession.base}/series/${eu}/${ep}/${epId}.${altExt}`
      });
    };
    if(Array.isArray(rawEps)){
      rawEps.forEach((entry,i)=>{
        if(Array.isArray(entry))entry.forEach((e,j)=>pushEp(e,i+1,j));
        else pushEp(entry,entry?.season||1,i);
      });
    }else if(rawEps&&typeof rawEps==='object'){
      Object.entries(rawEps).sort((a,b)=>Number(a[0])-Number(b[0])).forEach(([sKey,arr])=>{
        toArray(arr).forEach((e,j)=>pushEp(e,sKey,j));
      });
    }
    epList.sort((a,b)=>(a.seasonNum-b.seasonNum)||(a.epNum-b.epNum));
    return{episodes:epList,plot:data?.info?.plot||''};
}

module.exports = { norm, urlBaseName, hydrateCatalog, serializeCatalogForDisk, parseM3UCatalog, findPreferredVodGroup, buildCatalogGroupIndex, parseQuery, filterAndRankItems, scoreItemMatch, seriesEpisodes };
