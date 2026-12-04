const $=s=>document.querySelector(s);
const api=window.streamline||null;
// Pure data-layer logic lives in js/core/* (unit-tested under tests/unit); app.js keeps the state and the DOM.
const Core=window.StreamlineCore;
const{esc,norm,cleanTitle,dispName,itemTitle,fmtCount,fmtTime,fmtAgo,urlBaseName}=Core.Text;
const Subtitles=Core.Subtitles; // subtitle parsing, cue lookup, language codes and result ranking (js/core/subtitles.js)
const{LANGUAGES:SUB_LANGS,normLang:normLangCode,langName:langDisplayName,decodeText:decodeClientBuffer}=Subtitles; // decodeClientBuffer: bytes -> text for every response (BOM, UTF-16LE, UTF-8, else the code page of the language hint)
const{store,kv:idbCache,onIssue:onDataIssue,report:reportData}=Core.Storage.create(window);
let catalog={live:[],vod:[],series:[]},xtSession=null;
// The saved catalog as the refresh decisions (js/core/refresh.js) see it: where it came from ('xtream' | 'm3u'), when something last
// arrived, the sections it still lacks, and whether only a snapshot of it is saved. Set when a cache is loaded and when one is written.
const savedCatalog={source:null,savedAt:0,partial:[],incomplete:false};
let catalogGroupIndex=Core.Catalog.buildGroupIndex(catalog);
let activeSeries=null,activeSeason='All Seasons',seriesLoading=false;
const SEARCH_DEBOUNCE={base:140,step:110,max:450,renderFactor:2,fastMs:300}; // typing pause before the list re-renders: Core.Search.typingPace (short for the first key, longer while keys keep coming)
const watchState=Core.Library.loadWatchState(store);
watchState.issues.forEach(i=>reportData('WARN',i.message,i.details)); // reaches the app log through onDataIssue (below) once it exists
Core.Storage.RETIRED_KEYS.forEach(k=>store.remove(k)); // written by older builds, never read by anything
{const saved=store.get('xtMeta',null,'object');if(saved&&typeof saved.p==='string')Core.Redact.register(saved.p)} // the saved password is masked in every log line from the first one on
let shownItems=[],fav=watchState.fav,cur=null,hls=null,mp=null,proxy=false,tab='xt',loading=false,qTimer=null;
let historyList=watchState.history,watchProg=watchState.watchProg,seriesLast=watchState.seriesLast;
let sec=historyList.length?'history':'vod',groupBySec={live:'All',vod:'All',series:'All',history:'All'};
let resumeTarget=0,resumeApplied=true,lastProgSaveTs=0,isStreamLoading=false;
// Playback supervisor (see failPlayback): every stream must end up playing or in an error card, never an endless spinner.
const SUPERVISOR={startMs:45000,stallMs:30000,mediaRecoveries:2};
// A stream that fails (never starts, stalls, or the media element dies) is asked for again, resuming where it stopped: `attempts` times, `delayMs`
// apart, before the error card appears. After `healthyMs` of playing it has earned a fresh set of attempts for the next trouble.
const RECONNECT={attempts:5,delayMs:3000,healthyMs:10000};
let startTimer=0,stallTimer=0,mediaRecoveries=0,activeStep=-1,activeMode='',failStep=null;
let reconnects=0,reconnectTimer=0,healthyTimer=0; // attempts used for the open title, the pending attempt, the "has played for a while" timer
const DEFAULT_XT_SERVER='http://hydratv.pro:2095';
const DEFAULT_XT_USER='392849864';
const isSmartTvUA=Platform.isSmartTv;
const isMobile=Platform.isMobile;
let tvMode=!isMobile&&Boolean(store.get('tvMode',true,'boolean')||isSmartTvUA||Platform.forceTvQuery);
document.body.classList.toggle('mobile',isMobile);
let tvFocusedEl=null,allowNativeInputFocus=false,webosKeyboardVisible=false;
let lastBackHandledAt=0,lastFsToggleAt=0,fsCtrlTimer=null;
let heroRandomState={key:'',picks:[]};
function pickRandomHeroItems(pool,key,count=5){
  if(!pool.length)return[];
  if(heroRandomState.key===key&&heroRandomState.picks.length){
    const valid=heroRandomState.picks.filter(p=>pool.some(x=>x.id===p.id));
    if(valid.length===Math.min(count,pool.length))return valid;
  }
  const copy=[...pool];
  for(let i=copy.length-1;i>0;i--){
    const j=Math.floor(Math.random()*(i+1));
    const tmp=copy[i];copy[i]=copy[j];copy[j]=tmp;
  }
  const picks=copy.slice(0,Math.min(count,copy.length));
  heroRandomState={key,picks};
  return picks;
}
function pushTvBackHistory(reason='state'){
  try{history.pushState({streamlineBack:reason,ts:Date.now()},'')}catch{}
}
pushTvBackHistory('root');
// Dialog open/close is delegated to DialogManager; the hooks below keep focus + back-history in sync.
const isDialogOpen=DialogManager.isOpen;
DialogManager.configure({
  order:['vkbdDlg','tvSelectDlg','tvExitDlg','logDlg','subDlg','dlg','settingsDlg'],
  beforeOpen(d,returnFocus){
    // what has the focus now, and where it sits: a card is replaced when the list renders behind the dialog, its place is not
    if(tvFocusedEl&&!d.contains(tvFocusedEl))returnFocus.push({el:tvFocusedEl,desc:captureTvFocusDescriptor()});
    pushTvBackHistory(d.id||'dialog');
  },
  afterOpen(d,initialFocusEl){
    if(Platform.isMobile)return;
    const target=initialFocusEl||getDefaultFocusInDialog(d);
    if(target)setTvFocus(target);
  },
  afterClose(d,returnFocus){
    while(returnFocus.length){
      const{el,desc}=returnFocus.pop();
      if(el&&document.body.contains(el)&&isElVisible(el)){setTvFocus(el);return}
      if(restoreTvFocusDescriptor(desc))return;
    }
    settleTvFocus();
  }
});
const openDialogModal=(d,initialFocusEl=null)=>DialogManager.open(d,initialFocusEl);
const closeDialogModal=d=>DialogManager.close(d);
function captureTvFocusDescriptor(){
  if(!tvFocusedEl)return null;
  if($('#list')?.contains(tvFocusedEl)){
    if(tvFocusedEl.dataset.starIdx!==undefined)return{zone:'list-star',idx:Number(tvFocusedEl.dataset.starIdx)};
    if(tvFocusedEl.dataset.delHist!==undefined)return{zone:'list-del',id:tvFocusedEl.dataset.delHist};
    if(tvFocusedEl.classList.contains('ch'))return{zone:'list-ch',idx:Number(tvFocusedEl.dataset.idx),id:tvFocusedEl.dataset.itemId};
    if(tvFocusedEl.dataset.hero!==undefined)return{zone:'hero',k:tvFocusedEl.dataset.hero};
  }
  if($('#groups')?.contains(tvFocusedEl)){
    return{zone:'groups',g:tvFocusedEl.dataset.g,sn:tvFocusedEl.dataset.sn};
  }
  if($('#seriesNav')?.contains(tvFocusedEl)){
    return{zone:'seriesNav',id:tvFocusedEl.id,fav:tvFocusedEl.dataset.favSeries};
  }
  return null;
}
function restoreTvFocusDescriptor(desc){
  if(!desc)return false;
  let next=null;
  if(desc.zone==='list-ch'){
    if(desc.id)next=cardOf(desc.id);
    if(!next){
      // the card is gone: the old index counts the cards of the whole list, so write as many of them as it names
      revealCard('',(Number($('#list .ch')?.dataset.idx)||0)+(desc.idx||0));
      const rows=[...document.querySelectorAll('#list .ch')];
      if(rows.length)next=rows[Math.min(rows.length-1,Math.max(0,desc.idx||0))];
    }
  }else if(desc.zone==='hero'){
    next=$(`#list [data-hero="${desc.k}"]`)||document.querySelector('#list .ch');
  }else if(desc.zone==='list-star'){
    revealCard('',desc.idx);
    next=$(`#list .star[data-star-idx="${desc.idx}"]`)||document.querySelector('#list .ch');
  }else if(desc.zone==='list-del'){
    next=document.querySelector('#list .ch');
  }else if(desc.zone==='groups'){
    if(desc.g!==undefined)next=$(`#groups .g[data-g="${CSS.escape(desc.g)}"]`);
    else if(desc.sn!==undefined)next=$(`#groups .g[data-sn="${CSS.escape(desc.sn)}"]`);
    if(!next)next=document.querySelector('#groups .g.on')||document.querySelector('#groups .g');
  }else if(desc.zone==='seriesNav'){
    if(desc.id)next=document.getElementById(desc.id);
    else if(desc.fav)next=document.querySelector('#seriesNav [data-fav-series]');
    if(!next)next=document.querySelector('#seriesNav button');
  }
  if(next&&isElVisible(next)){setTvFocus(next);return true}
  return false;
}
const subState={
  cues:[],enabled:false,label:'',langCode:'',delay:0,
  size:store.get('subSize',24,'fontSize'),
  color:store.get('subColor','#ffffff','hexColor'),
  bgColor:store.get('subBgColor','#000000','hexColor'),
  bgAlpha:store.get('subBgAlpha',0.75,'unit'),
  results:[],matches:[],imdbId:'',activeId:'',hlsTracks:[],translating:false,
  flashText:'',flashUntil:0
};
let slTextTrack=null,subTickTimer=null;
let uiLogs=[],errCount=0,logFilePath='',activeUA='IPTVSmartersPlayer';

const AUTO_UAS=[
  'IPTVSmartersPlayer',
  'TiviMate/4.7.0 (Linux; Android 12)',
  'okhttp/4.9.3',
  'Lavf/60.16.100',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'VLC/3.0.20 LibVLC/3.0.20'
];

function logApp(level,msg,details=''){
  if(api)api.log(level,msg,details);
  else pushLogEntry({ts:new Date().toISOString(),level,source:'ui',message:Core.Redact.text(msg),details:Core.Redact.text(details)});
}
function pushLogEntry(entry){
  uiLogs.push(entry);
  if(uiLogs.length>600)uiLogs.shift();
  if(entry.level==='ERROR'&&!isDialogOpen($('#logDlg'))){
    errCount++;const b=$('#errBadge');b.textContent=errCount;b.hidden=false;
  }
  if(isDialogOpen($('#logDlg')))renderLogs(true);
}
function renderLogs(stickBottom=false){
  const box=$('#logBox');
  const nearBottom=stickBottom||(box.scrollHeight-box.scrollTop-box.clientHeight<60);
  $('#logMeta').textContent=(logFilePath?`Log file: ${logFilePath} · `:'')+`Active User-Agent: ${activeUA}`;
  box.innerHTML=uiLogs.length?uiLogs.map(e=>{
    const t=e.ts.replace('T',' ').replace('Z','');
    return `<div class="logline"><span class="ts">[${esc(t)}]</span> <span class="lv-${esc(e.level)}">${esc(e.level)}</span> <span class="src">[${esc(e.source)}]</span> ${esc(e.message)}${e.details?` <span class="ts">| ${esc(e.details)}</span>`:''}</div>`;
  }).join(''):'<div style="color:#888">No log entries yet.</div>';
  if(nearBottom)box.scrollTop=box.scrollHeight;
}
async function openLogs(){
  errCount=0;$('#errBadge').hidden=true;
  if(api){
    const info=await api.getLogs();
    uiLogs=info.entries||[];logFilePath=info.logFilePath||'';activeUA=info.currentUA||activeUA;
  }
  if(!isDialogOpen($('#logDlg')))openDialogModal($('#logDlg'),$('#closeLogsBtn'));
  renderLogs(true);
}
if(api){
  api.getLogs().then(info=>{uiLogs=info.entries||[];logFilePath=info.logFilePath||'';activeUA=info.currentUA||activeUA}).catch(()=>{});
  api.onLog(entry=>pushLogEntry(entry));
}
// Storage trouble (damaged settings, a full disk, IndexedDB unavailable) and anything else the data layer reports lands in the same log.
onDataIssue(e=>logApp(e.level,e.message,e.details));
Core.Search.onError(err=>reportData('WARN','Search index failed: using the slower fallback search',err?.message||String(err)));

const HEART_PATH='M12 21.5C5 16.5 2 12.5 2 8.6 2 5.6 4.3 3.5 7 3.5c2 0 3.9 1.1 5 2.9 1.1-1.8 3-2.9 5-2.9 2.7 0 5 2.1 5 5.1 0 3.9-3 7.9-10 12.9z';
function heartIcon(on){return`<svg class="ic heart${on?' on':''}" viewBox="0 0 24 24" aria-hidden="true"><path d="${HEART_PATH}"/></svg>`}
function favButton(it,attrs){const on=isFav(it);return`<button class="star ${on?'on':''}" ${attrs}>${heartIcon(on)}</button>`}
function getProg(item){return Core.Library.getProg(watchProg,item)}
let findSeriesFor=null,findSeriesSrc=null;
function findParentSeries(h){
  if(findSeriesSrc!==catalog.series){findSeriesSrc=catalog.series;findSeriesFor=Core.Library.createSeriesLookup(catalog.series)}
  return findSeriesFor(h);
}
function hydrateHistoryItem(h){return Core.Library.hydrateHistoryItem(h,xtSession,findParentSeries)}
function persistWatchState(){
  store.set('watchHistory',historyList.slice(0,250));
  store.set('watchProg',watchProg);
  store.set('seriesLast',seriesLast);
}
function recordHistory(item){
  if(!item)return;
  const hasIds=Boolean(xtSession&&(item.sId||item.epId));
  historyList=Core.Library.pushHistory(historyList,Core.Library.makeHistoryEntry(item,{hasIds}));
  persistWatchState();
}
function renderStageIdlePrompt(){
  if(cur)return;
  $('#msg').dataset.state='idle';
  const total=catalog.live.length+catalog.vod.length+catalog.series.length;
  if(!total){$('#msg').textContent='Add a playlist to start watching.';return}
  const last=hydrateHistoryItem(historyList[0]);
  if(last?.url){
    const p=getProg(last);
    const label=itemTitle(last);
    const posTxt=last.isVod&&p&&!p.completed&&p.pos>=5?` (${fmtTime(p.pos)})`:'';
    $('#msg').innerHTML=`<div>Pick a channel, movie, or series to start watching.</div><button class="pill pri" id="continueStageBtn">${UI.ico('play')}Continue: ${esc(label)}${esc(posTxt)}</button>`;
    const btn=$('#continueStageBtn');
    if(btn)btn.onclick=()=>play(last);
  }else{
    $('#msg').textContent='Pick a channel, movie, or series to start watching.';
  }
}
const favKey=Core.Library.favKey;
function isFav(item){return Core.Library.isFav(fav,item)}
function toggleFav(item){
  if(!item)return;
  Core.Library.toggleFav(fav,item);
  store.set('fav',[...fav]);
}
// Search: an index per catalog array (built lazily, warmed after setCatalog), see js/core/search.js.
function parseQuery(raw){return Core.Search.parseQuery(raw)}
function filterAndRankItems(pool,qp,forSeriesCard=false){return Core.Search.rank(pool,qp,forSeriesCard)}

// Catalog building blocks live in js/core/catalog.js; these names stay because other code calls them.
const hydrateCatalog=Core.Catalog.hydrate;
const serializeCatalogForDisk=Core.Catalog.serialize;
const parseM3UCatalog=Core.Catalog.fromM3U;
const findPreferredVodGroup=Core.Catalog.findPreferredVodGroup;
const buildCatalogGroupIndex=Core.Catalog.buildGroupIndex;

/** meta: { partial: ['live'], source } - the sections a refresh could not deliver (asked for again at a later start) and where the catalog came from (see Core.Catalog.persistPayload). */
async function persistCatalog(cat,xs,meta){
  const payload=Core.Catalog.persistPayload(cat,xs,Date.now(),meta);
  Object.assign(savedCatalog,{source:payload.source,savedAt:payload.savedAt,partial:payload.partial||[],incomplete:false});
  // Storage failures are logged by the storage layer itself (onDataIssue); the lines below add what they mean for the catalog.
  // 1. Save lightweight Fast-Boot snapshot to synchronous localStorage (instant 0ms startup render)
  try{store.set('fastBootV1',Core.Catalog.fastBootSnapshot(cat,xs))}
  catch(err){logApp('WARN','The fast-start snapshot could not be built',err?.message||String(err))}
  // 2. Save full catalog to IndexedDB (unlimited capacity on LG webOS TV & browser)
  const savedToIdb=await idbCache.set('catalogV3',payload);
  // 3. Also save to Electron disk cache when running on Desktop
  let saved=false;
  if(api){
    try{saved=Boolean(await api.saveCatalog(payload))}
    catch(err){logApp('WARN','Saving the catalog to disk failed',err?.message||String(err))}
  }
  // The localStorage copy is only a fallback: with a disk/IndexedDB copy it would be a second, quota-eating, JSON.stringify of the whole catalog
  if(saved||savedToIdb){store.remove('cache');store.remove('cacheV2');return}
  if(store.set('cacheV2',payload))logApp('INFO','The catalog was saved to the browser storage fallback (IndexedDB did not accept it)');
  else logApp('WARN','The catalog could not be cached anywhere: the next start downloads it again');
}

function showAppLoader(msg='Loading catalog…'){
  const el=$('#appLoadingScreen');
  if(!el)return;
  if(msg&&$('#appLoadingText'))$('#appLoadingText').textContent=msg;
  el.hidden=false;
}
function hideAppLoader(){
  const el=$('#appLoadingScreen');
  if(el)el.hidden=true;
}
function findPreferredSeriesGroup(){
  return catalogGroupIndex.series.pinned[0]?.[0]||'All';
}
// Series whose episodes were loaded on demand: the 40 most recently opened keep them (IndexedDB has the rest); the open and
// the playing series are never dropped. M3U series carry their episodes for good and are not tracked.
const seriesEpisodeCache=new Core.LRU({max:40,
  canEvict:(id,s)=>s!==activeSeries&&!(cur&&cur.seriesKey===s.id),
  onEvict:(id,s)=>{s.episodes=null;Core.Search.refresh(catalog.series,s)}});
function trackSeriesEpisodes(sItem){
  Core.Search.refresh(catalog.series,sItem);
  if(sItem.seriesId)seriesEpisodeCache.set(sItem.id,sItem);
}
// Memory pressure: Android's onTrimMemory reaches the page as Events 'memory:low' {level:'moderate'|'low'|'critical', background, trim}
// (js/native-bridge.js). The data layer gives back what it can rebuild, cheapest first (moderate: typo word lists, remembered
// search results, half of the episode lists; low: + the search index and the in-memory copies of IndexedDB entries; critical: + the
// remaining episode lists and the list lookups) and logs one line per drop. Contract, in js/core/memory.js: only rebuildable caches
// are ever dropped - never the catalog behind the visible list, favourites, history, watch progress, the playing item or the series
// on screen (the episode LRU pins those). Whatever is needed again is rebuilt lazily by its next use.
const memoryGovernor=Core.Memory.create({log:(msg,details)=>logApp('INFO',msg,details)});
Core.Memory.registerDataLayer(memoryGovernor,{search:Core.Search,library:Core.Library,kv:idbCache,episodes:seriesEpisodeCache,fmtSize:Core.Text.fmtSize});
Events.on('memory:low',info=>memoryGovernor.handle(info));
function setCatalog(nextCat,nextXtSession=null,preserveState=false){
  const hadSeries=catalog.series.length>0;
  // Hydrate first: a damaged payload throws here (the start-up guard logs it and drops that cache) and must not leave a half-applied state behind.
  const hydrated=hydrateCatalog(nextCat,nextXtSession);
  xtSession=nextXtSession;
  if(typeof xtSession?.pass==='string')Core.Redact.register(xtSession.pass);
  if(hydrated.skipped)logApp('WARN','Some saved catalog entries were unusable and skipped',Core.Catalog.damageText(hydrated.skipped));
  catalog={live:hydrated.live,vod:hydrated.vod,series:hydrated.series};
  catalogGroupIndex=buildCatalogGroupIndex(catalog);
  seriesEpisodeCache.clear();
  Core.Search.clearMemo();
  Core.Search.dropVocabulary();
  if(!memoryGovernor.underPressure())Core.Search.warm(()=>[catalog.vod,catalog.series,catalog.live],cb=>bootIdle.request(cb,2000)); // not while the OS wants memory back: the first query builds what it needs
  Events.emit('catalog:change',{server:xtSession?.base||'',live:catalog.live.length,vod:catalog.vod.length,series:catalog.series.length});
  if(catalog.live.length||catalog.vod.length||catalog.series.length){
    hideAppLoader();
  }
  if(!preserveState){
    activeSeries=null;activeSeason='All Seasons';
    const prefVodGrp=findPreferredVodGroup(catalog.vod);
    groupBySec={live:'All',vod:prefVodGrp,series:findPreferredSeriesGroup(),history:'All'};
    if(historyList.length){
      sec='history';
    }else if(catalog.vod.length){
      sec='vod';
    }else if(catalog.live.length){
      sec='live';
    }else if(catalog.series.length){
      sec='series';
    }
  }else{
    if(groupBySec.vod==='All'||!catalogGroupIndex.vod.gs[groupBySec.vod])groupBySec.vod=findPreferredVodGroup(catalog.vod);
    // The Fast-Boot snapshot carries no series: pick the default group once the real series list first arrives.
    if(!hadSeries&&catalog.series.length)groupBySec.series=findPreferredSeriesGroup();
  }
  renderStageIdlePrompt();
  render();
}

const refreshFailures=()=>store.get('refreshFailedAt',{},'object');
/** Remembers which sections a refresh could not deliver and forgets the ones that arrived: a failed section is not asked for again for 10 minutes, across starts. */
function noteRefresh(asked,failed){
  const next=Core.Refresh.settleFailures(refreshFailures(),{requested:asked,failed,now:Date.now()});
  if(Object.keys(next).length)store.set('refreshFailedAt',next);else store.remove('refreshFailedAt');
}
/**
 * What a refresh could not deliver: one line in the log, the Events 'catalog:refresh-failed' for the UI and a short toast only for sections
 * that are now empty (a saved list that stays on screen needs no announcement). The event, here and in reportRefreshKept / the first-load
 * failure below, always carries { reason: string, sections: string[] (asked for, not delivered), kept: string[] (of those, the saved lists
 * that stay on screen), source: 'xtream' | 'm3u' | null (of the saved catalog) }; Events replays the last one to late subscribers.
 */
function reportRefresh(merged,health){
  const L=Core.Catalog.sectionLabels;
  const degraded=Object.keys(health?.degraded||{});
  if(degraded.length)logApp('WARN',`The group names of ${L(degraded)} could not be read: new titles are listed under the default group`,degraded.map(s=>health.degraded[s]).join('; '));
  if(!merged.missing.length)return;
  const lost=merged.missing.filter(s=>!merged.kept.includes(s));
  const reason=merged.missing.map(s=>health?.failed?.[s]||'not delivered').join('; ');
  logApp('WARN',`Could not refresh ${L(merged.missing)}.${merged.kept.length?` The saved ${L(merged.kept)} stays as it was.`:''} It is asked for again after ${Core.Refresh.describeWait(Core.Refresh.BACKOFF_MS)}.`,reason);
  if(lost.length)SafetyNet.toast(`Could not load ${L(lost)}.`,{kind:'warn',ms:7000});
  Events.emit('catalog:refresh-failed',{reason,sections:merged.missing,kept:merged.kept,source:savedCatalog.source});
}
/**
 * Puts a freshly loaded catalog on screen and into the caches. `asked` are the sections that were requested (a refresh of what is due
 * asks for fewer than all three); the others keep what was saved. A section the provider did not deliver (health.failed: a list that
 * answered with an error, an HTML page or broken JSON) keeps what was saved for the same login instead of being emptied; the cache
 * says which sections it still lacks (`partial`) and the failure is remembered (noteRefresh). A healthy empty list is accepted.
 */
async function applyLoaded(nextCat,nextXt,health,preserveState,asked=Core.Refresh.SECTIONS){
  const same=Core.Catalog.sameAccount(xtSession,nextXt);
  const skipped=Core.Refresh.SECTIONS.filter(s=>!asked.includes(s));
  const needsOld=skipped.length>0||Object.keys(health?.failed||{}).length>0||Object.keys(health?.degraded||{}).length>0;
  // Serialised, so the saved items get their stream urls rebuilt with the login of this load (the password may have changed).
  const prev=needsOld&&same?Core.Catalog.serialize(catalog,xtSession):null;
  const merged=Core.Catalog.mergeSections(prev,nextCat,health?.failed,{sameAccount:same,degraded:health?.degraded,skipped});
  // Still lacking afterwards: what failed now, and what was lacking before and was not asked for now.
  const partial=Core.Refresh.SECTIONS.filter(s=>merged.missing.includes(s)||(skipped.includes(s)&&savedCatalog.partial.includes(s)));
  setCatalog(merged.catalog,nextXt,preserveState);
  await persistCatalog(catalog,nextXt,{partial,source:Core.Refresh.sourceOfLoad(nextXt)});
  noteRefresh(asked,Object.keys(health?.failed||{}));
  reportRefresh(merged,health);
  return merged;
}
async function openSeries(sItem){
  activeSeries=sItem;
  activeSeason='All Seasons';
  // Loading must be set before the first render, or the "couldn't load" page flashes while the cache and the provider answer.
  seriesLoading=!Array.isArray(sItem.episodes)&&Boolean(sItem.seriesId&&xtSession?.base);
  pushTvBackHistory('series');
  $('#list').scrollTop=0;
  render();
  if(tvMode&&$('#backSeries'))setTvFocus($('#backSeries'));
  if(Array.isArray(sItem.episodes)&&sItem.episodes.length){seriesEpisodeCache.touch(sItem.id);return}
  if(sItem.seriesId){
    const cachedSeries=await idbCache.get(`seriesEps:${sItem.seriesId}`);
    if(cachedSeries?.episodes?.length){
      sItem.episodes=cachedSeries.episodes;
      if(cachedSeries.plot)sItem.plot=cachedSeries.plot;
      trackSeriesEpisodes(sItem);
      seriesLoading=false;
      render();
      if(tvMode&&$('#backSeries'))setTvFocus($('#backSeries'));
    }
  }
  if(!sItem.seriesId||!xtSession?.base){
    if(!Array.isArray(sItem.episodes)){
      logApp('WARN','Cannot fetch series episodes: Xtream session not available');
      seriesLoading=false;render();
    }
    return;
  }
  try{
    const epList=await fetchSeriesEpisodes(sItem);
    logApp('INFO',`Loaded ${epList.length} episodes for "${sItem.name}"`);
  }catch(err){
    logApp('ERROR',`Failed to load episodes for "${sItem.name}"`,err.message);
    if(!Array.isArray(sItem.episodes))sItem.episodesError=err.message;
  }finally{
    if(activeSeries===sItem)seriesLoading=false; // another series may have been opened meanwhile: its flag is not ours to clear
    render();
  }
}
/** Asks the provider for the episodes of an Xtream series and keeps them on the item and in IndexedDB. Throws when the provider fails. */
async function fetchSeriesEpisodes(sItem){
  const eu=encodeURIComponent(xtSession.user),ep=encodeURIComponent(xtSession.pass);
  const u=`${xtSession.base}/player_api.php?username=${eu}&password=${ep}&action=get_series_info&series_id=${encodeURIComponent(sItem.seriesId)}`;
  logApp('INFO',`Loading episodes for series "${sItem.name}"`,u);
  const res=await fetchWithFallback(u,[xtSession.ua||activeUA]);
  if(!res?.ok)throw Error(formatHttpError(res));
  const data=JSON.parse(res.text.replace(/^\uFEFF/,'').trim());
  const info=Core.Catalog.seriesEpisodes(data,sItem,xtSession);
  const epList=info.episodes;
  sItem.episodes=epList;
  if(info.plot)sItem.plot=info.plot;
  trackSeriesEpisodes(sItem);
  await idbCache.set(`seriesEps:${sItem.seriesId}`,{episodes:epList,plot:sItem.plot||'',savedAt:Date.now()});
  return epList;
}
// An episode resumed from the history plays without its series page ever having been opened, so the series' episodes are not loaded: nothing could
// say which one is next. They are loaded quietly (the saved copy first, the provider if there is none), one load per series at a time.
const episodeLoads=new Set();
function ensureSeriesEpisodes(sItem){
  if(!sItem||(Array.isArray(sItem.episodes)&&sItem.episodes.length)||!sItem.seriesId||!xtSession?.base||episodeLoads.has(sItem.id))return;
  episodeLoads.add(sItem.id);
  (async()=>{
    const saved=await idbCache.get(`seriesEps:${sItem.seriesId}`);
    if(Array.isArray(sItem.episodes)&&sItem.episodes.length)return; // the series page got there first
    if(saved?.episodes?.length){
      sItem.episodes=saved.episodes;
      if(saved.plot)sItem.plot=saved.plot;
      trackSeriesEpisodes(sItem);
    }else await fetchSeriesEpisodes(sItem);
  })().catch(err=>logApp('WARN',`Could not load the episodes of "${sItem.name}" for the next-episode button`,err.message))
    .finally(()=>{episodeLoads.delete(sItem.id);syncNextEpisodeButtons()});
}

const THUMB_KIND={TV:'live',MOV:'vod',SER:'series',EP:'ep'};
// Poster / thumbnail. The generated placeholder (hashed gradient + monogram, drawn by CSS from --h and data-ini) sits behind
// the image, so a missing, slow or broken picture never leaves a flat grey block or shifts the layout (ui-kit.js drops a
// failed <img> and marks the box .nop).
function renderThumb(it,badge,prog,extra='',lazyIni=false){
  const pct=prog?(prog.completed?100:(prog.pct||(prog.pos>=5?8:0))):0;
  const bar=pct>0?`<div class="pbar"><span style="width:${Math.min(100,pct)}%"></span></div>`:'';
  const kind=THUMB_KIND[badge]||'vod';
  // a card whose picture is expected to load carries no monogram: ui-kit.js derives it from the title if the picture fails (lazyIni)
  const ini=it.logo&&lazyIni?'':` data-ini="${esc(kind==='ep'?`E${it.epNum||''}`:UI.initials(dispName(it)))}"`;
  const img=it.logo?`<img src="${esc(it.logo)}" loading="lazy" decoding="async" alt="">`:'';
  return `<div class="thumb ${UI.hueClass(it.name)}${it.logo?'':' nop'}" data-k="${kind}"${ini}>${img}${extra}${bar}</div>`;
}
function renderProgBadge(prog){
  if(!prog)return'';
  if(prog.completed)return'<span class="done-tag">✓ Watched</span>';
  if(prog.pos>=5)return`<span class="res-tag">${UI.ico('play')}${fmtTime(prog.pos)}${prog.dur>0?' / '+fmtTime(prog.dur):''}</span>`;
  return'';
}

let heroPicks=[],heroSlide=0,heroTimer=null,heroProg=0,lastViewKey='',viewIsNew=false;
const reducedMotion=window.matchMedia?matchMedia('(prefers-reduced-motion:reduce)'):{matches:false};
const motionOk=()=>!Platform.fx.lite&&!reducedMotion.matches;
// What each container last received. An identical write is skipped, so its nodes (images, scroll offset, focus ring) stay as they are: the
// cache hydration at start-up, a keystroke that changes no result and a refresh that brings nothing new would otherwise rebuild the same list.
const lastHtml=new WeakMap();
function setHtml(el,html){
  if(lastHtml.get(el)===html)return false;
  el.innerHTML=html;
  lastHtml.set(el,html);
  return true;
}
const setText=(el,text)=>{if(el.textContent!==text)el.textContent=text};
/**
 * The category chips of a section: [{attr, label, count, on, zero}]. When the chips are the same buttons as the ones on screen (the same
 * names in the same order) only their counts and marks change - a keystroke or a favourite does not rewrite and restyle twenty buttons;
 * anything else is an ordinary write. Returns false when nothing changed at all.
 */
const chipsOnScreen={html:'',sig:''};
function paintChips(chips){
  const el=$('#groups');
  const html=chips.map(c=>UI.chip(c.attr,c.label,c.count,{on:c.on,zero:c.zero})).join('');
  if(lastHtml.get(el)===html)return false;
  const sig=chips.map(c=>c.attr).join('|');
  if(lastHtml.get(el)===chipsOnScreen.html&&sig===chipsOnScreen.sig&&el.children.length===chips.length){
    chips.forEach((c,i)=>{
      const btn=el.children[i],num=btn.lastElementChild;
      btn.classList.toggle('on',Boolean(c.on));
      btn.classList.toggle('zero',Boolean(c.zero));
      if(num&&num.textContent!==String(c.count))num.textContent=String(c.count);
    });
    lastHtml.set(el,html);
  }else setHtml(el,html);
  chipsOnScreen.html=html;chipsOnScreen.sig=sig;
  return true;
}
// Start-up: the catalog arrives in three answers (movies first) and the first screen is complete when the last one is drawn. Preparation that nobody
// waits for (the rest of a long list, the search index, the hero's backdrop) keeps out of the way until the start-up load is over (the end of the boot
// block at the bottom), or for BOOT_IDLE_MAX_MS at most: an idle slot that falls between two answers of the provider delays the next answer by the
// length of its task.
const BOOT_IDLE_MAX_MS=2500;
const bootIdle=ListChunks.gate({maxWaitMs:BOOT_IDLE_MAX_MS});
// Progressive list painting (js/list-chunks.js): a long list writes its first cards at once and the rest follows in idle chunks of about 12 ms, up to
// LIST_HEAD.fill heads and on demand beyond (a scroll, the D-pad, revealCard), so a tab or category switch costs a few screens of DOM, not 500
// cards. Every card string is still built up front (identical-write check, shownItems indexes): only the DOM is deferred.
const LIST_HEAD={cards:isMobile?24:48,results:24,rows:24,ahead:40,fill:3,typing:1000};
const PLAY_IN_PLACE={on:true}; // false: the open title's class is part of the list markup again (a switch for measurements)
const listTail=ListChunks.create({budgetMs:12,idle:{request:cb=>bootIdle.request(cb,250),cancel:bootIdle.cancel}});
/** Gives the class "on" to the rows of the open title, and takes it from the others, without writing the list again. */
function markPlaying(rows){
  const list=$('#list');
  // A zap can land in the part of a long list that is still waiting for an idle slot: write it through that row first, or nothing gets the mark
  if(rows.length)revealCard('',rows[rows.length-1]);
  for(const el of list.querySelectorAll('.ch.on'))if(!rows.includes(Number(el.dataset.idx)))el.classList.remove('on');
  for(const i of rows)list.querySelector(`.ch[data-idx="${i}"]`)?.classList.add('on');
}
let listScrolled=false; // from the scroll event: reading scrollTop on every render would force a layout of whatever was just changed
{
  const list=$('#list');
  // Touch, wheel and keys scroll past the written part before an idle slot comes: keep about two screens written ahead.
  list.addEventListener('scroll',()=>{
    listScrolled=list.scrollTop>0;
    if(listTail.pending&&list.scrollHeight-list.scrollTop-list.clientHeight<2*list.clientHeight)listTail.flush(listTail.size);
  },{passive:true});
}
/** Writes the main list; `rows` is the poster rows/grid layout (#list.rows-mode). False when the list already shows exactly this. */
function paintList(html,rows=false){
  const list=$('#list');
  list.classList.toggle('rows-mode',rows);
  listTail.cancel(); // what a longer list still had to append is not part of this one
  return setHtml(list,html);
}
/**
 * Writes the main list as `pre` + `parts` + `post`, but only the first `head` parts now: the rest is appended to `host` (a selector inside the list,
 * the list itself when empty) in idle chunks up to card index `until`, and further on demand (revealCard, a scroll near the end); the next write of
 * the list cancels what is left. `last[i]` is the highest card index part i holds (revealCard needs it). A list that is scrolled and stays the same
 * view is written whole: a shorter one would clamp its scroll offset. False when the list already shows exactly this.
 */
function paintChunked({pre='',parts,post='',host='',head,last,until,after=0,rows=true,chunk=0,minChunk=0}){
  const list=$('#list');
  list.classList.toggle('rows-mode',rows);
  const key=pre+parts.join('')+post;
  if(lastHtml.get(list)===key)return false;
  const whole=listScrolled&&!viewIsNew;
  if(viewIsNew&&listScrolled){list.scrollTop=0;listScrolled=false} // callers scroll a new view to the top after the render anyway
  const n=whole?parts.length:Math.min(Math.max(1,head),parts.length);
  lastHtml.set(list,key);
  if(n>=parts.length){list.innerHTML=key;listTail.cancel();return true}
  list.innerHTML=pre+parts.slice(0,n).join('')+post;
  listTail.start(host?list.querySelector(host):list,parts.slice(n),{last:last.slice(n),from:last[n-1]+1,until,after,chunk,minChunk});
  return true;
}
/** Makes sure the card of item `id` (else card index `idx`) and `ahead` cards after it are in the DOM: a long list is written in chunks. */
function revealCard(id,idx=-1,ahead=0){
  if(!listTail.pending)return;
  let at=-1;
  if(id){
    const first=Number($('#list .ch')?.dataset.idx)||0; // hero picks come first in shownItems and are not cards
    for(let i=first;i<shownItems.length;i++)if(shownItems[i].id===id){at=i;break}
  }
  if(at<0&&idx>=0)at=idx;
  if(at>=0)listTail.through(at+ahead);
}
const cardOf=id=>{revealCard(id);return $(`#list .ch[data-item-id="${CSS.escape(id)}"]`)};
// A new view (section, category, series, search on/off) fades its content in as a whole: one composited layer (opacity only,
// 160 ms), where animating every row and card separately costs a layer and per-frame work each. Never on the first render
// (it would delay the first paint), never with reduced motion or fx-lite, and a page whose frames are throttled or hidden
// is finished by a timer, so the list can never be left dimmed.
function enterView(list){
  if(!motionOk()||!list.animate)return;
  list.getAnimations().forEach(a=>a.cancel());
  const fade=list.animate([{opacity:0},{opacity:1}],{duration:160,easing:'ease-out'});
  setTimeout(()=>{if(fade.playState==='running')fade.finish()},320);
}
const CARD_ROW_LIMIT=20,CARD_ROWS_MAX=14;
function buildCard(it,idx,showGroup=false){
  const prog=sec==='vod'?getProg(it):(sec==='series'?seriesLast[it.id]:null);
  const live=sec==='live';
  const badge=live?'TV':(sec==='vod'?'MOV':'SER');
  let lead='';
  if(sec==='vod'&&prog)lead=renderProgBadge(prog);
  else if(sec==='series'&&prog){
    const epShort=String(prog.name||'').split(' · ')[0];
    lead=prog.completed?`<span class="done-tag">✓ ${esc(epShort)}</span>`:`<span class="res-tag">${UI.ico('play')}${esc(epShort)}${prog.pos>=5?' ('+fmtTime(prog.pos)+')':''}</span>`;
  }
  // A row already carries its category as the title, so the group only repeats under mixed lists (search, favorites).
  const meta=[it.year];
  if(showGroup&&!live)meta.push(it.group);
  if(sec==='series'&&Array.isArray(it.episodes))meta.push(`${it.episodes.length} eps`);
  const metaText=meta.filter(Boolean).join(' · ');
  const isOn=cur&&(cur.id===it.id||(cur.url&&cur.url===it.url));
  const rate=UI.ratingValue(it.rating);
  const tag=live?'<span class="live-tag">LIVE</span>':(rate?`<span class="card-rate">★ ${rate}</span>`:'');
  const extra=`${tag}${isFav(it)?`<span class="card-fav">${heartIcon(true)}</span>`:''}${UI.badgesHtml(it)}`;
  const title=dispName(it),d=UI.dir(title);
  const caption=lead||metaText?`<span class="gr">${lead?lead+(metaText?' · ':''):''}${esc(metaText)}</span>`:''; // no empty meta line: a card without one is a box less
  return `<div class="ch card${live?' wide':''}${isOn?' on':''}" dir="${d}" data-idx="${idx}" data-item-id="${esc(it.id)}" role="button" tabindex="0">${renderThumb(it,badge,prog,extra,true)}<b>${esc(title)}</b>${caption}</div>`;
}
function heroMetaHtml(it){
  const rate=UI.ratingValue(it.rating);
  const values={rate:rate?`★ ${rate}`:'',year:it.year,genre:it.genre,group:it.group,ago:it.watchedAt?fmtAgo(it.watchedAt):''};
  return Platform.profile.heroMeta.filter(kind=>values[kind]).map(kind=>`<span class="hero-chip ${kind}">${esc(values[kind])}</span>`).join('');
}
function heroInner(it,i,n){
  const title=itemTitle(it);
  const faved=isFav(it);
  const resume=it.isVod&&(()=>{const p=getProg(it);return p&&!p.completed&&p.pos>=5})();
  const playLbl=it.kind==='series'?'Episodes':(resume?'Resume':'Play');
  const plot=String(it.plot||'').trim();
  const poster=it.logo?`<img class="hero-poster" src="${esc(it.logo)}" alt="" decoding="async">`:'';
  const dots=Array.from({length:n},(_,k)=>`<span class="hero-seg ${k===i?'cur':''}"><i></i></span>`).join('');
  const favLabel=faved?'Remove from favorites':'Add to favorites';
  return `${Platform.fx.lite?'':'<canvas class="hero-bg" width="3" height="2" aria-hidden="true"></canvas>'}
    <div class="hero-body">
      <div class="hero-kicker">${it.watchedAt?'Continue watching':'Featured'}</div>
      <h2 class="hero-title">${esc(title)}</h2>
      <div class="hero-meta">${heroMetaHtml(it)}</div>
      ${plot?`<p class="hero-plot" dir="${UI.dir(plot)}">${esc(plot)}</p>`:''}
      <div class="hero-actions">
        <button type="button" class="pill pri" data-hero="play">${UI.ico('play')}${playLbl}</button>
        <button type="button" class="pill round" data-hero="fav" aria-label="${favLabel}" title="${favLabel}">${heartIcon(faved)}</button>
      </div>
      ${n>1?`<button type="button" class="hero-dots" data-hero="swap" aria-label="Featured picks: Left and Right to switch">${dots}</button>`:''}
    </div>${poster}${n>1?`<button type="button" class="hero-nav prev" data-hero-nav="-1" aria-label="Previous pick">${UI.ico('back')}</button><button type="button" class="hero-nav next" data-hero-nav="1" aria-label="Next pick">${UI.ico('next')}</button>`:''}`;
}
// The backdrop is the poster squeezed into a 3x2 canvas and stretched by CSS: the browser's own smoothing gives the soft
// ambient colour wash a blur filter would, for the price of one tiny texture (cheap enough for the TV).
// It is decoration: decoding the poster for it waits for an idle slot after the start-up has settled (at most HERO_BG_WAIT_MS later) so it never sits in front of the first screen.
const HERO_BG_WAIT_MS=1000;
function paintHeroBackdrop(el){
  const cv=el.querySelector('canvas.hero-bg'),img=el.querySelector('.hero-poster');
  if(!cv||!img)return;
  const paint=()=>{
    if(!cv.isConnected)return; // the hero was drawn again (another pick, another list) while this one waited
    // A 3x2 colour field of the poster's upper half: the browser's smoothing turns it into an ambient wash without
    // recognisable shapes (the lower edge of a poster carries bright titles and logos that would smear across the hero).
    try{const g=cv.getContext('2d',{willReadFrequently:true});g.imageSmoothingQuality='high';g.filter='saturate(1.4)';g.drawImage(img,0,0,img.naturalWidth,img.naturalHeight*.5,0,0,cv.width,cv.height)}catch{}
  };
  const idle=()=>{bootIdle.request(paint,HERO_BG_WAIT_MS)};
  if(img.complete&&img.naturalWidth)idle();else img.addEventListener('load',idle,{once:true});
}
function drawHero(animate=false){
  const el=$('#heroBanner');
  if(!el||!heroPicks.length)return;
  const it=heroPicks[heroSlide];
  const focusKey=el.contains(tvFocusedEl)?tvFocusedEl.dataset.hero:'';
  const prev=Number(el.dataset.slide);
  const from=animate&&el.dataset.slide!==undefined&&prev!==heroSlide?prev:heroSlide;
  const html=heroInner(it,from,heroPicks.length);
  if(from===heroSlide&&lastHtml.get(el)===html){heroProg=0;paintHeroProgress();return} // already drawn: a render that changed nothing
  el.dataset.idx=String(heroSlide);
  el.dataset.slide=String(heroSlide);
  el.style.setProperty('--h',UI.hue(it.name));
  // The previous backdrop is kept (and faded out underneath the new one) when the slide changes.
  const prevBg=el.querySelector('canvas.hero-bg:not(.hero-bg-prev)');
  if(prevBg)prevBg.remove();
  setHtml(el,html);
  heroProg=0;
  paintHeroBackdrop(el);
  if(from!==heroSlide&&prevBg){
    prevBg.classList.add('hero-bg-prev');
    el.insertBefore(prevBg,el.firstChild);
    lastHtml.delete(el); // the faded-out backdrop is not part of the markup: the next draw starts clean
  }
  if(from!==heroSlide){
    void el.offsetWidth;
    el.querySelectorAll('.hero-seg').forEach((seg,k)=>seg.classList.toggle('cur',k===heroSlide));
    el.classList.remove('hero-anim');
    void el.offsetWidth;
    if(motionOk())el.classList.add('hero-anim');
  }
  if(focusKey){
    const btn=el.querySelector(`[data-hero="${focusKey}"]`);
    if(btn)setTvFocus(btn);
  }
}
const HERO_MS=9000;
let heroTick=100;
function paintHeroProgress(){
  const fill=document.querySelector('#heroBanner .hero-seg.cur i');
  if(fill)fill.style.transform=`scaleX(${Math.min(1,heroProg/HERO_MS)})`;
}
function startHeroRotation(){
  clearInterval(heroTimer);
  heroProg=0;
  if(heroPicks.length<2)return;
  heroTick=Platform.fx.lite?250:100;
  heroTimer=setInterval(()=>{
    const el=$('#heroBanner');
    if(!el||!isElVisible(el)||el.contains(tvFocusedEl)||getActiveModalDialog())return;
    heroProg+=heroTick;
    if(heroProg>=HERO_MS){
      heroSlide=(heroSlide+1)%heroPicks.length;
      drawHero(true);
      return;
    }
    paintHeroProgress();
  },heroTick);
}
function openItem(it){
  if(!it)return;
  if(it.kind==='series'){openSeries(it);return}
  play(it);
  if(tvMode&&!isFullscreen())toggleFullscreen();
}
function heroStep(delta){
  if(heroPicks.length<2)return;
  heroSlide=(heroSlide+delta+heroPicks.length)%heroPicks.length;
  drawHero(true);
}
function heroAction(kind){
  const it=heroPicks[heroSlide];
  if(!it)return;
  if(kind==='swap'){openItem(it);return}
  if(kind==='fav'){toggleFav(it);render();return} // the chips, the My Favorites row and the heart on every card follow
  openItem(it);
}
function renderCardsView({filtered,effGrp,hasQ,rawQ,isSearchKbd,gs,secIdx,hint=''}){
  shownItems=[];
  let heroHtml='';
  const useHero=!hasQ&&!isSearchKbd&&sec!=='live';
  if(useHero){
    const withArt=filtered.filter(x=>x.logo);
    const picks=pickRandomHeroItems(withArt.length>=5?withArt:filtered,`${sec}::${effGrp}::${filtered.length}`,5);
    if(picks.map(p=>p.id).join()!==heroPicks.map(p=>p.id).join())heroSlide=0;
    heroPicks=picks;
    heroSlide=Math.min(heroSlide,Math.max(0,picks.length-1));
    picks.forEach(p=>shownItems.push(p));
    if(picks.length)heroHtml='<div class="hero-banner" id="heroBanner"></div>';
  }else heroPicks=[];

  const cardsOf=(arr,showGroup=false)=>arr.map(it=>buildCard(it,shownItems.push(it)-1,showGroup));
  const rowHtml=(title,arr,total,showGroup=false)=>arr.length?`<section class="row-sec"><div class="row-head"><h3 class="row-title">${esc(title)}</h3>${total?`<span class="row-count">${total.toLocaleString()}</span>`:''}</div><div class="row-strip">${cardsOf(arr,showGroup).join('')}</div></section>`:'';

  if(effGrp==='All'&&!hasQ&&!isSearchKbd){
    const parts=[],last=[],cards=[]; // per part: its markup, the highest card index it holds, how many cards it has
    const base=shownItems.length; // the first card comes after the hero's picks
    const add=(html,count)=>{if(html){parts.push(html);last.push(shownItems.length-1);cards.push(count)}};
    add(heroHtml,0);
    const view=Core.Library.sectionView(filtered); // here `filtered` is the whole catalog array of the section, so these are the cached lookups of render()
    const inProgress=view.continueItems(sec,watchProg,seriesLast);
    add(rowHtml('Continue Watching',inProgress.slice(0,CARD_ROW_LIMIT),inProgress.length,true),Math.min(inProgress.length,CARD_ROW_LIMIT));
    const favs=view.favoriteItems(fav);
    add(rowHtml('My Favorites',favs.slice(0,CARD_ROW_LIMIT),favs.length,true),Math.min(favs.length,CARD_ROW_LIMIT));
    const pinned=(secIdx.pinned||[]).map(x=>x[0]);
    const bySize=Object.keys(gs).filter(k=>!pinned.includes(k)).sort((a,b)=>gs[b]-gs[a]);
    const chosen=[...pinned,...bySize].slice(0,CARD_ROWS_MAX);
    const buckets=new Map(chosen.map(g=>[g,[]]));
    for(const it of filtered){
      const b=buckets.get(it.group||'Other');
      if(b&&b.length<CARD_ROW_LIMIT)b.push(it);
    }
    chosen.forEach(g=>add(rowHtml(g,buckets.get(g),gs[g]),buckets.get(g).length));
    let head=0,shown=0; // whole rows until the first screens are covered
    while(head<parts.length&&shown<LIST_HEAD.cards)shown+=cards[head++];
    paintChunked({parts,head,last,until:base+LIST_HEAD.fill*LIST_HEAD.cards-1,chunk:1,minChunk:1}); // a part is a whole row of cards
  }else{
    const title=hasQ?`Results for: ${rawQ.trim()}`:(effGrp==='Favorites'?'My Favorites':(effGrp==='Continue'?'Continue Watching':effGrp));
    const mixed=hasQ||effGrp==='Favorites'||effGrp==='Continue';
    const cap=hasQ?Platform.profile.searchCap:Platform.profile.gridCap;
    const cardHtml=cardsOf(filtered.slice(0,cap),mixed);
    const first=shownItems.length-cardHtml.length;
    const headCards=hasQ?Math.min(LIST_HEAD.results,LIST_HEAD.cards):LIST_HEAD.cards;
    paintChunked({
      pre:`${heroHtml}<section class="row-sec"><div class="row-head"><h3 class="row-title">${esc(title)}</h3><span class="row-count">${filtered.length.toLocaleString()}</span></div>${hint}<div class="card-grid">`,
      parts:cardHtml,
      post:`</div></section>${filtered.length>cap?`<div class="morenote">Showing first ${cap} of ${filtered.length.toLocaleString()} items — ${hasQ?'type more letters':'use search or categories'} to narrow down.</div>`:''}`,
      host:'.card-grid',head:headCards,last:cardHtml.map((_,i)=>first+i),until:first+LIST_HEAD.fill*headCards-1,after:hasQ?LIST_HEAD.typing:0,chunk:12 // search results: the rest waits for a quiet moment, the next key replaces the list
    });
  }
  if(heroPicks.length){drawHero();startHeroRotation()}
}

function setPlayPauseLabel(paused){
  const btn=$('#playPauseBtn');
  if(!btn)return;
  btn.textContent=paused?'Play':'Pause';
  btn.dataset.state=paused?'paused':'playing';
}
function render(){
  const prevFocusDesc=captureTvFocusDescriptor();
  clearInterval(heroTimer);
  const v=$('#v');
  document.body.classList.toggle('no-media',!cur);
  const favOn=Boolean(cur&&isFav(cur));
  $('#favCur').textContent=favOn?'Favorited':'Favorite';
  $('#favCur').classList.toggle('pri',favOn);
  $('#playPauseBtn').hidden=!cur;
  if(cur)setPlayPauseLabel(Boolean(v&&v.paused));
  $('#seekBackBtn').hidden=!cur;
  $('#seekFwdBtn').hidden=!cur;
  $('#subBtn').hidden=!cur;
  updateSubBtnLabel();
  $('#restartBtn').hidden=!cur?.isVod;
  $('#openSeriesCurBtn').hidden=cur?.kind!=='episode';
  syncNextEpisodeButtons();
  $('#closePlayerBtn').hidden=!cur;

  const rawQ=$('#q').value;
  const qp=parseQuery(rawQ);
  const hasQ=qp.tokens.length>0;

  // A new view (section, category, series, search on/off) fades its content in; a refresh of the same view stays still.
  const viewKey=`${sec}|${activeSeries?activeSeries.id:''}|${activeSeason}|${groupBySec[sec]||''}|${hasQ?1:0}`;
  viewIsNew=Boolean(lastViewKey)&&viewKey!==lastViewKey;
  if(viewIsNew)enterView($('#list'));
  lastViewKey=viewKey;

  const seenSeries=new Set();
  const hydratedHist=historyList.map(hydrateHistoryItem).filter(Boolean).filter(h=>{
    if(h.kind!=='episode')return true;
    const key=h.seriesKey||h.seriesId||h.seriesName;
    if(!key)return true;
    if(seenSeries.has(key))return false;
    seenSeries.add(key);
    return true;
  });
  const liveMatches=hasQ?filterAndRankItems(catalog.live,qp,false):catalog.live;
  const vodMatches=hasQ?filterAndRankItems(catalog.vod,qp,false):catalog.vod;
  const seriesMatches=hasQ?filterAndRankItems(catalog.series,qp,true):catalog.series;
  const histMatches=hasQ?filterAndRankItems(hydratedHist,qp,false):hydratedHist;

  setText($('#cnt-live'),fmtCount(liveMatches.length));
  setText($('#cnt-vod'),fmtCount(vodMatches.length));
  setText($('#cnt-series'),fmtCount(seriesMatches.length));
  setText($('#cnt-history'),fmtCount(histMatches.length));
  document.querySelectorAll('#sections .sec').forEach(b=>b.classList.toggle('on',b.dataset.sec===sec));

  // History tab
  if(sec==='history'){
    // While a search is active the chips count that search's matches (empty ones are dimmed, not removed).
    const inProgAll=histMatches.filter(h=>{const p=getProg(h);return h.isVod&&p&&!p.completed&&p.pos>=5});
    $('#seriesNav').hidden=true;
    setHtml($('#seriesNav'),'');
    const hGrp=groupBySec.history||'All';
    const hChips=[
      ['All',histMatches.length],
      ['In Progress',inProgAll.length],
      ['Channels',histMatches.filter(h=>h.kind==='live').length],
      ['Movies',histMatches.filter(h=>h.kind==='vod').length],
      ['Series',histMatches.filter(h=>h.kind==='episode').length]
    ];
    const clearBtn=hydratedHist.length?'<button class="g danger" id="clearHistBtn" type="button"><svg class="ic" viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v5M14 11v5"/></svg>Clear All</button>':'';
    setHtml($('#groups'),hChips.map(([g,n])=>UI.chip(`data-g="${esc(g)}"`,g,n,{on:g===hGrp,zero:hasQ&&!n})).join('')+clearBtn);

    const filteredHist=histMatches.filter(h=>{
      if(hGrp==='In Progress'){const p=getProg(h);return h.isVod&&p&&!p.completed&&p.pos>=5}
      if(hGrp==='Channels')return h.kind==='live';
      if(hGrp==='Movies')return h.kind==='vod';
      if(hGrp==='Series')return h.kind==='episode';
      return true;
    });
    shownItems=filteredHist.slice(0,500);
    const prevHeroIds=heroPicks.map(p=>p.id).join();
    heroPicks=[];
    const useHero=!hasQ&&!cur&&shownItems.length>0&&!document.body.classList.contains('search-kbd-open');
    if(useHero){
      heroPicks=shownItems.slice(0,5);
      if(heroPicks.map(p=>p.id).join()!==prevHeroIds)heroSlide=0;
      heroSlide=Math.min(heroSlide,heroPicks.length-1);
    }
    if(!shownItems.length){
      paintList(hasQ
        ?UI.state({icon:'search',title:`No history matches for “${rawQ.trim()}”`,text:'Try a different word, or search the other sections.'})
        :UI.state({icon:'history',title:'Your watch history is empty',text:'Play any channel, movie, or episode and it will appear here with your saved timestamp.',actions:['<button class="pill pri" type="button" data-jump="vod">Browse movies</button>']}));
      restoreTvFocusDescriptor(prevFocusDesc);
      return;
    }
    paintList((useHero?'<div class="hero-banner" id="heroBanner"></div>':UI.correctedHint(histMatches))+shownItems.map((it,idx)=>{
      const p=it.isVod?getProg(it):null;
      const isPoster=it.kind==='vod'||(it.kind==='episode'&&Boolean(it.logo));
      const badge=it.kind==='live'?'TV':(it.kind==='vod'?'MOV':'EP');
      const dispTitle=itemTitle(it);
      const kindLbl=it.kind==='live'?'Channel':(it.kind==='vod'?'Movie':'Series');
      const pBadge=renderProgBadge(p);
      const ago=fmtAgo(it.watchedAt);
      const isOn=cur&&(cur.id===it.id||(cur.url&&cur.url===it.url));
      return `<div class="ch ${isPoster?'poster':''} ${isOn?'on':''}" data-idx="${idx}" data-item-id="${esc(it.id)}" role="button" tabindex="0">
        ${renderThumb(it,badge,p)}
        <div class="tx" dir="${UI.dir(dispTitle)}"><b>${esc(dispTitle)}</b><span class="gr">${pBadge?pBadge+' · ':''}${esc([kindLbl,ago].filter(Boolean).join(' · '))}</span></div>
        ${favButton(it,`data-star-idx="${idx}" aria-label="Toggle favorite"`)}
        <button class="del-h" data-del-hist="${esc(it.id)}" title="Remove from history" aria-label="Remove from history">${UI.ico('close')}</button></div>`;
    }).join(''));
    if(heroPicks.length){drawHero();startHeroRotation()}
    restoreTvFocusDescriptor(prevFocusDesc);
    return;
  }

  // Inside an open Series -> show Back bar + Resume button + Seasons + Episodes
  if(sec==='series'&&activeSeries){
    const s=activeSeries;
    const sl=seriesLast[s.id]||null;
    const subParts=[s.group,s.genre,s.year,s.rating?`★ ${s.rating}`:''].filter(Boolean).join(' · ');
    const resumeEp=sl&&Array.isArray(s.episodes)?s.episodes.find(e=>e.id===sl.epId):null;
    const resumeLbl=resumeEp?`Resume ${resumeEp.name.split(' · ')[0]}${!sl.completed&&sl.pos>=5?' · '+fmtTime(sl.pos):''}`:'';
    const sTitle=dispName(s);
    $('#seriesNav').hidden=false;
    setHtml($('#seriesNav'),`<button class="back" id="backSeries" type="button" aria-label="Back to series">${UI.ico('back')}<span>Series</span></button>
      ${renderThumb(s,'SER',null)}
      <div class="stitle" dir="${UI.dir(sTitle)}" title="${esc(s.plot||sTitle)}">${esc(sTitle)}<span class="smeta">${esc(subParts||'Select an episode')}</span></div>
      ${resumeEp?`<button class="back pri" id="resumeSeriesBtn" type="button">${UI.ico('play')}${esc(resumeLbl)}</button>`:''}
      ${favButton(s,'data-fav-series="1" title="Favorite series" aria-label="Favorite series"')}`);

    if(seriesLoading){
      setHtml($('#groups'),'');
      paintList(UI.skeleton('list','Loading seasons & episodes…'));
      restoreTvFocusDescriptor(prevFocusDesc);
      return;
    }
    if(!Array.isArray(s.episodes)){
      setHtml($('#groups'),'');
      const msg=s.episodesError||'Reconnect with Xtream login to load episodes for this series.';
      paintList(UI.state({icon:'alert',tone:'error',title:'Couldn’t load the episodes',text:msg,actions:['<button class="pill pri" type="button" data-open-xt="1">Reconnect Xtream</button>']}));
      restoreTvFocusDescriptor(prevFocusDesc);
      return;
    }
    const eps=s.episodes;
    const countEps=hasQ?filterAndRankItems(eps,qp,false):eps;
    const sCounts=new Map(),sAll=new Set();
    eps.forEach(e=>sAll.add(e.season));
    countEps.forEach(e=>sCounts.set(e.season,(sCounts.get(e.season)||0)+1));
    const seasonChips=[['All Seasons',countEps.length],...[...sAll].map(sn=>[sn,sCounts.get(sn)||0])];
    if(activeSeason!=='All Seasons'&&!sAll.has(activeSeason))activeSeason='All Seasons';
    setHtml($('#groups'),seasonChips.map(([sn,n])=>UI.chip(`data-sn="${esc(sn)}"`,sn,n,{on:sn===activeSeason,zero:hasQ&&!n})).join(''));

    const seasonEps=eps.filter(e=>activeSeason==='All Seasons'||e.season===activeSeason);
    const filteredEps=hasQ?filterAndRankItems(seasonEps,qp,false):seasonEps;
    shownItems=filteredEps.slice(0,500);
    paintList(shownItems.length?UI.correctedHint(filteredEps)+shownItems.map((e,idx)=>{
      const epProg=getProg(e);
      const pBadge=renderProgBadge(epProg);
      const meta=[e.season,e.duration,e.ext?e.ext.toUpperCase():''].filter(Boolean).join(' · ');
      return `<div class="ch ep ${cur&&cur.id===e.id?'on':''}" data-idx="${idx}" data-item-id="${esc(e.id)}" role="button" tabindex="0">
        ${renderThumb(e,'EP',epProg,`<span class="ep-no">${esc(e.epNum||idx+1)}</span>`)}
        <div class="tx" dir="${UI.dir(e.name)}"><b>${esc(e.name)}</b><span class="gr">${pBadge?pBadge+' · ':''}${esc(meta)}</span></div>
        ${favButton(e,`data-star-idx="${idx}" aria-label="Toggle favorite"`)}</div>`;
    }).join('')
      :(hasQ?UI.state({icon:'search',title:`No episodes match “${rawQ.trim()}”`,text:`Nothing in “${dispName(s)}” matches your search.`,actions:[`<button class="pill" type="button" id="searchAllSeriesBtn">Search all Series (${seriesMatches.length})</button>`]})
      :UI.state({icon:'series',title:'No episodes found for this series.',text:'Check back later or sync your playlist again.'})));
    restoreTvFocusDescriptor(prevFocusDesc);
    return;
  }

  $('#seriesNav').hidden=true;
  setHtml($('#seriesNav'),'');
  const poolAll=catalog[sec]||[];
  const view=Core.Library.sectionView(poolAll); // cached per catalog array: favourites, continue watching and categories without rescanning every title on each render
  const curGroup=groupBySec[sec]||'All';
  const secIdx=catalogGroupIndex[sec]||{gs:{},pinned:[],sorted:[]};
  const gs=secIdx.gs;
  const validSpecial=['All','Favorites','Continue'];
  if(!validSpecial.includes(curGroup)&&!gs[curGroup])groupBySec[sec]='All';
  const activeGrp=groupBySec[sec];
  const continueCount=view.continueCount(sec,watchProg,seriesLast);
  const pinnedGroups=secIdx.pinned||[];
  const groupItems=[
    ...pinnedGroups,
    ['All',poolAll.length],
    ...(continueCount>0?[['Continue',continueCount]]:[]),
    ['Favorites',view.favoriteCount(fav)],
    ...(secIdx.sorted||[])
  ];
  if(activeGrp==='Continue'&&!continueCount)groupBySec[sec]=pinnedGroups[0]?.[0]||'All';
  const effGrp=groupBySec[sec];
  const secMatched=sec==='live'?liveMatches:(sec==='vod'?vodMatches:seriesMatches);
  const isContinue=it=>{
    if(sec==='vod'){const p=getProg(it);return Boolean(p&&!p.completed&&p.pos>=5)}
    return sec==='series'&&Boolean(seriesLast[it.id]);
  };
  // While a search is active the chips count that search's matches (empty ones are dimmed, not removed) instead of the section totals.
  const qGroups=new Map();
  let qFav=0,qCont=0;
  if(hasQ)for(const it of secMatched){
    const g=it.group||'Other';
    qGroups.set(g,(qGroups.get(g)||0)+1);
    if(isFav(it))qFav++;
    if(isContinue(it))qCont++;
  }
  const chipCount=(g,total)=>!hasQ?total:(g==='All'?secMatched.length:(g==='Favorites'?qFav:(g==='Continue'?qCont:(qGroups.get(g)||0))));
  paintChips(groupItems.map(([g,total])=>{
    const n=chipCount(g,total);
    return{attr:`data-g="${esc(g)}"`,label:g,count:n,on:g===effGrp,zero:hasQ&&!n};
  }));

  // Without a query the list is read from the cached lookups (catalog order); with one it keeps the rank order of the matches.
  const filtered=hasQ?secMatched.filter(it=>{
    if(effGrp==='All')return true;
    if(effGrp==='Favorites')return isFav(it);
    if(effGrp==='Continue')return isContinue(it);
    return it.group===effGrp;
  }):effGrp==='All'?secMatched:effGrp==='Favorites'?view.favoriteItems(fav):effGrp==='Continue'?view.continueItems(sec,watchProg,seriesLast):view.byGroup(effGrp);
  shownItems=filtered.slice(0,500);

  if(!shownItems.length){
    const label=sec==='live'?'channels':(sec==='vod'?'movies':'series');
    if(loading&&!poolAll.length){
      paintList(UI.skeleton(sec==='live'?'live':'home',`Loading ${label}…`));
      restoreTvFocusDescriptor(prevFocusDesc);
      return;
    }
    const icon=sec==='live'?'live':(sec==='vod'?'film':'series');
    let st;
    if(hasQ){
      const jumps=[];
      if(sec!=='live'&&liveMatches.length)jumps.push(`<button class="pill" type="button" data-jump="live">Channels (${liveMatches.length})</button>`);
      if(sec!=='vod'&&vodMatches.length)jumps.push(`<button class="pill" type="button" data-jump="vod">Movies (${vodMatches.length})</button>`);
      if(sec!=='series'&&seriesMatches.length)jumps.push(`<button class="pill" type="button" data-jump="series">Series (${seriesMatches.length})</button>`);
      if(histMatches.length)jumps.push(`<button class="pill" type="button" data-jump="history">History (${histMatches.length})</button>`);
      st={icon:'search',title:`No ${label} to show for “${rawQ.trim()}”`,text:jumps.length?'Matches in other tabs:':'Check the spelling or try a shorter search.',actions:jumps};
      if(!jumps.length&&effGrp!=='All'&&secMatched.length)st={...st,text:`${secMatched.length} match${secMatched.length===1?'':'es'} in other categories.`,actions:['<button class="pill pri" type="button" data-reset-grp="1">Show all categories</button>']};
    }else if(!catalog.live.length&&!catalog.vod.length&&!catalog.series.length){
      st={art:'streams',title:'Welcome to Streamline',text:'Add your IPTV provider or an M3U playlist to start watching live TV, movies and series.',actions:['<button class="pill pri" type="button" data-open-xt="1">Add playlist</button>']};
    }else if(!poolAll.length){
      st={icon,title:`No ${label} to show`,text:'Sync your playlist again to refresh the list from your provider.',actions:['<button class="pill pri" type="button" data-open-xt="1">Sync Channels, Movies &amp; Series</button>']};
    }else if(effGrp==='Favorites'){
      st={icon:'heart',title:'No favorites yet',text:'Tap the heart on any title to keep it here.'};
    }else st={icon,title:`No ${label} to show`,text:'This category is empty.'};
    paintList(UI.state(st));
    restoreTvFocusDescriptor(prevFocusDesc);
    return;
  }

  const badgeFallback=sec==='live'?'TV':(sec==='vod'?'MOV':'SER');
  const isSearchKbd=document.body.classList.contains('search-kbd-open');
  if(!cur||isSearchKbd){
    renderCardsView({filtered,effGrp,hasQ,rawQ,isSearchKbd,gs,secIdx,hint:UI.correctedHint(secMatched)});
    restoreTvFocusDescriptor(prevFocusDesc);
    return;
  }
  const isPoster=sec==='vod'||sec==='series';
  const restItems=filtered.slice(0,500);
  shownItems=restItems;

  const onRows=[]; // the rows of the open title
  const rowParts=restItems.map((it,idx)=>{
    const prog=sec==='vod'?getProg(it):(sec==='series'?seriesLast[it.id]:null);
    let leadTag='';
    if(sec==='vod'&&prog)leadTag=renderProgBadge(prog);
    else if(sec==='series'&&prog){
      const epShort=String(prog.name||'').split(' · ')[0];
      leadTag=prog.completed?`<span class="done-tag">✓ ${esc(epShort)}</span>`:`<span class="res-tag">${UI.ico('play')}${esc(epShort)}${prog.pos>=5?' ('+fmtTime(prog.pos)+')':''}</span>`;
    }
    const metaParts=[it.group];
    if(it.rating)metaParts.push(`★ ${it.rating}`);
    if(it.year)metaParts.push(it.year);
    if(sec==='vod'&&it.ext)metaParts.push(it.ext.toUpperCase());
    if(sec==='series'&&Array.isArray(it.episodes))metaParts.push(`${it.episodes.length} eps`);
    const isOn=cur&&(cur.id===it.id||(cur.url&&cur.url===it.url));
    if(isOn)onRows.push(idx);
    // In place, the open title's class is not part of the markup: zapping from one title to the next leaves the list as it is (markPlaying)
    return `<div class="ch ${isPoster?'poster':''} ${isOn&&!PLAY_IN_PLACE.on?'on':''}" data-idx="${idx}" data-item-id="${esc(it.id)}" role="button" tabindex="0">
      ${renderThumb(it,badgeFallback,prog)}
      <div class="tx" dir="${UI.dir(dispName(it))}"><b>${esc(dispName(it))}</b><span class="gr">${leadTag?leadTag+' · ':''}${esc(metaParts.filter(Boolean).join(' · '))}</span></div>
      ${favButton(it,`data-star-idx="${idx}" aria-label="Toggle favorite"`)}</div>`;
  });
  const last=rowParts.map((_,i)=>i);
  if(filtered.length>500){rowParts.push(`<div class="morenote">Showing first 500 of ${filtered.length.toLocaleString()} items — use search or categories to narrow down.</div>`);last.push(restItems.length)}
  paintChunked({pre:UI.correctedHint(secMatched),parts:rowParts,head:Math.max(LIST_HEAD.rows,(onRows[onRows.length-1]??-1)+1),last,until:LIST_HEAD.fill*LIST_HEAD.rows-1,rows:false,chunk:12}); // the open title's rows are always written
  if(PLAY_IN_PLACE.on)markPlaying(onRows);
  restoreTvFocusDescriptor(prevFocusDesc);
}

let lastTickTs=0,seekBurstDelta=0,seekBurstCount=0,seekBurstTarget=null,seekHudTimer=null,lastSeekAt=0;
// Every play() and closePlayer() starts a new generation. Engine events, supervisor timers and library loads that belong
// to an older one compare against it and drop out, so zapping A→B→C always ends with exactly C playing.
let playGen=0,watchSaveTimer=0,lastFailureRetryable=false;
const WATCH_SAVE_MS=1500;
/** Progress is kept in memory on every tick but written to localStorage lazily: three JSON writes per held seek key cost real time on a TV. */
function scheduleWatchSave(){
  if(!watchSaveTimer)watchSaveTimer=setTimeout(flushWatchSave,WATCH_SAVE_MS);
}
function persistWatchNow(){
  clearTimeout(watchSaveTimer);watchSaveTimer=0;
  persistWatchState();
}
function flushWatchSave(){
  if(watchSaveTimer)persistWatchNow();
}
function showSeekHud(txt){
  const hud=$('#seekHud');
  hud.textContent=txt;
  hud.classList.add('show');
  clearTimeout(seekHudTimer);
  seekHudTimer=setTimeout(()=>{hud.classList.remove('show');seekBurstDelta=0;seekBurstCount=0;seekBurstTarget=null},950);
}
function seekBy(delta,accelerate=false){
  const v=$('#v');
  if(!cur)return;
  const now=Date.now();
  const isBurst=seekBurstTarget!==null&&(now-lastSeekAt)<750;
  const sameDir=isBurst&&Math.sign(seekBurstDelta)===Math.sign(delta);
  seekBurstCount=sameDir?seekBurstCount+1:1;
  let stepSec=delta;
  if(accelerate&&seekBurstCount>3){
    const sign=Math.sign(delta);
    stepSec=sign*(seekBurstCount>12?60:(seekBurstCount>7?30:20));
  }
  const basePos=isBurst?seekBurstTarget:(Number(v.currentTime)||0);
  seekBurstDelta=(sameDir?seekBurstDelta:0)+stepSec;
  lastSeekAt=now;
  let maxPos=Infinity;
  if(Number.isFinite(v.duration)&&v.duration>0){
    maxPos=v.duration;
  }else if(v.seekable&&v.seekable.length>0){
    const end=v.seekable.end(v.seekable.length-1);
    if(Number.isFinite(end)&&end>0)maxPos=end;
  }
  let nextPos=Math.max(0,basePos+stepSec);
  if(Number.isFinite(maxPos))nextPos=Math.min(Math.max(0,maxPos-0.25),nextPos);
  seekBurstTarget=nextPos;
  resumeApplied=true;
  try{v.currentTime=nextPos}catch{}
  updatePlaybackProgress(true);
  updateFsCtrlUI();
  const sign=seekBurstDelta>=0?'+':'';
  const durTxt=Number.isFinite(v.duration)&&v.duration>0?` / ${fmtTime(v.duration)}`:'';
  showSeekHud(`${sign}${seekBurstDelta}s · ${fmtTime(nextPos)}${durTxt}`);
}
/** Jumps to an absolute position (touch scrubbing); marks the resume position as handled so it cannot override the user. */
function seekTo(seconds){
  const v=$('#v');
  if(!cur||!Number.isFinite(seconds))return;
  const max=Number.isFinite(v.duration)&&v.duration>0?v.duration-0.25:Infinity;
  resumeApplied=true;
  try{v.currentTime=Math.max(0,Math.min(max,seconds))}catch{}
  updatePlaybackProgress(true);
  updateFsCtrlUI();
}
function adjustVolume(delta){
  const v=$('#v');
  const curVol=v.muted&&delta>0?0:(Number.isFinite(v.volume)?v.volume:1);
  const nextVol=Math.round(Math.max(0,Math.min(1,curVol+delta))*100)/100;
  v.volume=nextVol;
  if(nextVol>0&&v.muted)v.muted=false;
  store.set('vol',nextVol);
  const pct=Math.round(nextVol*100);
  showSeekHud(`Volume: ${pct}%`);
}
function applyResumeIfNeeded(){
  const v=$('#v');
  if(resumeApplied||!cur?.isVod||resumeTarget<=0)return;
  if(!Number.isFinite(v.duration)||v.duration<=0)return;
  const target=resumeTarget<v.duration-5?resumeTarget:Math.max(0,v.duration-10);
  resumeApplied=true;
  if(target>=2){
    try{
      v.currentTime=target;
      logApp('INFO',`Resumed "${cur.name}" at ${fmtTime(target)} / ${fmtTime(v.duration)}`);
    }catch{}
  }
}
function updatePlaybackProgress(force=false){
  const v=$('#v');
  if(!cur?.isVod)return;
  const now=Date.now();
  if(!force&&now-lastTickTs<1000)return;
  lastTickTs=now;
  if(!resumeApplied&&v.currentTime<3)return;
  const pos=v.currentTime;
  if(!Number.isFinite(pos)||pos<3)return;
  const prev=watchProg[cur.id];
  const dur=Number.isFinite(v.duration)&&v.duration>0?v.duration:(prev?.dur||0);
  const completed=dur>30&&(pos>=dur-20||pos/dur>=0.96);
  const pct=completed?100:(dur>0?Math.min(99,Math.max(1,Math.round((pos/dur)*100))):8);
  const entry={pos:completed?0:Math.floor(pos),dur:Math.floor(dur),pct,completed,updatedAt:now};
  watchProg[cur.id]=entry;
  if(cur.kind==='episode'&&cur.seriesKey){
    seriesLast[cur.seriesKey]={epId:cur.id,name:cur.name,season:cur.season||'',...entry};
  }
  if(historyList[0]?.id===cur.id)historyList[0].watchedAt=now;
  const activeRowBar=document.querySelector('.ch.on .pbar > span');
  if(activeRowBar)activeRowBar.style.width=`${pct}%`;
  if(force)scheduleWatchSave();
  else if(now-lastProgSaveTs>=4000){
    lastProgSaveTs=now;
    persistWatchState();
  }
}
function onPlaybackEnded(){
  if(!cur?.isVod)return;
  const v=$('#v');
  const dur=Number.isFinite(v.duration)&&v.duration>0?Math.floor(v.duration):(watchProg[cur.id]?.dur||0);
  const doneEntry={pos:0,dur,pct:100,completed:true,updatedAt:Date.now()};
  watchProg[cur.id]=doneEntry;
  if(cur.kind==='episode'&&cur.seriesKey){
    seriesLast[cur.seriesKey]={epId:cur.id,name:cur.name,season:cur.season||'',...doneEntry};
  }
  persistWatchNow();
  const nextEpisode=nextEpisodeOf(cur);
  if(nextEpisode){
    // play() re-renders the list itself, so the "watched" refresh is not done twice.
    logApp('INFO',`Auto-advancing to next episode "${nextEpisode.name}"`);
    play(nextEpisode);
  }else render();
}

function clearLoadingMsg(){
  if(!isStreamLoading)return;
  isStreamLoading=false;
  clearTimeout(startTimer);
  setStageStatus('ready');
}
// The stage message doubles as the player status line. UI layers (e.g. the mobile controls) follow it through "player:status".
function setStageStatus(state,text='',extra={}){
  const msg=$('#msg');
  msg.dataset.state=state;
  msg.textContent=text;
  Events.emit('player:status',{state,text,...extra});
}
/** Releases the active engine completely: hls.js / mpegts.js instances, their MediaSource and loaders. Each step is isolated, so one failing call cannot leave the rest attached. */
function teardown(){
  const h=hls,m=mp;
  hls=mp=null; // detach first: a late callback from the old engine finds nothing to act on
  if(h){
    try{h.stopLoad()}catch{}
    try{h.detachMedia()}catch{}
    try{h.destroy()}catch{}
  }
  if(m){
    try{m.unload()}catch{}
    try{m.detachMediaElement()}catch{}
    try{m.destroy()}catch{}
  }
}
/** Empties the media element: stops decoding and network, drops the source (and its blob URL). */
function releaseVideo(){
  const v=$('#v');
  try{v.pause();v.removeAttribute('src');v.load()}catch{}
}
function stopSupervisor(){clearTimeout(startTimer);clearTimeout(stallTimer);startTimer=stallTimer=0}
/** Where a title that failed was: a movie or an episode carries on from here (not from the start, not from a place saved seconds ago), a channel just reconnects. */
function stoppedAt(c){
  if(!c.isVod)return 0;
  if(!resumeApplied)return resumeTarget; // the saved place was never reached: it is still where to go
  const t=Number($('#v').currentTime);
  return Number.isFinite(t)?t:0;
}
const reconnectText=attempt=>`Connection lost. Reconnecting (attempt ${attempt} of ${RECONNECT.attempts})…`;
function cancelReconnect(){clearTimeout(reconnectTimer);clearTimeout(healthyTimer);reconnectTimer=healthyTimer=0}
/** Asks for the stream again in RECONNECT.delayMs, carrying on at `at`. False when no attempt is left or the device is offline (the card and "net:online" handle that). */
function scheduleReconnect(c,at){
  if(reconnects>=RECONNECT.attempts||!navigator.onLine)return false;
  const attempt=++reconnects,gen=playGen;
  logApp('WARN',`Stream lost: reconnecting to "${c.name}" in ${RECONNECT.delayMs/1000} s (attempt ${attempt} of ${RECONNECT.attempts})`,playFailures.join(' | '));
  setStageStatus('loading',reconnectText(attempt),{reconnecting:true,attempt,attempts:RECONNECT.attempts});
  reconnectTimer=setTimeout(()=>{
    reconnectTimer=0;
    if(cur===c&&gen===playGen)play(c,{reconnect:true,resumeAt:at}); // closed or zapped away meanwhile: nothing to ask for
  },RECONNECT.delayMs);
  return true;
}
/** Ends playback: asks for the stream again (scheduleReconnect), or shows the error card once every step failed, the stream never started, stalled, or the media element died mid-play. */
function failPlayback(c,reason,gen=playGen){
  if(cur!==c||gen!==playGen||reconnectTimer)return; // a reconnect is already on its way: late signals of the dead stream are not a new failure
  if(reason){
    playFailures.push(String(reason));
    logApp('WARN',`Playback failed for "${c.name}"`,reason);
  }
  stopSupervisor();
  isStreamLoading=false;
  activeStep=-1;failStep=null;
  const at=stoppedAt(c); // read before the element is emptied
  updatePlaybackProgress(true);
  teardown();
  releaseVideo(); // a dead stream must not keep a connection or decoder open behind the error card or while it waits to reconnect
  const failure=playFailure(c);
  lastFailureRetryable=failure.retryable;
  if(failure.retryable&&failure.auto!==false&&scheduleReconnect(c,at))return;
  logApp('ERROR',`Could not play "${c.name}"`,playFailures.join(' | '));
  setStageStatus('error',reconnects?`Tried ${reconnects} time${reconnects>1?'s':''} to reconnect. ${failure.text}`:failure.text,{retryable:failure.retryable});
}
/** hls.js can usually carry on after a decoder hiccup: give it a couple of tries before the step is abandoned. */
function recoverMedia(){
  if(!hls||mediaRecoveries>=SUPERVISOR.mediaRecoveries)return false;
  mediaRecoveries++;
  logApp('WARN',`Media error, recovering (${mediaRecoveries}/${SUPERVISOR.mediaRecoveries})`,cur?.name||'');
  try{hls.recoverMediaError()}catch{return false}
  return true;
}
const PROGRESSIVE_URL=/\.(mp4|mkv|webm|mov|m4v|avi)(\?|$)/i;
let playFailures=[];
// Containers some engines cannot open at all; canPlayType() answers "" for those (e.g. MKV in a browser built without Matroska).
const CONTAINER_MIME={mkv:'video/x-matroska',avi:'video/x-msvideo'};
function unsupportedContainer(url){
  const ext=(/\.([a-z0-9]{2,4})(?:\?|$)/i.exec(String(url||''))||[])[1]?.toLowerCase();
  const mime=CONTAINER_MIME[ext];
  return mime&&!$('#v').canPlayType(mime)?ext.toUpperCase():'';
}
/** Final "could not play" status: a missing container is final (no retry); otherwise explain the HTTP error a loader saw, or the lack of a connection.
 *  `auto:false` marks a failure that asking again at once cannot fix (the stream is gone, the server asks for patience): the viewer may retry, the app does not. */
function playFailure(item){
  const container=unsupportedContainer(item.url);
  if(container)return{retryable:false,text:`This device can't play ${container} files, so this title can't be played here. Try it on another device.`};
  if(!navigator.onLine)return{retryable:true,text:"You're offline. Playback will resume as soon as the connection is back."};
  const http=playFailures.map(r=>Number(/HTTP (\d{3})/.exec(r)?.[1])).find(code=>code>=400);
  if(http===401||http===403)return{retryable:true,text:`The server refused this stream (HTTP ${http}). The account may be blocked or expired, or its connection limit is reached because another device is streaming.`};
  if(http===404)return{retryable:true,auto:false,text:'The server no longer has this stream (HTTP 404). It may have been removed or renamed; refresh the playlist.'};
  if(http===429)return{retryable:true,auto:false,text:'The server is limiting requests (HTTP 429). Wait a minute, then try again.'};
  if(http>=500)return{retryable:true,text:`The streaming server had a problem (HTTP ${http}). Try again in a moment.`};
  if(!http&&playFailures.some(r=>/timed out|stalled/i.test(r)))return{retryable:true,text:"The stream stopped responding. It may be offline, or your account's connection limit was reached. Try again in a moment."};
  return{retryable:true,text:`Could not play this stream${http?` (server replied ${http})`:''}. It may be offline, max connections reached, or format unsupported. Check Logs for details.`};
}
function modesForUrl(u,isVod=false){
  if(/\.m3u8(\?|$)/i.test(u))return['hls','native','ts'];
  // A movie file is never an HLS playlist, so hls.js would only download the movie for nothing.
  if(PROGRESSIVE_URL.test(u))return['native','ts'];
  return isVod?['native','ts','hls']:['ts','hls','native'];
}
const PROXY_ADDRESS_HELP='The proxy address must look like http://192.168.1.100:8787: the PC that runs server.js, with its port.';
/** What the "TV Companion Proxy" field holds, as {base} (/proxy is appended to it; '' means connect directly) or {error}. A missing
 *  http:// is added (a remote has to type 192.168.1.100:8787), and a pasted /proxy tail, a query, a fragment and trailing slashes go. */
function normalizeProxyAddress(raw){
  let text=typeof raw==='string'?raw.trim():'';
  if(!text)return{base:''};
  if(text.length>2048||/\s/.test(text))return{error:PROXY_ADDRESS_HELP};
  if(!/^[a-z][a-z0-9+.-]*:\/\//i.test(text))text='http://'+text;
  let url;
  try{url=new URL(text)}catch{return{error:PROXY_ADDRESS_HELP}}
  if(!/^https?:$/.test(url.protocol)||!url.hostname||url.username||url.password)return{error:PROXY_ADDRESS_HELP};
  return{base:url.origin+url.pathname.replace(/\/+$/,'').replace(/\/proxy$/i,'')};
}
/** The proxy address in use ('' = none): the saved value, type-checked and parsed again, so a damaged one is never used. */
function customProxyBase(){
  return normalizeProxyAddress(store.get('proxyUrl','','urlOrEmpty')).base||'';
}
/** A request that fails outright while a proxy address is set is most often the proxy: not running, or started without
 *  --allow-cross-site (the browser hides its 403 from the page). Say so instead of a bare "Failed to fetch". */
function proxyFailure(err){
  const base=customProxyBase();
  if(!base||isAbort(err)||err?.message!=='Failed to fetch'||!navigator.onLine)return err;
  return Object.assign(new Error(`Could not reach the proxy at ${base}. On that PC the server must be running and started with --allow-cross-site (node server.js --allow-cross-site). Clear the proxy address to connect directly.`),{code:'E_PROXY'});
}
function buildProxyUrl(targetUrl,ua=''){
  const customProxy=customProxyBase();
  if(customProxy)return`${customProxy}/proxy?url=${encodeURIComponent(targetUrl)}${ua?'&ua='+encodeURIComponent(ua):''}`;
  if(proxy)return`/proxy?url=${encodeURIComponent(targetUrl)}${ua?'&ua='+encodeURIComponent(ua):''}`;
  return targetUrl;
}
function hasProxyActive(){
  return Boolean(proxy||customProxyBase());
}
function buildPlayPlan(c){
  const plan=modesForUrl(c.url,c.isVod).map(m=>({url:c.url,m}));
  if(c.altUrl&&c.altUrl!==c.url){
    for(const m of modesForUrl(c.altUrl,c.isVod))plan.push({url:c.altUrl,m});
  }
  return plan;
}
function play(c,opts={}){
  const item=c?.url?c:hydrateHistoryItem(c);
  if(!item?.url)return;
  const gen=++playGen;
  if(!opts.reconnect){cancelReconnect();reconnects=0} // somebody asked for this title: its attempts start over
  const wasIdle=!cur;
  const isSameItem=cur&&cur.id===item.id;
  if(cur&&!isSameItem){updatePlaybackProgress(true);clearSubtitles(true)}
  // The previous stream stops now, not when the new engine (which may first have to load its library) is ready.
  teardown();
  if(!wasIdle)releaseVideo();
  cur=item;
  if(item.kind==='episode')ensureSeriesEpisodes(Core.Catalog.seriesOfEpisode(catalog.series,item));
  if(wasIdle)pushTvBackHistory('player');
  if(opts.fromStart&&item.isVod){
    delete watchProg[item.id];
    if(item.kind==='episode'&&item.seriesKey&&seriesLast[item.seriesKey]?.epId===item.id){
      seriesLast[item.seriesKey]={...seriesLast[item.seriesKey],pos:0,pct:0,completed:false};
    }
  }
  const saved=item.isVod&&!opts.fromStart?getProg(item):null;
  const carryOn=item.isVod&&opts.reconnect&&Number(opts.resumeAt)>=2?Number(opts.resumeAt):0; // a reconnect resumes exactly where the stream stopped
  resumeTarget=carryOn||(saved&&!saved.completed&&saved.pos>=5?saved.pos:0);
  resumeApplied=resumeTarget<=0;
  seekBurstDelta=0;seekBurstTarget=null;
  recordHistory(item);

  $('#title').textContent=itemTitle(item);
  $('#sub').textContent=(resumeTarget>0?`Resuming from ${fmtTime(resumeTarget)} · `:'')+(item.group||'');
  isStreamLoading=true;
  playFailures=[];
  if(opts.reconnect)setStageStatus('loading',reconnectText(reconnects),{reconnecting:true,attempt:reconnects,attempts:RECONNECT.attempts});
  else setStageStatus('loading',resumeTarget>0?`Resuming from ${fmtTime(resumeTarget)}…`:'Loading…');
  render();
  if(!opts.reconnect)Events.emit('player:open',item); // a reconnect is the same open title: a docked player must not pop open, the overlay keeps its state
  const plan=buildPlayPlan(item);
  logApp('INFO',`${opts.reconnect?'Reconnecting to':'Playing'} "${item.name}"${resumeTarget>0?' (resume @ '+fmtTime(resumeTarget)+')':''}`,plan[0]?`mode=${plan[0].m}, url=${plan[0].url}`:'');
  stopSupervisor();
  mediaRecoveries=0;
  startTimer=setTimeout(()=>{if(gen===playGen&&isStreamLoading)failPlayback(item,'Timed out waiting for the stream to start',gen)},SUPERVISOR.startMs);
  tryPlay(item,plan,0,gen);
}
// hls.js and mpegts.js are fetched on first use (LibraryLoader); an engine whose library cannot load is skipped like an unsupported one.
const ENGINE_LIBRARY={hls:'hls',ts:'mpegts'};
/** Starts plan step `i`. Async only because a library may have to load first; every continuation re-checks the generation. */
async function tryPlay(c,plan,i,gen){
  if(gen!==playGen)return;
  const stepItem=plan[i],v=$('#v');
  const next=reason=>{
    if(gen!==playGen||activeStep!==i)return; // a late event from a step that has already been replaced
    if(reason){
      playFailures.push(String(reason));
      logApp('WARN',`Playback step ${stepItem?.m||'?'} failed for "${c.name}"`,reason);
    }
    tryPlay(c,plan,i+1,gen);
  };
  activeStep=i;
  teardown();
  if(!stepItem){failPlayback(c,'',gen);return}
  activeMode=stepItem.m;
  failStep=next;
  const {m}=stepItem,u=hasProxyActive()?buildProxyUrl(stepItem.url,xtSession?.ua||activeUA):stepItem.url;
  try{
    if(m==='native'){v.src=u;v.play().catch(()=>{});return}
    const lib=await LibraryLoader.load(ENGINE_LIBRARY[m]);
    if(gen!==playGen||activeStep!==i)return; // zapped or closed while the library was loading
    if(m==='hls'){
      if(!(lib&&lib.isSupported()))return next(lib?'HLS not supported':'HLS library failed to load');
      const engine=new lib({lowLatencyMode:!c.isVod,startPosition:!resumeApplied&&resumeTarget>0?resumeTarget:-1});
      hls=engine;
      engine.on(lib.Events.MANIFEST_PARSED,()=>applyResumeIfNeeded());
      engine.on(lib.Events.SUBTITLE_TRACKS_UPDATED,()=>syncHlsSubtitleList());
      engine.on(lib.Events.ERROR,(_e,d)=>{
        if(hls!==engine||!d.fatal)return;
        if(d.type===lib.ErrorTypes.MEDIA_ERROR&&recoverMedia())return;
        next(`${d.type}/${d.details}${d.response?.code?' HTTP '+d.response.code:''}`);
      });
      engine.loadSource(u);engine.attachMedia(v);
      v.play().catch(()=>{});
    }else{
      if(!(lib&&lib.isSupported()))return next(lib?'MPEG-TS not supported':'MPEG-TS library failed to load');
      const engine=lib.createPlayer({type:'mpegts',isLive:!c.isVod,url:u});
      mp=engine;
      engine.on(lib.Events.ERROR,(t,d,info)=>{if(mp===engine)next(`${t}/${d}${info?.code?' HTTP '+info.code:''}`)});
      engine.attachMediaElement(v);
      engine.load();Promise.resolve(engine.play()).catch(()=>{});
    }
  }catch(err){
    next(`${m} engine error: ${err?.message||err}`);
  }
}
function step(d){
  const playable=shownItems.filter(x=>x.url);
  if(!playable.length)return;
  let i=playable.findIndex(x=>cur&&(x.id===cur.id||x.url===cur.url));
  i=Math.max(0,Math.min(playable.length-1,i+d));
  if(playable[i]){
    const ringInList=tvMode&&Boolean(tvFocusedEl&&$('#list').contains(tvFocusedEl));
    play(playable[i]);
    const row=document.querySelector('.ch.on');
    row?.scrollIntoView({block:'nearest'});
    if(ringInList&&row)setTvFocus(row); // the list scrolls to the playing row: the ring goes with it instead of staying on a row that is out of view
  }
}

function normalizeServerUrl(raw){
  let s=raw.trim();
  if(!s)return'';
  if(!/^https?:\/\//i.test(s)){
    s='http://'+s;
    logApp('INFO','Auto-prepended http:// to server address',s);
  }
  const p=new URL(s);
  const cleanPath=p.pathname.replace(/\/(get|player_api|xmltv)\.php$/i,'').replace(/\/+$/,'');
  return `${p.protocol}//${p.host}${cleanPath}`;
}
function getUaCandidates(choice){
  if(choice&&choice!=='auto')return[choice];
  const saved=store.get('workingUA','','string');
  return saved&&AUTO_UAS.includes(saved)?[saved,...AUTO_UAS.filter(x=>x!==saved)]:[...AUTO_UAS];
}
// ---- HTTP: every request can be cancelled (AbortSignal), times out when the connection goes quiet, and fails with a readable message ----
const NET={ttfbMs:25000,idleMs:25000,maxBodyBytes:100*1024*1024};
const abortError=()=>Object.assign(new Error('Request cancelled'),{name:'AbortError'});
const isAbort=e=>e?.name==='AbortError';
function throwIfAborted(signal){if(signal?.aborted)throw abortError()}
let httpSeq=0;
/** Rejects with AbortError as soon as `signal` fires and runs `cancel` to stop the work underneath; a late result is ignored. */
function abortable(promise,signal,cancel){
  if(!signal)return promise;
  return new Promise((resolve,reject)=>{
    if(signal.aborted){cancel?.();reject(abortError());return}
    const onAbort=()=>{cancel?.();reject(abortError())};
    signal.addEventListener('abort',onAbort,{once:true});
    promise.then(resolve,reject).finally(()=>signal.removeEventListener('abort',onAbort));
  });
}
function xhrRequest(url,charsetHint='',timeoutMs=25000,signal=null){
  return new Promise((resolve,reject)=>{
    try{
      throwIfAborted(signal);
      const xhr=new XMLHttpRequest();
      const onAbort=()=>{xhr.abort();reject(abortError())};
      const done=fn=>value=>{signal?.removeEventListener('abort',onAbort);fn(value)};
      signal?.addEventListener('abort',onAbort,{once:true});
      xhr.open('GET',url,true);
      xhr.responseType='arraybuffer';
      xhr.timeout=timeoutMs;
      xhr.onload=()=>{
        const status=xhr.status||((xhr.response&&xhr.response.byteLength>0)?200:0);
        const ok=status>=200&&status<300;
        const text=xhr.response?decodeClientBuffer(xhr.response,charsetHint):'';
        const headers={};
        const rawHdrs=xhr.getAllResponseHeaders?.()||'';
        rawHdrs.split(/\r?\n/).forEach(line=>{
          const idx=line.indexOf(':');
          if(idx>0)headers[line.slice(0,idx).trim().toLowerCase()]=line.slice(idx+1).trim();
        });
        done(resolve)({ok,status,statusText:xhr.statusText||'',headers,finalUrl:xhr.responseURL||url,text,ua:activeUA});
      };
      xhr.onerror=()=>done(reject)(new Error('Failed to fetch'));
      xhr.ontimeout=()=>done(reject)(new Error(`Request timed out after ${Math.round(timeoutMs/1000)}s`));
      xhr.send();
    }catch(err){reject(err)}
  });
}
/** fetch() with a time-to-first-byte limit and an inactivity limit while the body streams in (a big catalog on a slow link may take
 *  as long as it keeps flowing, a dead connection may not), plus a size cap so a runaway response cannot exhaust a phone's memory. */
async function fetchBuffered(reqUrl,signal,{ttfbMs=NET.ttfbMs,idleMs=NET.idleMs}={}){
  throwIfAborted(signal);
  const ctl=new AbortController();
  let stalled=false,timer=0;
  const arm=ms=>{clearTimeout(timer);timer=setTimeout(()=>{stalled=true;ctl.abort()},ms)};
  const onAbort=()=>ctl.abort();
  signal?.addEventListener('abort',onAbort,{once:true});
  try{
    arm(ttfbMs);
    const response=await fetch(reqUrl,{signal:ctl.signal});
    let buffer;
    const reader=response.body?.getReader?.();
    if(reader){
      const chunks=[];let total=0;
      for(;;){
        arm(idleMs);
        const {done,value}=await reader.read();
        if(done)break;
        chunks.push(value);total+=value.byteLength;
        if(total>NET.maxBodyBytes)throw Object.assign(new Error(`The response is larger than ${NET.maxBodyBytes/1048576} MB and cannot be loaded on this device`),{code:'E_TOO_LARGE'});
      }
      const out=new Uint8Array(total);let at=0;
      for(const c of chunks){out.set(c,at);at+=c.byteLength}
      buffer=out.buffer;
    }else buffer=await response.arrayBuffer();
    return{response,buffer};
  }catch(err){
    ctl.abort();
    if(stalled)throw new Error(`Request timed out after ${Math.round(idleMs/1000)}s`);
    if(signal?.aborted)throw abortError();
    throw err;
  }finally{
    clearTimeout(timer);
    signal?.removeEventListener('abort',onAbort);
  }
}
const headerMap=h=>{const out={};h.forEach((v,k)=>{out[k.toLowerCase()]=v});return out};
async function singleRequest(url,ua,signal){
  throwIfAborted(signal);
  activeUA=ua;
  if(api){
    await api.setUserAgent(ua);
    const id=`req${++httpSeq}`;
    const res=await abortable(api.httpRequest({url,ua,requestId:id}),signal,()=>api.abortRequest?.(id));
    if(!res.ok&&[403,503,520].includes(res.status)&&/^Mozilla\/5\.0\b/i.test(ua)){
      logApp('INFO','Retrying via Chromium fetch for Cloudflare/TLS check',url);
      try{
        const {response:br,buffer}=await fetchBuffered(url,signal);
        if(br.ok)return{ok:true,status:br.status,statusText:br.statusText,headers:headerMap(br.headers),finalUrl:br.url||url,text:decodeClientBuffer(buffer,''),ua};
      }catch(err){
        if(isAbort(err))throw err;
        logApp('WARN','Chromium fetch retry failed',err.message);
      }
    }
    return res;
  }
  const reqUrl=hasProxyActive()?buildProxyUrl(url,ua):url;
  try{
    const {response:r,buffer}=await fetchBuffered(reqUrl,signal);
    const text=decodeClientBuffer(buffer,'');
    logApp(r.ok?'HTTP':'ERROR',`GET ${url} -> ${r.status}`,r.ok?`${text.length}B`:text.slice(0,200));
    return{ok:r.ok,status:r.status,statusText:r.statusText,headers:headerMap(r.headers),finalUrl:r.url||url,text,ua};
  }catch(fetchErr){
    // A cancelled, oversized or timed-out request is final; anything else (CORS, mixed content) gets the XHR fallback.
    if(isAbort(fetchErr)||fetchErr.code==='E_TOO_LARGE'||/timed out/i.test(fetchErr.message))throw fetchErr;
    const res=await xhrRequest(reqUrl,'',25000,signal).catch(err=>{throw proxyFailure(err)});
    logApp(res.ok?'HTTP':'ERROR',`XHR GET ${url} -> ${res.status}`,res.ok?`${res.text.length}B`:res.text.slice(0,200));
    return res;
  }
}
async function fetchWithFallback(url,uas,signal=null){
  let firstErr=null;
  for(let i=0;i<uas.length;i++){
    const ua=uas[i];
    const res=await singleRequest(url,ua,signal);
    throwIfAborted(signal);
    if(res.ok){
      store.set('workingUA',ua);
      if(api)await api.setUserAgent(ua);
      return res;
    }
    if(!firstErr)firstErr=res;
    const retryable=[401,403,405,406,429,520].includes(res.status);
    if(!retryable||i===uas.length-1)break;
    logApp('WARN',`HTTP ${res.status} with User-Agent "${ua}"; trying fallback "${uas[i+1]}"`);
  }
  return firstErr;
}
// What a viewer can do about it, by status; the raw status line and a snippet of the page still follow for support.
function httpHint(status){
  if(status===401)return'The server rejected the login (HTTP 401). Check the username and password.';
  if(status===403)return"The server refused access (HTTP 403). The account may be expired or blocked, or the server may reject this app's User-Agent (try another one in the playlist settings).";
  if(status===404)return"The server doesn't have that address (HTTP 404). Check the server address and port.";
  if(status===429)return'The server is limiting requests (HTTP 429). Wait a minute and try again.';
  if(status>=500)return`The server had a problem (HTTP ${status}). Try again in a moment.`;
  return'';
}
function formatHttpError(res){
  if(!res)return'Connection failed. Click "View Logs" for details.';
  const srv=res.headers?.server||'';
  const cfRay=res.headers?.['cf-ray']||'';
  const isCf=/cloudflare/i.test(srv)||Boolean(cfRay);
  const plain=String(res.text||'').replace(/<script[\s\S]*?<\/script>/gi,' ').replace(/<style[\s\S]*?<\/style>/gi,' ').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim().slice(0,140);
  let msg=httpHint(res.status)||`Server returned ${res.status}${res.statusText?' '+res.statusText:''}.`;
  if(isCf)msg+=` (Cloudflare WAF/protection${cfRay?', Ray '+cfRay:''})`;
  else if(srv)msg+=` (Server: ${srv})`;
  if(plain&&plain.toLowerCase()!==String(res.status))msg+=`\nResponse: ${plain}`;
  msg+='\nClick "View Logs" for full request/response details.';
  return msg;
}
/** Turns a thrown network error (browser, Electron IPC or timeout) into something a viewer can act on. */
function describeNetworkError(err){
  const m=String(err?.message||err||'');
  if(isAbort(err))return'Cancelled.';
  if(/E_TOO_LARGE|E_PROXY|larger than|View Logs/i.test(`${err?.code||''} ${m}`))return m; // already phrased for the viewer
  if(!navigator.onLine)return"You're offline. Check your internet connection and try again.";
  if(/timed out|ETIMEDOUT|timeout/i.test(m))return'The server took too long to answer. Check the address and your connection, then try again.';
  if(/ENOTFOUND|EAI_AGAIN|getaddrinfo|ERR_NAME_NOT_RESOLVED/i.test(m))return"That server address can't be found. Check how it is spelled.";
  if(/ECONNREFUSED|ERR_CONNECTION_REFUSED/i.test(m))return'The server refused the connection. Check the address and port.';
  if(/ECONNRESET|socket hang up|ERR_CONNECTION_RESET/i.test(m))return'The connection was interrupted. Try again.';
  if(/CERT|certificate|ERR_SSL|TLS/i.test(m))return"The server's security certificate was rejected.";
  return m;
}
function toArray(v){return Array.isArray(v)?v:(v&&typeof v==='object'?Object.values(v):[])}
/** JSON.parse that never throws: HTML error pages, truncated bodies and empty answers give `fallback`. */
function parseJson(text,fallback=null){
  try{return JSON.parse(String(text??'').replace(/^\uFEFF/,'').trim())}catch{return fallback}
}
/** A provider response as Core.Catalog.readAnswer wants it: did it succeed, what did the body parse to, and what to say if it failed. */
function answerOf(res){
  if(!res?.ok)return{ok:false,value:undefined,why:res?.status?`HTTP ${res.status}`:'no answer'};
  return{ok:true,value:parseJson(res.text),why:''};
}

/**
 * Loads the catalog with an Xtream login. opts.sections: the lists to ask for (default all three); opts.m3uFallback (default true): when
 * player_api gives nothing, try the /get.php playlist. A background refresh of a saved catalog passes the sections that are due and
 * m3uFallback:false (see Core.Refresh.plan): it then throws, or returns what the provider did and did not deliver (health), and the
 * caller keeps what it has. Returns { catalog, xtSession, health } (xtSession null for the M3U fallback).
 */
async function loadViaXtream(serverRaw,userRaw,passRaw,uas,onProgress=()=>{},signal=null,opts={}){
  const o={sections:Core.Refresh.SECTIONS,m3uFallback:true,...opts};
  const want=section=>o.sections.includes(section);
  const server=normalizeServerUrl(serverRaw);
  const user=userRaw.trim();
  const passTrimmed=passRaw.trim();
  if(!server||!user)throw Error('Enter server and username.');
  Core.Redact.register(passRaw);
  Core.Redact.register(passTrimmed);
  if(api){
    await api.registerSecret(passRaw);
    if(passTrimmed)await api.registerSecret(passTrimmed);
  }
  if(passRaw!==passTrimmed)logApp('WARN','Password had leading/trailing spaces; trying trimmed password first');
  const failedData=[]; // data requests the server answered with an error: the most useful thing to tell the viewer when nothing loaded

  const tryApiAuth=async(pw)=>{
    const eu=encodeURIComponent(user),ep=encodeURIComponent(pw);
    const authUrl=`${server}/player_api.php?username=${eu}&password=${ep}`;
    onProgress('Authenticating…');
    logApp('INFO','Authenticating with Xtream Player API',authUrl);
    const res=await fetchWithFallback(authUrl,uas,signal);
    if(!res?.ok)return{ok:false,res};
    const data=parseJson(res.text);
    if(data===null){logApp('WARN',`player_api.php returned non-JSON body${o.m3uFallback?'; will try M3U fallback':''}`);return{ok:false,res,nonJson:true}}
    const ui=data?.user_info;
    if(ui&&String(ui.auth)==='0')return{ok:false,authFailed:true,res};
    if(ui){
      logApp('INFO',`Xtream auth OK: status=${ui.status||'unknown'}, connections=${ui.active_cons??0}/${ui.max_connections??'?'}`,`formats=${JSON.stringify(ui.allowed_output_formats||[])}`);
      if(ui.status&&String(ui.status).toLowerCase()!=='active'){
        throw Error(`Account status is "${ui.status}" (not Active).`);
      }
      if(ui.max_connections&&Number(ui.active_cons)>=Number(ui.max_connections)){
        logApp('WARN',`Active connections (${ui.active_cons}) already at max_connections (${ui.max_connections}) — stream playback may return 403 until other devices disconnect`);
      }
    }
    const base=(res.finalUrl&&res.finalUrl.includes('/player_api.php')?res.finalUrl.split('/player_api.php')[0]:server).replace(/\/+$/,'');
    const winUA=[res.ua||uas[0]];
    const formats=toArray(ui?.allowed_output_formats).map(f=>String(f).toLowerCase());
    const allowM3u8=!formats.length||formats.includes('m3u8');
    const allowTs=!formats.length||formats.includes('ts');
    const primaryExt=allowM3u8?'m3u8':'ts';
    const altExt=allowM3u8&&allowTs?'ts':'';
    const sessionInfo={base,user,pass:pw,ua:winUA[0],primaryExt,altExt};
    const get=async action=>{
      const r=await fetchWithFallback(`${base}/player_api.php?username=${eu}&password=${ep}&action=${action}`,winUA,signal);
      if(r&&!r.ok)failedData.push(r);
      return r;
    };

    const NOT_ASKED={items:[],failed:'',degraded:'',skipped:0,skippedCats:0};
    let vodSec=NOT_ASKED,liveSec=NOT_ASKED,seriesSec=NOT_ASKED;
    // The lists after the movies are asked for as soon as the movies have arrived, not after they are parsed and drawn: the provider answers
    // while the first screen is built (parsing and the first layout take hundreds of ms on a TV), so the channels and the series are in
    // by the time the main thread is free. The movies still come first on the wire, and everything is read in the same order as before.
    let liveAsk=null,seriesAsk=null;
    const askRest=()=>{
      if(liveAsk||seriesAsk)return;
      if(want('live'))liveAsk=Promise.all([get('get_live_categories'),get('get_live_streams')]);
      if(want('series'))seriesAsk=Promise.all([get('get_series_categories'),get('get_series')]);
      for(const ask of[liveAsk,seriesAsk])ask?.catch(()=>{}); // a load that stops before it reads them (cancelled) must leave no unhandled rejection behind
    };

    // 1. Fetch Movies FIRST so the default Movies screen (2026 Arabic | عربي) renders immediately!
    if(want('vod')){
      onProgress('Loading movies…');
      const [vCatRes,vStrRes]=await Promise.all([get('get_vod_categories'),get('get_vod_streams')]);
      throwIfAborted(signal);
      askRest();
      vodSec=Core.Catalog.xtreamSection('vod',answerOf(vStrRes),answerOf(vCatRes));
      const vod=vodSec.items;
      if(vod.length&&!catalog.vod.length){
        setCatalog({live:catalog.live,vod,series:catalog.series},sessionInfo,false);
        // Movies only so far: if this load does not finish (closed, offline) the next start asks for the rest.
        persistCatalog(catalog,sessionInfo,{partial:['live','series'],source:'xtream'}).catch(()=>{});
        const firstCard=document.querySelector('#list .ch');
        if(firstCard&&tvMode&&!getActiveModalDialog())setTvFocus(firstCard);
      }
    }
    askRest();

    // 2. Fetch Channels and Series next
    if(liveAsk){
      onProgress('Loading channels…');
      const [lCatRes,lStrRes]=await liveAsk;
      throwIfAborted(signal);
      liveSec=Core.Catalog.xtreamSection('live',answerOf(lStrRes),answerOf(lCatRes));
    }
    if(seriesAsk){
      onProgress('Loading series…');
      const [sCatRes,sListRes]=await seriesAsk;
      throwIfAborted(signal);
      seriesSec=Core.Catalog.xtreamSection('series',answerOf(sListRes),answerOf(sCatRes));
    }

    // What the provider did not deliver, for applyLoaded(): a failed list must not replace the saved one, a junk row is only counted.
    const health={failed:{},degraded:{}};
    for(const[key,s]of Object.entries({vod:vodSec,live:liveSec,series:seriesSec})){
      if(s.failed)health.failed[key]=Core.Catalog.describeFailure(key,s.failed);
      if(s.degraded)health.degraded[key]=Core.Catalog.describeFailure(key,s.degraded,true);
      if(s.skipped)logApp('WARN',`${Core.Catalog.describeFailure(key,`${s.skipped} unusable row${s.skipped===1?'':'s'} skipped`)}`);
    }
    return{ok:true,catalog:{live:liveSec.items,vod:vodSec.items,series:seriesSec.items},xtSession:sessionInfo,health};
  };

  let attempt=await tryApiAuth(passTrimmed);
  if(attempt.authFailed&&passRaw!==passTrimmed){
    logApp('INFO','Retrying Xtream auth with exact untrimmed password');
    attempt=await tryApiAuth(passRaw);
  }
  if(attempt.authFailed)throw Error('Invalid username or password (server returned auth=0).');
  if(attempt.ok&&(attempt.catalog.live.length||attempt.catalog.vod.length||attempt.catalog.series.length)){
    return{catalog:attempt.catalog,xtSession:attempt.xtSession,health:attempt.health};
  }
  if(!o.m3uFallback){
    // A catalog is saved: only the Xtream lists may refresh it (the /get.php playlist has other ids and is a huge download). Hand what the
    // provider said to the caller, who keeps what it has; an answer that was no account data at all is an error with a short reason.
    if(attempt.ok)return{catalog:attempt.catalog,xtSession:attempt.xtSession,health:attempt.health};
    throw Error(attempt.nonJson?'The server answered with a web page instead of the account data.':attempt.res?(httpHint(attempt.res.status)||`The server answered HTTP ${attempt.res.status}.`):'The server did not answer.');
  }

  logApp('WARN','Falling back to /get.php M3U playlist endpoints');
  onProgress('Downloading M3U…');
  const eu=encodeURIComponent(user),ep=encodeURIComponent(passTrimmed);
  let lastRes=attempt.res;
  for(const outFmt of ['ts','m3u8']){
    const m3uUrl=`${server}/get.php?username=${eu}&password=${ep}&type=m3u_plus&output=${outFmt}`;
    const res=await fetchWithFallback(m3uUrl,uas,signal);
    throwIfAborted(signal);
    if(res?.ok){
      const parsed=parseM3UCatalog(res.text);
      if(parsed.live.length||parsed.vod.length||parsed.series.length)return{catalog:parsed,xtSession:null};
    }else if(res){lastRes=res}
  }
  // After a successful login a 200 would be a misleading thing to report: name the request the server actually refused.
  throw Error(formatHttpError(lastRes?.ok&&failedData.length?failedData[0]:lastRes));
}

function switchDlgTab(t){
  tab=t;
  document.querySelectorAll('#tabs button').forEach(b=>b.classList.toggle('on',b.dataset.t===t));
  ['url','xt','file'].forEach(k=>$('#p-'+k).hidden=k!==t);
  $('#p-ua').hidden=t==='file';
  $('#p-proxy').hidden=Boolean(api)||t==='file';
}

// The load in flight (the "+ Playlist" dialog or the startup refresh). Starting another one, or closing the dialog, cancels it:
// a response that arrives after the viewer moved on must never replace the catalog they are looking at.
let loadScope=null;
function beginLoad(){
  loadScope?.abort();
  loadScope=new AbortController();
  return loadScope;
}
Events.on('dialog:close',d=>{if(d?.id==='dlg'&&loading)loadScope?.abort()});

async function loadPlaylist(){
  if(loading)return;
  loading=true;$('#load').disabled=true;$('#load').textContent='Loading…';$('#err').textContent='';
  const isCatalogEmpty=!(catalog.live.length||catalog.vod.length||catalog.series.length);
  if(isCatalogEmpty)showAppLoader('Connecting to IPTV server…');
  const setProg=txt=>{
    $('#load').textContent=txt;
    if(!$('#appLoadingScreen')?.hidden&&$('#appLoadingText'))$('#appLoadingText').textContent=txt;
  };
  const uaChoice=$('#ua').value;
  store.set('uaChoice',uaChoice);
  // Only a field the viewer can see is held to the rules; a valid address is saved as the normalised form (http:// added) and shown again.
  const proxyField=$('#proxyUrl');
  const proxyAddress=proxyField?normalizeProxyAddress(proxyField.value):{base:''};
  const proxyChecked=Boolean(proxyField)&&!$('#p-proxy').hidden;
  if(proxyField&&!proxyAddress.error){store.set('proxyUrl',proxyAddress.base);proxyField.value=proxyAddress.base}
  const uas=getUaCandidates(uaChoice);
  const scope=beginLoad(),{signal}=scope;
  try{
    if(proxyChecked&&proxyAddress.error)throw Error(proxyAddress.error);
    let nextCat=null,nextXt=null,nextHealth=null;
    if(tab==='file'){
      const pasted=($('#m3uPaste')?.value||'').trim();
      const f=$('#file').files[0];
      if(!f&&!pasted)throw Error('Choose an M3U file or paste M3U content.');
      if(f){
        logApp('INFO',`Loading local playlist file "${f.name}" (${f.size}B)`);
        nextCat=parseM3UCatalog(await f.text());
      }else{
        logApp('INFO',`Loading pasted M3U content (${pasted.length} chars)`);
        nextCat=parseM3UCatalog(pasted);
      }
    }else if(tab==='xt'){
      const s=$('#xs').value,u=$('#xu').value,p=$('#xp').value;
      store.set('xtMeta',{s:s.trim(),u:u.trim(),p});
      const res=await loadViaXtream(s,u,p,uas,setProg,signal);
      nextCat=res.catalog;nextXt=res.xtSession;nextHealth=res.health;
    }else{
      const u=$('#url').value.trim();
      if(!u)throw Error('Enter a playlist link.');
      try{
        const pu=new URL(u);
        const pw=pu.searchParams.get('password')||pu.searchParams.get('pass');
        if(pw){Core.Redact.register(pw);if(api)await api.registerSecret(pw)}
      }catch{}
      logApp('INFO','Fetching M3U playlist link',u);
      const res=await fetchWithFallback(u,uas,signal);
      if(!res?.ok){
        let xtRecovered=null;
        if(res?.status===403){
          try{
            const pu=new URL(u);
            const xu=pu.searchParams.get('username'),xp=pu.searchParams.get('password');
            if(/\/get\.php$/i.test(pu.pathname)&&xu&&xp){
              logApp('WARN','M3U /get.php returned 403; trying Xtream player_api.php with credentials from link');
              xtRecovered=await loadViaXtream(`${pu.protocol}//${pu.host}`,xu,xp,uas,setProg,signal);
            }
          }catch(err){if(isAbort(err))throw err}
        }
        if(xtRecovered){nextCat=xtRecovered.catalog;nextXt=xtRecovered.xtSession;nextHealth=xtRecovered.health}
        else throw Error(formatHttpError(res));
      }else{
        nextCat=parseM3UCatalog(res.text);
      }
    }
    throwIfAborted(signal);
    const total=(nextCat?.live?.length||0)+(nextCat?.vod?.length||0)+(nextCat?.series?.length||0);
    if(!total)throw Error('No channels, movies, or series found. Is this a valid playlist or active Xtream account?');
    logApp('INFO',`Loaded ${nextCat.live.length} channels, ${nextCat.vod.length} movies, ${nextCat.series.length} series`);
    await applyLoaded(nextCat,nextXt,nextHealth,false);
    if(loadScope===scope)loadScope=null;
    closeDialogModal($('#dlg'));
  }catch(e){
    hideAppLoader();
    if(isAbort(e)){logApp('INFO','Playlist load cancelled');return}
    const msg=e.message==='Failed to fetch'&&navigator.onLine?(location.protocol==='file:'?'Could not reach that server. Check the link, your login details and your connection.':'Blocked by the server (CORS). Use the desktop app or the File tab.'):describeNetworkError(e);
    logApp('ERROR','Playlist load failed',msg);
    $('#err').textContent=msg;
  }finally{
    hideAppLoader();
    if(loadScope===scope)loadScope=null;
    loading=false;$('#load').disabled=false;$('#load').textContent='Load';
  }
}

$('#settingsBtn').onclick=()=>openDialogModal($('#settingsDlg'),$('#addBtn'));
$('#closeSettingsBtn').onclick=()=>closeDialogModal($('#settingsDlg'));
$('#addBtn').onclick=()=>{if(isDialogOpen($('#settingsDlg')))closeDialogModal($('#settingsDlg'));if(store.get('xtMeta',null,'object')?.s)switchDlgTab('xt');openDialogModal($('#dlg'))};
$('#cancel').onclick=()=>closeDialogModal($('#dlg'));
$('#load').onclick=loadPlaylist;
$('#logsBtn').onclick=()=>{if(isDialogOpen($('#settingsDlg')))closeDialogModal($('#settingsDlg'));openLogs()};
$('#dlgLogs').onclick=openLogs;
$('#closeLogsBtn').onclick=()=>closeDialogModal($('#logDlg'));
$('#clearLogsBtn').onclick=async()=>{uiLogs=[];if(api)await api.clearLogs();renderLogs()};
$('#openLogFileBtn').onclick=async()=>{if(api){const p=await api.openLogFile();if(!p)alert('Log file not created yet.')}};
$('#devToolsBtn').onclick=()=>{if(api)api.toggleDevTools()};
$('#copyLogsBtn').onclick=async()=>{
  const txt=uiLogs.map(e=>`[${e.ts}] [${e.level}] [${e.source}] ${e.message}${e.details?' | '+e.details:''}`).join('\n');
  try{await navigator.clipboard.writeText(txt||'No logs');$('#copyLogsBtn').textContent='Copied!';setTimeout(()=>$('#copyLogsBtn').textContent='Copy',1200)}catch{}
};
$('#tabs').onclick=e=>{const t=e.target.dataset.t;if(t)switchDlgTab(t)};
$('#sections').onclick=e=>{
  const b=e.target.closest('.sec');if(!b)return;
  const nextSec=b.dataset.sec;
  heroRandomState={key:'',picks:[]};
  if(sec==='series'&&nextSec==='series'&&activeSeries){activeSeries=null;render();return}
  sec=nextSec;render();$('#list').scrollTop=0;
};
$('#seriesNav').onclick=e=>{
  if(e.target.closest('#backSeries')){
    const prevSeriesId=activeSeries?.id;
    activeSeries=null;
    render();
    const sRow=prevSeriesId?cardOf(prevSeriesId):document.querySelector('#list .ch');
    if(sRow&&isElVisible(sRow))setTvFocus(sRow);
    return;
  }
  if(e.target.closest('[data-fav-series]')){toggleFav(activeSeries);render();return}
  if(e.target.closest('#resumeSeriesBtn')&&activeSeries){
    const sl=seriesLast[activeSeries.id];
    const ep=sl&&Array.isArray(activeSeries.episodes)?activeSeries.episodes.find(x=>x.id===sl.epId):null;
    if(ep)play(ep);
    return;
  }
};
$('#groups').onclick=e=>{
  if(e.target.closest('#clearHistBtn')){
    historyList=[];persistWatchState();renderStageIdlePrompt();render();
    focusRail();
    return;
  }
  const g=e.target.closest('.g');if(!g)return;
  heroRandomState={key:'',picks:[]};
  if(g.dataset.sn!==undefined)activeSeason=g.dataset.sn;
  else if(g.dataset.g!==undefined)groupBySec[sec]=g.dataset.g;
  render();$('#list').scrollTop=0;
};
// Desktop/mobile only: swipe or drag the hero banner to switch picks. A gesture may start on one of its buttons: only a drag
// past the slop counts, and a drag never also presses the button it started on.
{
  let sx=null,sy=0,swipedAt=0;
  const list=$('#list');
  list.addEventListener('pointerdown',e=>{
    if(tvMode||!e.target.closest('.hero-banner'))return;
    sx=e.clientX;sy=e.clientY;
  });
  const end=e=>{
    if(sx===null)return;
    const dx=e.clientX-sx,dy=e.clientY-sy;
    sx=null;
    if(Math.abs(dx)>50&&Math.abs(dx)>Math.abs(dy)*1.5){swipedAt=e.timeStamp;heroStep(dx<0?1:-1)}
  };
  list.addEventListener('pointerup',end);
  list.addEventListener('pointercancel',()=>{sx=null});
  list.addEventListener('click',e=>{if(swipedAt&&e.timeStamp-swipedAt<400){e.stopPropagation();e.preventDefault()}},true);
}
$('#list').onclick=e=>{
  const jump=e.target.closest('[data-jump]');
  if(jump){sec=jump.dataset.jump;groupBySec[sec]='All';activeSeries=null;render();$('#list').scrollTop=0;return}
  if(e.target.closest('[data-reset-grp]')){groupBySec[sec]='All';render();return}
  if( e.target.closest('[data-open-xt]')){switchDlgTab('xt');openDialogModal($('#dlg'));return}
  if(e.target.closest('#searchAllSeriesBtn')){activeSeries=null;render();return}
  const delBtn=e.target.closest('[data-del-hist]');
  if(delBtn){
    e.stopPropagation();
    const id=delBtn.dataset.delHist;
    historyList=historyList.filter(x=>x.id!==id);
    persistWatchState();renderStageIdlePrompt();render();
    return;
  }
  const star=e.target.closest('[data-star-idx]');
  if(star){e.stopPropagation();const it=shownItems[Number(star.dataset.starIdx)];toggleFav(it);render();return}
  const navBtn=e.target.closest('[data-hero-nav]');
  if(navBtn){heroStep(Number(navBtn.dataset.heroNav));return}
  const heroBtn=e.target.closest('[data-hero]');
  if(heroBtn){heroAction(heroBtn.dataset.hero);return}
  const row=e.target.closest('.ch');
  if(!row)return;
  openItem(shownItems[Number(row.dataset.idx)]);
};
const SUB_BROWSER_UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SUB_COLOR_PRESETS=[
  ['#ffffff','White'],
  ['#ffd43b','Cinema Yellow'],
  ['#3bc9db','Cyan'],
  ['#69db7c','Green'],
  ['#ff922b','Orange'],
  ['#f783ac','Pink']
];
function hexToRgba(hex,alpha){
  const h=String(hex||'#000000').replace('#','');
  const n=parseInt(h.length===3?h.split('').map(c=>c+c).join(''):h,16)||0;
  return `rgba(${(n>>16)&255},${(n>>8)&255},${n&255},${alpha})`;
}
const SUB_HEX=/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
/** The subtitle look forced into type and range (size 8..200 px, #rgb/#rrggbb colours, background opacity 0..1) and written back, so a
 *  damaged setting can neither throw here nor reach the style sheet. */
function normalizeSubLook(){
  const size=Number(subState.size);
  subState.size=Number.isFinite(size)&&size>=8&&size<=200?size:24;
  subState.color=typeof subState.color==='string'&&SUB_HEX.test(subState.color)?subState.color:'#ffffff';
  subState.bgColor=typeof subState.bgColor==='string'&&SUB_HEX.test(subState.bgColor)?subState.bgColor:'#000000';
  subState.bgAlpha=typeof subState.bgAlpha==='number'&&subState.bgAlpha>=0&&subState.bgAlpha<=1?subState.bgAlpha:0.75;
}
function applySubAppearance(){
  normalizeSubLook();
  const sz=subState.size;
  const fg=subState.color;
  const alpha=subState.bgAlpha;
  const bg=alpha<=0?'transparent':hexToRgba(subState.bgColor,alpha);
  const shadow=alpha<=0
    ?'-1.5px -1.5px 0 #000,1.5px -1.5px 0 #000,-1.5px 1.5px 0 #000,1.5px 1.5px 0 #000,0 2px 6px #000'
    :'0 1px 3px #000,0 0 6px #000';
  const root=document.documentElement.style;
  root.setProperty('--sub-sz',`${sz}px`);
  root.setProperty('--sub-fg',fg);
  root.setProperty('--sub-bg',bg);
  root.setProperty('--sub-shadow',shadow);
  let cs=document.getElementById('subCueStyle');
  if(!cs){cs=document.createElement('style');cs.id='subCueStyle';document.head.appendChild(cs)}
  cs.textContent=`video::cue{color:${fg}!important;background-color:${alpha<=0?'transparent':bg}!important;font-size:${Math.round(sz*1.15)}px!important;text-shadow:${shadow}!important}`;
  document.querySelectorAll('#subColorPresets .csw').forEach(b=>b.classList.toggle('on',b.dataset.c===fg.toLowerCase()));
  if($('#subColorPick'))$('#subColorPick').value=fg;
  if($('#subBgPick'))$('#subBgPick').value=subState.bgColor||'#000000';
  if($('#subBgMode'))$('#subBgMode').value=String(alpha);
  store.set('subSize',sz);store.set('subColor',fg);store.set('subBgColor',subState.bgColor||'#000000');store.set('subBgAlpha',alpha);
  renderSubOverlayNow();
}
function applySubSize(px){
  subState.size=Number(px)||24;
  applySubAppearance();
}
function ensureSubTicker(){
  if(subTickTimer)return;
  subTickTimer=setInterval(()=>{
    const flashing=Date.now()<subState.flashUntil;
    if(!subState.enabled&&!flashing){clearInterval(subTickTimer);subTickTimer=null;return}
    if(document.hidden||($('#v').paused&&!flashing))return; // nothing moves while paused or hidden; seeks and pauses redraw explicitly
    renderSubOverlayNow();
  },100);
}
function flashSubPreview(msg,ms=3200){
  subState.flashText=msg;
  subState.flashUntil=Date.now()+ms;
  ensureSubTicker();
  renderSubOverlayNow();
}
function updateSubBtnLabel(){
  const btn=$('#subBtn');
  if(!btn)return;
  if(subState.enabled&&(subState.cues.length||subState.activeId?.startsWith('hls:'))){
    btn.textContent=`CC · ${subState.label||'ON'}`;
    btn.classList.add('pri');
  }else if(subState.cues.length){
    btn.textContent='CC Off';
    btn.classList.remove('pri');
  }else{
    btn.textContent='CC Subtitles';
    btn.classList.remove('pri');
  }
}
function syncNativeFallbackTrack(){
  const v=$('#v');
  if(!slTextTrack&&typeof v.addTextTrack==='function'){
    slTextTrack=v.addTextTrack('subtitles','Streamline CC','en');
  }
  if(!slTextTrack)return;
  if(slTextTrack.cues){
    while(slTextTrack.cues.length>0){
      try{slTextTrack.removeCue(slTextTrack.cues[0])}catch{break}
    }
  }
  if(!subState.enabled||!subState.cues.length||typeof VTTCue!=='function'){
    slTextTrack.mode='disabled';
    return;
  }
  for(const c of subState.cues){
    const w=Subtitles.shiftWindow(c,subState.delay);
    if(w)try{slTextTrack.addCue(new VTTCue(w.start,w.end,c.text))}catch{}
  }
  slTextTrack.mode=document.fullscreenElement===v?'showing':'hidden';
}
function renderSubOverlayNow(){
  const ov=$('#subOv'),v=$('#v');
  const clear=()=>{if(ov.dataset.last){ov.innerHTML='';ov.dataset.last=''}};
  if(document.fullscreenElement===v){clear();return}
  const flash=subState.flashText&&Date.now()<subState.flashUntil;
  if(!(subState.enabled&&subState.cues.length)&&!flash){clear();return}
  const active=subState.enabled&&subState.cues.length?Subtitles.activeAt(subState.cues,v.currentTime,subState.delay):[];
  if(!active.length&&subState.flashText&&Date.now()<subState.flashUntil){
    active.push(subState.flashText);
  }
  const html=active.map(txt=>`<div class="subline" dir="auto">${esc(txt)}</div>`).join('');
  if(ov.dataset.last!==html){ov.dataset.last=html;ov.innerHTML=html}
}
function clearSubtitles(silent=false){
  subState.cues=[];subState.enabled=false;subState.label='';subState.langCode='';subState.delay=0;subState.activeId='';subState.hlsTracks=[];
  subState.flashText='';subState.flashUntil=0;
  if(hls)hls.subtitleTrack=-1;
  syncNativeFallbackTrack();
  $('#subOv').innerHTML='';$('#subOv').dataset.last='';
  $('#subActiveInfo').textContent='No subtitle loaded';
  $('#subTransBar').hidden=true;
  $('#subDelayReset').textContent='0.0s';
  renderSubResultsList();
  updateSubBtnLabel();
  if(!silent)showSeekHud('CC: Off');
}
function activateSubtitleCues(cues,label,langCode,activeId='',autoClose=false){
  if(!cues.length)throw Error('Subtitle file contained no readable timed cues.');
  if(hls)hls.subtitleTrack=-1;
  subState.cues=cues;
  subState.enabled=true;
  subState.label=label||'Subtitles';
  subState.langCode=langCode||'';
  subState.activeId=activeId;
  applySubAppearance();
  syncNativeFallbackTrack();
  ensureSubTicker();
  updateSubBtnLabel();
  const firstAt=fmtTime(cues[0].start),lastAt=fmtTime(cues[cues.length-1].end);
  const shortWarn=cur?.kind==='vod'&&cues[cues.length-1].end<360?' [Short clip/trailer sub]':'';
  $('#subActiveInfo').textContent=`${subState.label}: ${cues.length} lines (${firstAt} - ${lastAt})${shortWarn}`;
  if($('#subPreviewLine')&&cues[0]?.text)$('#subPreviewLine').textContent=cues[Math.min(2,cues.length-1)].text;
  $('#subTransBar').hidden=false;
  renderSubResultsList();
  flashSubPreview(`${subState.label} Subtitles ON · First line at ${firstAt}`,3500);
  showSeekHud(`CC: ${subState.label}`);
  if(autoClose&&isDialogOpen($('#subDlg')))closeDialogModal($('#subDlg'));
}
function adjustSubDelay(delta){
  subState.delay=Subtitles.nextDelay(subState.delay,delta);
  const label=Subtitles.formatDelay(subState.delay);
  $('#subDelayReset').textContent=label;
  syncNativeFallbackTrack();
  renderSubOverlayNow();
  showSeekHud(`CC Delay: ${label}`);
}
function syncHlsSubtitleList(){
  if(!hls||!Array.isArray(hls.subtitleTracks))return;
  subState.hlsTracks=Subtitles.fromHlsTracks(hls.subtitleTracks);
}

async function subHttpGet(url,ua=SUB_BROWSER_UA,charsetHint=''){
  if(api)return api.httpRequest({url,ua,charsetHint,timeoutMs:18000});
  const reqUrl=hasProxyActive()?buildProxyUrl(url,ua):url;
  try{
    const {response:r,buffer}=await fetchBuffered(reqUrl,null,{ttfbMs:18000,idleMs:18000});
    return{ok:r.ok,status:r.status,text:decodeClientBuffer(buffer,charsetHint)};
  }catch(err){
    if(err.code==='E_TOO_LARGE'||/timed out/i.test(err.message))throw err;
    return xhrRequest(reqUrl,charsetHint,18000);
  }
}
function renderSubResultsList(){
  const box=$('#subResults');
  const chosenLang=$('#subLang').value;
  const all=[...subState.hlsTracks,...subState.results];
  const filtered=Subtitles.filterByLanguage(all,chosenLang);
  if(!filtered.length){
    const otherCount=all.length;
    box.innerHTML=`<div class="empty"><div>${otherCount?`No native "${langDisplayName(chosenLang)}" track found among ${otherCount} available subtitles.`:'No subtitles found yet.'}</div>
      ${otherCount?`<div class="jumps"><button class="pill" data-sub-show-all="1">Show all ${otherCount} available languages (then auto-translate!)</button></div>`:''}</div>`;
    return;
  }
  box.innerHTML=filtered.map((r,idx)=>`<div class="subitem ${subState.activeId===r.id?'on':''}" data-sub-idx="${idx}" data-sub-id="${esc(r.id)}" role="button" tabindex="0">
    <span class="sublang">${esc(r.langLabel)}</span>
    <span class="subname" title="${esc(r.fileName)}">${esc(r.fileName)}</span>
    <span class="subsrc">${esc(r.source)}</span></div>`).join('');
  box._shown=filtered;
}

async function fetchSubsForImdb(imdbId,type,season,ep,langFilter){
  $('#subErr').textContent='';
  const forId=cur?.id; // the viewer may switch title while the lookups below are in flight; their results then belong to nobody
  const subCacheKey=`subSearch:${imdbId||cur?.sId||'none'}:${type}:${season}:${ep}:${langFilter}`;
  const cachedSubList=await idbCache.get(subCacheKey);
  if(cur?.id!==forId)return;
  if(cachedSubList?.length){
    subState.results=cachedSubList;
    renderSubResultsList();
  }else{
    $('#subResults').innerHTML='<div class="empty">Searching online subtitle sources…</div>';
  }
  const collector=Subtitles.createCollector(); // one entry per file, whichever source listed it first
  const pushSub=collector.add;

  // 1. Check IPTV Server VOD subtitles if playing Xtream VOD
  if(cur?.kind==='vod'&&cur.sId&&xtSession?.base){
    try{
      const eu=encodeURIComponent(xtSession.user),epPass=encodeURIComponent(xtSession.pass);
      const vr=await fetchWithFallback(`${xtSession.base}/player_api.php?username=${eu}&password=${epPass}&action=get_vod_info&vod_id=${cur.sId}`,[xtSession.ua||activeUA]);
      if(vr?.ok){
        const vd=parseJson(vr.text,{});
        if(!imdbId&&vd?.info?.imdb_id&&/^tt\d+/i.test(vd.info.imdb_id))imdbId=vd.info.imdb_id;
        Subtitles.fromServer(vd?.info?.subtitles).forEach(pushSub);
      }
    }catch{}
  }

  // 2. OpenSubtitles v3 multi-language CDN
  if(imdbId){
    const target=type==='series'?`${imdbId}:${season}:${ep}`:imdbId;
    try{
      const osUrl=`https://opensubtitles-v3.strem.io/subtitles/${type}/${encodeURIComponent(target)}.json`;
      logApp('INFO','Searching OpenSubtitles v3',osUrl);
      const res=await subHttpGet(osUrl,SUB_BROWSER_UA);
      if(res?.ok){
        const data=parseJson(res.text);
        if(data===null)logApp('WARN','OpenSubtitles v3 answered with something that is not JSON');
        Subtitles.fromOpenSubtitles(data,imdbId).forEach(pushSub);
      }
    }catch(err){logApp('WARN','OpenSubtitles v3 search warning',err.message)}

    // 3. Language-specific OpenSubtitles REST search (fetches deep results for ANY specific ISO-639-2 language!)
    if(langFilter&&langFilter!=='all'){
      const numId=imdbId.replace(/^tt0*/i,'')||'0';
      const restUrl=type==='series'
        ?`https://rest.opensubtitles.org/search/episode-${ep}/imdbid-${numId}/season-${season}/sublanguageid-${langFilter}`
        :`https://rest.opensubtitles.org/search/imdbid-${numId}/sublanguageid-${langFilter}`;
      for(let attempt=1;attempt<=2;attempt++){
        try{
          const rr=await subHttpGet(restUrl,'TemporaryUserAgent');
          if(rr?.ok){
            Subtitles.fromOpenSubtitlesRest(parseJson(rr.text),{imdbId,langFilter,type}).forEach(pushSub);
            break;
          }
          if(rr?.status!==503)break;
        }catch{break}
      }
    }
  }

  // Order: the provider's own files, the selected language, trailers/clips last, then the release name closest to the playing title
  const pref=langFilter!=='all'?langFilter:store.get('subLangPref','ara','string');
  const collected=Subtitles.rank(collector.items,{pref,reference:cur?.file||cur?.name||''});

  if(cur?.id!==forId)return;
  subState.results=collected;
  if(collected.length)await idbCache.set(subCacheKey,collected);
  logApp('INFO',`Found ${collected.length} online subtitles${imdbId?' for '+imdbId:''}`);
  renderSubResultsList();
}

async function searchOnlineSubtitles(){
  const q=$('#subQuery').value.trim();
  const type=$('#subType').value;
  const season=Math.max(1,Number($('#subSeason').value)||1);
  const ep=Math.max(1,Number($('#subEp').value)||1);
  const langFilter=$('#subLang').value;
  const forId=cur?.id;
  store.set('subLang',langFilter);
  if(langFilter!=='all')store.set('subLangPref',langFilter);
  $('#subErr').textContent='';

  if(!q){$('#subErr').textContent='Enter a movie/series title or IMDb ID (e.g. tt1375666).';return}
  $('#subSearchBtn').disabled=true;$('#subSearchBtn').textContent='Searching…';
  try{
    if(/^tt\d+$/i.test(q)){
      subState.imdbId=q.toLowerCase();
      subState.matches=[];
      $('#subMatches').innerHTML='';
      await fetchSubsForImdb(subState.imdbId,type,season,ep,langFilter);
      return;
    }
    const cmCacheKey=`subCm:${type}:${q.toLowerCase()}`;
    let cachedMatches=await idbCache.get(cmCacheKey);
    if(cur?.id!==forId)return;
    if(cachedMatches?.length){
      subState.matches=cachedMatches;
    }else{
      const cmUrl=`https://v3-cinemeta.strem.io/catalog/${type}/top/search=${encodeURIComponent(q)}.json`;
      logApp('INFO',`Looking up title "${q}" (${type})`,cmUrl);
      const cmRes=await subHttpGet(cmUrl,SUB_BROWSER_UA);
      if(cur?.id!==forId)return;
      const cmBody=cmRes?.ok?parseJson(cmRes.text):undefined;
      if(cmBody===null)throw Error('The title lookup service sent an unreadable answer. Try again in a moment.');
      const metas=toArray(cmBody?.metas).filter(m=>m?.imdb_id||/^tt\d+/.test(m?.id||''));
      subState.matches=metas.slice(0,10).map(m=>({
        imdbId:m.imdb_id||m.id,
        name:m.name,
        year:String(m.releaseInfo||'').slice(0,4)
      }));
      if(subState.matches.length)await idbCache.set(cmCacheKey,subState.matches);
    }
    if(!subState.matches.length){
      $('#subMatches').innerHTML='';
      subState.imdbId='';
      await fetchSubsForImdb('',type,season,ep,langFilter);
      if(!subState.results.length)$('#subErr').textContent=`Could not find IMDb match for "${q}". Try simplifying the title (English/original title) or entering an IMDb ID like tt0468569.`;
      return;
    }
    // Prefer exact year match if cur.year is known
    let picked=subState.matches[0];
    if(cur?.year){
      const byYr=subState.matches.find(m=>m.year===String(cur.year));
      if(byYr)picked=byYr;
    }
    subState.imdbId=picked.imdbId;
    renderSubTitleMatches();
    await fetchSubsForImdb(subState.imdbId,type,season,ep,langFilter);
  }catch(err){
    logApp('ERROR','Subtitle search failed',err.message);
    $('#subErr').textContent='Subtitle search error: '+err.message;
  }finally{
    $('#subSearchBtn').disabled=false;$('#subSearchBtn').textContent='Search';
  }
}

function renderSubTitleMatches(){
  $('#subMatches').innerHTML=subState.matches.map(m=>`<button class="g ${m.imdbId===subState.imdbId?'on':''}" data-imdb="${esc(m.imdbId)}" title="${esc(m.name)}"><bdi class="gn">${esc(m.name)}</bdi>${m.year?`<span>${esc(m.year)}</span>`:''}</button>`).join('');
}

async function selectSubtitleItem(item,autoClose=false){
  if(!item)return;
  const forId=cur?.id;
  $('#subErr').textContent='';
  if(item.hlsIdx!==undefined&&hls){
    subState.cues=[];subState.enabled=true;subState.activeId=item.id;subState.label=item.langLabel;
    hls.subtitleTrack=item.hlsIdx;
    $('#subOv').innerHTML='';
    updateSubBtnLabel();
    $('#subActiveInfo').textContent=`Active: ${item.fileName}`;
    renderSubResultsList();
    showSeekHud(`CC: ${item.langLabel}`);
    if(autoClose&&isDialogOpen($('#subDlg')))closeDialogModal($('#subDlg'));
    return;
  }
  try{
    const cueCacheKey=`subCues:${item.id}`;
    const cachedCues=await idbCache.get(cueCacheKey);
    if(cur?.id!==forId)return; // another title started meanwhile: these subtitles are not for it
    if(Array.isArray(cachedCues)&&cachedCues.length&&cachedCues.every(c=>c&&typeof c.text==='string'&&Number.isFinite(c.start)&&Number.isFinite(c.end))){
      activateSubtitleCues(cachedCues,item.langLabel,item.lang,item.id,autoClose);
      logApp('INFO',`Loaded cached subtitle "${item.fileName}" (${cachedCues.length} cues)`);
      return;
    }
    $('#subActiveInfo').textContent=`Downloading ${item.langLabel} subtitle…`;
    let res=await subHttpGet(item.url,SUB_BROWSER_UA,item.encoding||item.lang);
    if((!res?.ok||!res.text?.trim())&&item.fallbackUrl){
      res=await subHttpGet(item.fallbackUrl,'TemporaryUserAgent',item.encoding||item.lang);
    }
    if(cur?.id!==forId)return;
    if(!res?.ok)throw Error(`Download returned HTTP ${res?.status||'error'}`);
    const cues=Subtitles.parse(res.text);
    if(cues.length)await idbCache.set(cueCacheKey,cues);
    if(cur?.id!==forId)return;
    activateSubtitleCues(cues,item.langLabel,item.lang,item.id,autoClose);
    logApp('INFO',`Loaded subtitle "${item.fileName}" (${item.langLabel}, ${cues.length} cues)`);
  }catch(err){
    logApp('ERROR','Failed to load subtitle track',err.message);
    $('#subErr').textContent='Could not load that subtitle: '+describeNetworkError(err)+' — try another release below.';
  }
}

async function translateActiveSubtitles(){
  if(subState.translating||!subState.cues.length)return;
  const targetIso3=$('#subTransLang').value;
  const langRow=SUB_LANGS.find(x=>x[0]===targetIso3);
  if(!langRow)return;
  const [,tl,fullName]=langRow;
  const shortName=fullName.split(' (')[0];
  const forId=cur?.id;
  subState.translating=true;
  $('#subTransBtn').disabled=true;
  $('#subErr').textContent='';
  try{
    const srcCues=subState.cues.map(c=>({...c}));
    const batches=Subtitles.translationBatches(srcCues);
    let done=0;
    const translateBatch=async batch=>{
      const packed=Subtitles.packBatch(batch);
      const u=`https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(packed)}`;
      const res=await subHttpGet(u,SUB_BROWSER_UA);
      if(!res?.ok)throw Error(`Translation HTTP ${res?.status}`);
      const j=parseJson(res.text);
      if(j===null)throw Error('The translation service sent an unreadable answer');
      const texts=Subtitles.unpackBatch(batch,Subtitles.translatedText(j));
      batch.forEach((c,idx)=>{c.text=texts[idx]});
      done++;
      $('#subTransBtn').textContent=`${Math.round((done/batches.length)*100)}%`;
    };
    const concurrency=3;
    for(let i=0;i<batches.length;i+=concurrency){
      await Promise.all(batches.slice(i,i+concurrency).map(translateBatch));
      if(cur?.id!==forId)return; // title changed: drop the translation instead of showing it on the wrong film
    }
    activateSubtitleCues(srcCues,`${shortName} (Auto)`,targetIso3,`trans:${targetIso3}`);
    logApp('INFO',`Auto-translated ${srcCues.length} subtitle cues to ${shortName}`);
  }catch(err){
    logApp('ERROR','Subtitle auto-translation failed',err.message);
    $('#subErr').textContent='Auto-translate failed: '+describeNetworkError(err);
  }finally{
    subState.translating=false;
    $('#subTransBtn').disabled=false;
    $('#subTransBtn').textContent='Translate';
  }
}

function openSubDialog(){
  $('#subErr').textContent='';
  syncHlsSubtitleList();
  if(cur){
    const cleaned=Subtitles.cleanTitle(cur);
    const isEp=cur.kind==='episode'||/\bS\d{1,2}[\s._\-]*E\d{1,3}\b/i.test(cur.name||'');
    $('#subType').value=isEp?'series':'movie';
    $('#subSeRow').hidden=!isEp;
    if(isEp){
      const m=(cur.name||'').match(/\bS(\d{1,2})[\s._\-]*E(\d{1,3})\b/i);
      $('#subSeason').value=cur.seasonNum||(m?Number(m[1]):1);
      $('#subEp').value=cur.epNum||(m?Number(m[2]):1);
    }
    const prevAuto=$('#subQuery').dataset.forId;
    if(prevAuto!==cur.id){
      $('#subQuery').value=cleaned;
      $('#subQuery').dataset.forId=cur.id;
      subState.results=[];subState.matches=[];subState.imdbId='';
      $('#subMatches').innerHTML='';
    }
  }
  if(!isDialogOpen($('#subDlg')))openDialogModal($('#subDlg'),$('#subSearchBtn'));
  if(cur&&!subState.results.length&&$('#subQuery').value.trim())searchOnlineSubtitles();
  else renderSubResultsList();
}

// Populate language dropdowns (60+ languages + All Languages) & subtitle color swatches
{
  const savedSubLang=store.get('subLang','all','string');
  $('#subLang').innerHTML=`<option value="all">All Languages</option>`+SUB_LANGS.map(([c,,lbl])=>`<option value="${c}">${esc(lbl)}</option>`).join('');
  if([...$('#subLang').options].some(o=>o.value===savedSubLang))$('#subLang').value=savedSubLang;
  $('#subTransLang').innerHTML=SUB_LANGS.map(([c,,lbl])=>`<option value="${c}">${esc(lbl)}</option>`).join('');
  $('#subTransLang').value=store.get('subLangPref','ara','string');
  $('#subColorPresets').innerHTML=SUB_COLOR_PRESETS.map(([hex,name])=>`<button type="button" class="csw" data-c="${hex}" title="${name}" aria-label="${name}" style="background:${hex}"></button>`).join('');
  applySubAppearance();
  if([...$('#subSizeSel').options].some(o=>Number(o.value)===subState.size))$('#subSizeSel').value=String(subState.size);
}

$('#subColorPresets').onclick=e=>{
  const b=e.target.closest('[data-c]');if(!b)return;
  subState.color=b.dataset.c;applySubAppearance();
};
$('#subColorPick').oninput=e=>{subState.color=e.target.value;applySubAppearance()};
$('#subBgMode').onchange=e=>{subState.bgAlpha=Number(e.target.value);applySubAppearance()};
$('#subBgPick').oninput=e=>{subState.bgColor=e.target.value;applySubAppearance()};

$('#subBtn').onclick=openSubDialog;
$('#subCloseBtn').onclick=()=>closeDialogModal($('#subDlg'));
$('#subOffBtn').onclick=()=>clearSubtitles(false);
$('#subType').onchange=()=>{const isS=$('#subType').value==='series';$('#subSeRow').hidden=!isS};
$('#subSearchBtn').onclick=searchOnlineSubtitles;
$('#subQuery').onkeydown=e=>{if(e.key==='Enter'&&!tvMode){e.preventDefault();searchOnlineSubtitles()}};
$('#subLang').onchange=async()=>{
  const lf=$('#subLang').value;
  store.set('subLang',lf);
  if(lf!=='all'){
    store.set('subLangPref',lf);
    $('#subTransLang').value=lf;
    if(subState.imdbId&&!subState.results.some(r=>r.lang===lf&&r.source==='OpenSubtitles+')){
      await fetchSubsForImdb(subState.imdbId,$('#subType').value,Math.max(1,Number($('#subSeason').value)||1),Math.max(1,Number($('#subEp').value)||1),lf);
      return;
    }
  }
  renderSubResultsList();
};
$('#subMatches').onclick=async e=>{
  const b=e.target.closest('[data-imdb]');if(!b)return;
  subState.imdbId=b.dataset.imdb;
  renderSubTitleMatches();
  await fetchSubsForImdb(subState.imdbId,$('#subType').value,Math.max(1,Number($('#subSeason').value)||1),Math.max(1,Number($('#subEp').value)||1),$('#subLang').value);
};
$('#subResults').onclick=e=>{
  if(e.target.closest('[data-sub-show-all]')){$('#subLang').value='all';renderSubResultsList();return}
  const row=e.target.closest('.subitem');if(!row)return;
  const item=($('#subResults')._shown||[])[Number(row.dataset.subIdx)];
  selectSubtitleItem(item,false);
};
$('#subResults').ondblclick=e=>{
  const row=e.target.closest('.subitem');if(!row)return;
  const item=($('#subResults')._shown||[])[Number(row.dataset.subIdx)];
  selectSubtitleItem(item,true);
};
$('#subDelayMinus').onclick=()=>adjustSubDelay(-0.5);
$('#subDelayPlus').onclick=()=>adjustSubDelay(0.5);
$('#subDelayReset').onclick=()=>adjustSubDelay(null);
$('#subSizeSel').onchange=()=>applySubSize($('#subSizeSel').value);
$('#subTransBtn').onclick=translateActiveSubtitles;
$('#subLoadFileBtn').onclick=()=>$('#subFileInput').click();
$('#subFileInput').onchange=async e=>{
  const f=e.target.files?.[0];if(!f)return;
  try{
    const buf=await f.arrayBuffer();
    const txt=decodeClientBuffer(buf,store.get('subLangPref','ara','string'));
    const cues=Subtitles.parse(txt);
    activateSubtitleCues(cues,f.name.slice(0,22),'local','local:'+f.name);
    logApp('INFO',`Loaded local subtitle file "${f.name}" (${cues.length} cues)`);
  }catch(err){$('#subErr').textContent=err.message}
  e.target.value='';
};

$('#playPauseBtn').onclick=()=>{
  if(!cur)return;
  const v=$('#v');
  if(v.paused){v.play().catch(()=>setPlayPauseLabel(v.paused));showSeekHud('Playing')}
  else{v.pause();showSeekHud('Paused')}
  setPlayPauseLabel(v.paused); // the media events confirm it, but the button must not trail the click by a task
};
$('#seekBackBtn').onclick=()=>seekBy(-10);
$('#seekFwdBtn').onclick=()=>seekBy(10);
$('#restartBtn').onclick=()=>{
  if(!cur?.isVod)return;
  play(cur,{fromStart:true});
};
$('#openSeriesCurBtn').onclick=()=>{
  if(cur?.kind!=='episode')return;
  const parent=Core.Catalog.seriesOfEpisode(catalog.series,cur);
  if(parent){sec='series';openSeries(parent)}
};
// The next-episode buttons (the now-playing actions, the fullscreen bar, the phone overlay's mirror of the first) exist while the open title is an
// episode with one after it. An episode resumed from the history may be playing before its series' episodes are known: ensureSeriesEpisodes loads them.
function nextEpisodeOf(item){return Core.Catalog.nextEpisode(Core.Catalog.seriesOfEpisode(catalog.series,item),item)}
function syncNextEpisodeButtons(){
  const has=Boolean(nextEpisodeOf(cur));
  $('#nextEpBtn').hidden=!has;
  $('#fsNextBtn').hidden=!has;
}
function playNextEpisode(){
  const next=nextEpisodeOf(cur);
  if(!next)return false;
  logApp('INFO',`Next episode "${next.name}"`);
  play(next);
  showSeekHud(`Next episode: ${String(next.name||'').split(' · ')[0].slice(0,24)}`);
  return true;
}
$('#nextEpBtn').onclick=playNextEpisode;
function closePlayer(){
  if(!cur)return;
  playGen++; // anything still in flight for this title (library load, engine events, supervisor timers) is now stale
  updatePlaybackProgress(true);
  persistWatchNow();
  if(isFullscreen())exitFullscreenMode();
  const prevId=cur.id;
  stopSupervisor();
  cancelReconnect();reconnects=0; // a reconnect that is waiting must not bring the title back
  teardown();
  releaseVideo();
  clearSubtitles(true);
  clearTimeout(seekHudTimer);
  $('#seekHud').classList.remove('show');
  cur=null;
  isStreamLoading=false;
  activeStep=-1;activeMode='';failStep=null;
  seekBurstDelta=0;seekBurstCount=0;seekBurstTarget=null;
  renderStageIdlePrompt();
  render();
  Events.emit('player:close');
  const row=prevId?cardOf(prevId):document.querySelector('#list .ch');
  if(row&&isElVisible(row))setTvFocus(row);
}
$('#closePlayerBtn').onclick=closePlayer;
// Intents sent by UI modules that do not call the player directly (e.g. the mobile controls overlay).
Events.on('player:retry',()=>{if(cur)play(cur)});
Events.on('player:seek-to',({time}={})=>seekTo(time));
Events.on('player:set-fullscreen',({on,lock}={})=>setFullscreen(on,{lock}));
// Back online after a failure that a retry can fix: try again without the viewer having to find the Retry button.
Events.on('net:online',()=>{if(cur&&$('#msg').dataset.state==='error'&&lastFailureRetryable)play(cur)});
function isFsCtrlVisible(){
  return Boolean(isFullscreen()&&$('#fsCtrlBar')?.classList.contains('show'));
}
const fsUi={}; // element refs and last written values: rewriting identical text/styles still invalidates layout on a TV
function setFsText(id,text){
  const slot=fsUi[id]||(fsUi[id]={el:document.getElementById(id),text:null});
  if(slot.el&&slot.text!==text){slot.text=text;slot.el.textContent=text}
}
function updateFsCtrlUI(){
  // The bar only exists in fullscreen (CSS) and showFsCtrlBar() refreshes it when it opens, so nothing is drawn while it is hidden.
  if(!Platform.profile.fullscreenBar||!isFullscreen())return;
  const v=$('#v');
  setFsText('fsTitle',cur?itemTitle(cur):'Nothing selected');
  const paused=Boolean(v?.paused);
  setFsText('fsPlayBtn',paused?'Play':'Pause');
  const playBtn=$('#fsPlayBtn'),playState=paused?'paused':'playing';
  if(playBtn.dataset.state!==playState)playBtn.dataset.state=playState; // the icon follows the state (CSS), the label is plain text
  $('#fsRestartBtn').hidden=!cur?.isVod;
  setFsText('fsSubLbl',subState.enabled&&(subState.cues.length||subState.activeId?.startsWith('hls:'))?(subState.label||'On'):'Subtitles');
  const pos=seekBurstTarget!==null&&(Date.now()-lastSeekAt)<750?seekBurstTarget:(Number(v?.currentTime)||0);
  const dur=Number(v?.duration)||0;
  let width,time;
  if(Number.isFinite(dur)&&dur>0){
    width=`${Math.min(100,Math.max(0,(pos/dur)*100))}%`;
    time=`${fmtTime(pos)} / ${fmtTime(dur)}`;
  }else{
    width=cur?'100%':'0%';
    time=cur?.isVod?fmtTime(pos):'LIVE';
  }
  const bar=$('#fsProgBar');
  if(bar.style.width!==width)bar.style.width=width;
  setFsText('fsTime',time);
}
function hideFsCtrlBar(){
  clearTimeout(fsCtrlTimer);
  $('#fsCtrlBar')?.classList.remove('show');
  if(isFullscreen()&&tvFocusedEl&&$('#fsCtrlBar')?.contains(tvFocusedEl)){
    tvFocusedEl.classList.remove('tv-focus');
    tvFocusedEl=$('#stage');
  }
}
function showFsCtrlBar(focusMode='keep'){
  if(!isFullscreen()||!Platform.profile.fullscreenBar)return;
  updateFsCtrlUI();
  const bar=$('#fsCtrlBar');
  if(!bar)return;
  bar.classList.add('show');
  if(focusMode==='timeline'){
    setTvFocus($('#fsProgWrap'));
  }else if(focusMode==='play'){
    setTvFocus($('#fsPlayBtn'));
  }else if(!tvFocusedEl||!bar.contains(tvFocusedEl)){
    setTvFocus($('#fsProgWrap'));
  }
  clearTimeout(fsCtrlTimer);
  const v=$('#v');
  if(v&&!v.paused){
    fsCtrlTimer=setTimeout(()=>{
      if(!$('#v')?.paused)hideFsCtrlBar();
    },4000);
  }
}
function toggleFsPlayAndBar(){
  if(!cur)return;
  const v=$('#v');
  if(v.paused){
    v.play().catch(()=>{});
    showSeekHud('Playing');
  }else{
    v.pause();
    showSeekHud('Paused');
  }
  showFsCtrlBar('play');
}
let fsSelfExit=false; // a document.exitFullscreen() started by the app is still in flight
function isFullscreen(){
  const el=document.fullscreenElement||document.webkitFullscreenElement;
  // The stage in browser fullscreen without its class is what a quick enter/leave pair leaves behind until syncStageFullscreen() undoes it.
  return document.body.classList.contains('stage-fs')||Boolean(el&&el!==document.getElementById('stage'));
}
function setMobileLandscape(on,lock=true){
  if(Platform.profile.lockLandscapeInFullscreen&&(lock||!on))NativeBridge.lockLandscape(on);
  if(Platform.isMobile)NativeBridge.setImmersive(on);
}
function leaveBrowserFullscreen(){
  fsSelfExit=true;
  try{document.exitFullscreen().catch(()=>{fsSelfExit=false})}catch{fsSelfExit=false}
}
/** The Fullscreen API answers later than the stage-fs class changes, so a quick enter/leave pair can leave the browser in the
 *  opposite state. After every change on either side the browser is brought in line with the class (the app's wish). */
function syncStageFullscreen(){
  if(tvMode||!Platform.profile.fullscreenApi)return;
  const stage=document.getElementById('stage');
  const wanted=document.body.classList.contains('stage-fs');
  if(wanted&&!document.fullscreenElement&&stage.requestFullscreen)stage.requestFullscreen().catch(()=>{});
  else if(!wanted&&document.fullscreenElement===stage)leaveBrowserFullscreen();
}
function exitFullscreenMode(){
  lastFsToggleAt=Date.now();
  hideFsCtrlBar();
  document.body.classList.remove('stage-fs');
  setMobileLandscape(false);
  if(document.fullscreenElement)leaveBrowserFullscreen();
  else if(document.webkitFullscreenElement&&document.webkitExitFullscreen){try{document.webkitExitFullscreen()}catch{}}
  $('#fs').textContent='Fullscreen';
  if(tvMode)setTvFocus($('#stage'));
  showSeekHud('Minimized');
  renderSubOverlayNow();
}
/** Applies an explicit fullscreen state at once. Only user toggles are debounced: an intent sent by another module
 *  (the mobile overlay turning the phone back within 300 ms) must never be swallowed. */
function setFullscreen(on,opts){
  if(Boolean(on)===isFullscreen())return;
  lastFsToggleAt=Date.now();
  if(!on){
    exitFullscreenMode();
    return;
  }
  pushTvBackHistory('fullscreen');
  document.body.classList.add('stage-fs');
  $('#fs').textContent='Exit Fullscreen';
  setMobileLandscape(true,opts?.lock!==false);
  syncStageFullscreen();
  showFsCtrlBar('timeline');
  showSeekHud('Fullscreen · Left/Right Seek Timeline · OK Pause/Controls · BACK Minimize');
  renderSubOverlayNow();
}
/** Key, tap or button: a double press must not enter and leave again. */
function toggleFullscreen(opts){
  if(Date.now()-lastFsToggleAt<300)return;
  setFullscreen(!isFullscreen(),opts);
}
/** Runs independent UI updates one after the other: if one throws (subtitles, progress, controls) the others still run. */
function isolated(...steps){
  for(const step of steps){
    try{step()}catch(err){SafetyNet.report(err,{source:'player'})}
  }
}
// Playback events never rebuild the list (up to 500 rows): the playing row's bar is updated in place by updatePlaybackProgress(),
// everything else is redrawn when a title opens or closes.
{
  const v=$('#v');
  v.volume=store.get('vol',1,'unit');
  const on=(type,...steps)=>v.addEventListener(type,()=>isolated(...steps));
  const refreshFsBar=()=>{if(isFsCtrlVisible())updateFsCtrlUI()};
  on('volumechange',()=>{if(!v.muted&&Number.isFinite(v.volume))store.set('vol',Math.round(v.volume*100)/100)});
  on('loadedmetadata',applyResumeIfNeeded,updateFsCtrlUI,renderSubOverlayNow);
  on('loadeddata',applyResumeIfNeeded,clearLoadingMsg,updateFsCtrlUI,renderSubOverlayNow);
  on('canplay',applyResumeIfNeeded,clearLoadingMsg,updateFsCtrlUI,renderSubOverlayNow);
  on('timeupdate',()=>{if(!v.paused&&v.readyState>=2)clearLoadingMsg()},()=>updatePlaybackProgress(false),refreshFsBar,renderSubOverlayNow);
  on('play',()=>setPlayPauseLabel(false),updateFsCtrlUI,()=>{if(isFsCtrlVisible())showFsCtrlBar(false)},ensureSubTicker,renderSubOverlayNow);
  on('playing',()=>setPlayPauseLabel(false),applyResumeIfNeeded,clearLoadingMsg,updateFsCtrlUI,ensureSubTicker,renderSubOverlayNow);
  on('pause',()=>setPlayPauseLabel(true),()=>updatePlaybackProgress(true),updateFsCtrlUI,()=>{if(isFullscreen())showFsCtrlBar(false)},renderSubOverlayNow);
  on('seeked',()=>{if(v.currentTime>=1)resumeApplied=true},()=>updatePlaybackProgress(true),updateFsCtrlUI,renderSubOverlayNow);
  on('ended',onPlaybackEnded);
  // One error path for every engine: hls.js recovers first, a step that is still starting hands over to the next engine,
  // and a stream that was already playing ends in the error card.
  on('error',()=>{
    if(!cur||!activeMode)return;
    const e=v.error;
    const reason=`${activeMode==='native'?'Native video':'Media element'} error ${e?.code||'?'}${e?.message?': '+e.message:''}`;
    if(activeMode==='hls'&&recoverMedia())return;
    if(isStreamLoading&&failStep)failStep(reason);else failPlayback(cur,reason);
  });
  // A buffering spell that never ends (dead connection) must not leave the spinner up forever.
  v.addEventListener('waiting',()=>{
    clearTimeout(stallTimer);
    if(!cur||isStreamLoading)return;
    const gen=playGen;
    stallTimer=setTimeout(()=>{if(gen===playGen&&cur&&!v.paused&&v.readyState<3)failPlayback(cur,`Playback stalled for ${SUPERVISOR.stallMs/1000} s`,gen)},SUPERVISOR.stallMs);
  });
  ['playing','canplay','seeked','pause','ended','emptied'].forEach(type=>v.addEventListener(type,()=>clearTimeout(stallTimer)));
  // A stream that plays on for RECONNECT.healthyMs has earned a fresh set of attempts; any buffering, emptying or error starts the count again.
  v.addEventListener('playing',()=>{clearTimeout(healthyTimer);healthyTimer=reconnects?setTimeout(()=>{healthyTimer=0;reconnects=0},RECONNECT.healthyMs):0});
  ['waiting','emptied','error'].forEach(type=>v.addEventListener(type,()=>{clearTimeout(healthyTimer);healthyTimer=0}));
  document.addEventListener('fullscreenchange',()=>{
    // Esc or a system gesture removes the class; an exit the app started itself is not the viewer leaving (a newer wish may stand)
    if(!document.fullscreenElement&&!tvMode&&!fsSelfExit)document.body.classList.remove('stage-fs');
    fsSelfExit=false;
    syncStageFullscreen();
    $('#fs').textContent=isFullscreen()?'Exit Fullscreen':'Fullscreen';
    if(slTextTrack)slTextTrack.mode=document.fullscreenElement===v&&subState.enabled&&subState.cues.length?'showing':'hidden';
    renderSubOverlayNow();
  });
  // Progress reaches storage whenever the page may disappear (close, TV standby, Android backgrounding).
  const flushProgress=()=>{updatePlaybackProgress(true);flushWatchSave()};
  window.addEventListener('beforeunload',flushProgress);
  window.addEventListener('pagehide',flushProgress);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)flushProgress()});
}
const typingPace=Core.Search.typingPace(SEARCH_DEBOUNCE);
/** The search for what has been typed so far: the pause after the last key is over, or the on-screen keyboard closes first (closeVirtualKeyboard). */
function runSearch(){
  clearTimeout(qTimer);qTimer=null;
  if($('#q').value.trim()){
    if(sec==='history')sec='vod';
    groupBySec[sec]='All';
  }
  const t0=performance.now();
  render();
  typingPace.rendered(performance.now()-t0);
  $('#list').scrollTop=0;
  if(tvMode)settleTvFocus(); // drawn again and scrolled to the top: a ring that was left on a card below the first screen is brought back
}
$('#q').oninput=()=>{
  clearTimeout(qTimer);
  qTimer=setTimeout(runSearch,typingPace.key(performance.now())); // latest keystroke wins: the timer restarts on every input and render() reads the current text
};
$('#fs').onclick=toggleFullscreen;
$('#fsPlayBtn').onclick=e=>{e.stopPropagation();toggleFsPlayAndBar()};
$('#fsBackBtn').onclick=e=>{e.stopPropagation();seekBy(-10,false);showFsCtrlBar('keep')};
$('#fsFwdBtn').onclick=e=>{e.stopPropagation();seekBy(10,false);showFsCtrlBar('keep')};
$('#fsSubBtn').onclick=e=>{e.stopPropagation();openSubDialog()};
$('#fsRestartBtn').onclick=e=>{e.stopPropagation();if(cur?.isVod){play(cur,{fromStart:true});showFsCtrlBar('play')}};
$('#fsExitBtn').onclick=e=>{e.stopPropagation();exitFullscreenMode()};
$('#fsNextBtn').onclick=e=>{
  e.stopPropagation();
  if(!playNextEpisode())return;
  showFsCtrlBar(nextEpisodeOf(cur)?'keep':'play'); // the button is gone after the last episode: the ring goes to Play
};
$('#fsProgWrap').onclick=e=>{
  e.stopPropagation();
  const v=$('#v');
  if(!cur||!Number.isFinite(v.duration)||v.duration<=0)return;
  const r=e.currentTarget.getBoundingClientRect();
  const pct=Math.max(0,Math.min(1,(e.clientX-r.left)/r.width));
  v.currentTime=pct*v.duration;
  updateFsCtrlUI();
  showFsCtrlBar('timeline');
};
$('#stage').addEventListener('mousemove',()=>{if(isFullscreen())showFsCtrlBar('keep')});
$('#stage').onclick=e=>{
  if(e.target.closest('button')||e.target.closest('#fsCtrlBar'))return;
  if(isFullscreen()){toggleFsPlayAndBar();return}
  if(tvMode&&cur)toggleFullscreen();
};

// --- On-Screen Virtual Keyboard & TV Select Option Picker ---
const vkState={target:null,mode:'lower',lang:'en',showPw:false};
const VK_ROWS={
  en_lower:[
    ['a','b','c','d','e','f'],
    ['g','h','i','j','k','l'],
    ['m','n','o','p','q','r'],
    ['s','t','u','v','w','x'],
    ['y','z','1','2','3','4'],
    ['5','6','7','8','9','0']
  ],
  en_upper:[
    ['A','B','C','D','E','F'],
    ['G','H','I','J','K','L'],
    ['M','N','O','P','Q','R'],
    ['S','T','U','V','W','X'],
    ['Y','Z','1','2','3','4'],
    ['5','6','7','8','9','0']
  ],
  sym:[
    ['1','2','3','4','5','6'],
    ['7','8','9','0',':','/'],
    ['.','-','_','@','?','='],
    ['&','+','#','!','%','*'],
    ['(',')','[',']','~',','],
    ['http://','https://',':2095',':8080','.m3u8','.com']
  ],
  ar:[
    ['ا','ب','ت','ث','ج','ح'],
    ['خ','د','ذ','ر','ز','س'],
    ['ش','ص','ض','ط','ظ','ع'],
    ['غ','ف','ق','ك','ل','م'],
    ['ن','ه','و','ي','ة','ى'],
    ['أ','إ','ء','ؤ','ئ','لا']
  ]
};
function getQuickChipsForInput(el){
  if(!el)return[];
  const id=el.id||'';
  if(id==='xs'){
    return[DEFAULT_XT_SERVER,'http://','https://',':2095',':8080',':80',':8880',':25461','.pro','.com','.net','.org','.tv','/',':','.','-','_'];
  }
  if(id==='url'||id==='proxyUrl'){
    return['http://','https://',':8080',':80',':8880',':25461','.com','.net','.org','.tv','.m3u8','.m3u','/',':','.','-','_','?','=','&'];
  }
  if(id==='xu'){
    return[DEFAULT_XT_USER,'@','.','_','-','!','#','$','%','&','*','+'];
  }
  if(id==='xp'){
    return['@','.','_','-','!','#','$','%','&','*','+','123'];
  }
  if(id==='m3uPaste'){
    return['#EXTM3U\n','#EXTINF:-1,','http://','https://','.m3u8','.ts','\n',':','/','.','-'];
  }
  return['4K','FHD','HD','AR','EN','VIP','SPORT','MOVIES','SERIES','2025','2026'];
}
function getLabelForInput(el){
  if(!el)return'Input';
  if(el.id==='q')return'Search Library';
  // The field's name, without the help in brackets that follows it ("TV Companion Proxy (Optional ...)"): it is the keyboard's title.
  const name=text=>text.replace(/\s*\(.*$/,'').trim();
  const wrap=el.closest('.input-with-kbd')||el;
  const prev=wrap.previousElementSibling;
  if(prev&&prev.tagName==='LABEL')return name(prev.textContent);
  const parentLbl=el.closest('div')?.querySelector('label');
  if(parentLbl)return name(parentLbl.textContent);
  return el.placeholder||el.getAttribute('aria-label')||'Input';
}
const SVG_IC={
  bksp:'<svg class="ic" viewBox="0 0 24 24"><path d="M21 4H8l-7 8 7 8h13a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z"/><line x1="18" y1="9" x2="12" y2="15"/><line x1="12" y1="9" x2="18" y2="15"/></svg>',
  clear:'<svg class="ic" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>',
  space:'<svg class="ic" viewBox="0 0 24 24"><path d="M4 13v4h16v-4"/></svg>',
  shift:'<svg class="ic" viewBox="0 0 24 24"><path d="M12 3l8 9h-5v8H9v-8H4l8-9z"/></svg>',
  globe:'<svg class="ic" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>'
};
function updateVkPreview(){
  const el=vkState.target;
  if(!el)return;
  const val=String(el.value||'');
  const isPw=el.type==='password';
  $('#vkTogglePw').hidden=!isPw;
  if(isPw)$('#vkTogglePw').textContent=vkState.showPw?'Hide':'Show';
  const disp=isPw&&!vkState.showPw?'•'.repeat(val.length):val;
  $('#vkPreviewTxt').textContent=disp;
  keepVkCaretInView();
}
// A value longer than the preview scrolls it, so the end of what was typed (the caret) always shows.
function keepVkCaretInView(){
  const box=$('#vkPreview'),caret=box&&box.querySelector('.vk-caret');
  if(!caret||!box.clientWidth)return;
  const r=caret.getBoundingClientRect(),b=box.getBoundingClientRect(),left=b.left+box.clientLeft,right=left+box.clientWidth,pad=12;
  if(r.right>right-pad)box.scrollLeft+=r.right-right+pad;
  else if(r.left<left+pad)box.scrollLeft-=left+pad-r.left;
}
function applyVkInputChange(nextVal){
  const el=vkState.target;
  if(!el)return;
  if(el.type==='number'){
    const n= parseInt(String(nextVal).replace(/[^\d-]/g,''),10);
    el.value=Number.isFinite(n)?String(Math.max(Number(el.min)||1,n)):'1';
  }else{
    el.value=nextVal;
  }
  updateVkPreview();
  el.dispatchEvent(new Event('input',{bubbles:true}));
  el.dispatchEvent(new Event('change',{bubbles:true}));
}
function renderVirtualKeyboard(preserveKeyId=''){
  const el=vkState.target;
  if(!el)return;
  $('#vkTitle').textContent=getLabelForInput(el);
  updateVkPreview();
  const isNum=el.type==='number';
  const quickRow=$('#vkQuickRow');
  if(isNum){
    quickRow.innerHTML=['1','2','3','4','5','6','7','8','9','10','12','15','20'].map(c=>`<button type="button" class="vk-btn chip" data-vk-set="${esc(c)}">#${esc(c)}</button>`).join('');
    $('#vkGrid').innerHTML=`
      <div class="vk-row">
        ${['1','2','3','4','5'].map(k=>`<button type="button" class="vk-btn" data-vk-char="${k}">${k}</button>`).join('')}
      </div>
      <div class="vk-row">
        ${['6','7','8','9','0'].map(k=>`<button type="button" class="vk-btn" data-vk-char="${k}">${k}</button>`).join('')}
      </div>
      <div class="vk-row">
        <button type="button" class="vk-btn act" data-vk-act="dec">-1</button>
        <button type="button" class="vk-btn act" data-vk-act="inc">+1</button>
        <button type="button" class="vk-btn act" data-vk-act="bksp">${SVG_IC.bksp}Delete</button>
        <button type="button" class="vk-btn act" data-vk-act="clear">${SVG_IC.clear}Clear</button>
        <button type="button" class="vk-btn pri wide" data-vk-act="done">${UI.ico('check')}Done</button>
      </div>`;
  }else{
    const chips=getQuickChipsForInput(el);
    quickRow.innerHTML=chips.map(c=>`<button type="button" class="vk-btn chip" data-vk-char="${esc(c)}">${esc(c.replace(/\n/g,'\\n'))}</button>`).join('');
    const layoutKey=vkState.mode==='sym'?'sym':(vkState.lang==='ar'?'ar':(vkState.mode==='upper'?'en_upper':'en_lower'));
    const rows=VK_ROWS[layoutKey]||VK_ROWS.en_lower;
    const rowsHtml=rows.map(r=>`<div class="vk-row">${r.map(k=>`<button type="button" class="vk-btn" data-vk-char="${esc(k)}">${esc(k)}</button>`).join('')}</div>`).join('');
    const shiftLbl=vkState.mode==='upper'?`${SVG_IC.shift}CAPS`:`${SVG_IC.shift}Shift`;
    const symLbl=vkState.mode==='sym'?'ABC':'#+= 123';
    const langLbl=vkState.lang==='ar'?`${SVG_IC.globe}EN`:`${SVG_IC.globe}عربي`;
    const bottomRow=`<div class="vk-row">
      <button type="button" class="vk-btn act" data-vk-act="shift">${shiftLbl}</button>
      <button type="button" class="vk-btn act" data-vk-act="sym">${symLbl}</button>
      <button type="button" class="vk-btn act" data-vk-act="lang">${langLbl}</button>
      <button type="button" class="vk-btn act" data-vk-char=" ">${SVG_IC.space}Space</button>
      <button type="button" class="vk-btn act" data-vk-act="bksp">${SVG_IC.bksp}Delete</button>
      <button type="button" class="vk-btn pri" data-vk-act="done">${UI.ico('check')}Done</button>
    </div>`;
    $('#vkGrid').innerHTML=rowsHtml+bottomRow;
  }
  if(preserveKeyId){
    const btn=$(`#vkbdDlg [data-vk-act="${preserveKeyId}"]`)||$('#vkbdDlg .vk-btn');
    if(btn)setTvFocus(btn);
  }
}
function openVirtualKeyboard(el){
  if(!el)return;
  vkState.target=el;
  vkState.showPw=false;
  if(vkState.mode==='sym')vkState.mode='lower';
  const isSearch=el.id==='q';
  if(isSearch){
    if(sec==='history')sec='vod';
    groupBySec={live:'All',vod:'All',series:'All',history:'All'};
    activeSeries=null;
  }
  document.body.classList.toggle('search-kbd-open',isSearch);
  $('#vkbdDlg').classList.toggle('search-dock',isSearch);
  if(isSearch)render();
  renderVirtualKeyboard();
  const initialBtn=$('#vkGrid .vk-row .vk-btn')||$('#vkDoneTopBtn');
  openDialogModal($('#vkbdDlg'),initialBtn);
  keepVkCaretInView();
}
function closeVirtualKeyboard(submit=false){
  const target=vkState.target;
  const wasSearch=document.body.classList.contains('search-kbd-open');
  document.body.classList.remove('search-kbd-open');
  $('#vkbdDlg').classList.remove('search-dock');
  // A letter just typed has its search now, while the ring is still in the keyboard: a search that ran after the hand-back would scroll the list from under the ring.
  if(wasSearch&&!submit&&qTimer!==null)try{runSearch()}catch(err){SafetyNet.report(err,{source:'search'})} // Back must close the keyboard whatever the search does
  closeDialogModal($('#vkbdDlg'));
  if(wasSearch)render();
  if(target&&isElVisible(target))setTvFocus(target);
  if(submit&&target&&target.id==='q'){
    clearTimeout(qTimer);qTimer=null;
    render();
    $('#list').scrollTop=0;
    const firstMatch=document.querySelector('#list .ch');
    if(firstMatch&&isElVisible(firstMatch))setTvFocus(firstMatch);
  }else if(submit&&target&&target.id==='subQuery'){
    searchOnlineSubtitles();
  }
}
$('#vkTogglePw').onclick=()=>{vkState.showPw=!vkState.showPw;updateVkPreview()};
$('#vkDoneTopBtn').onclick=()=>closeVirtualKeyboard(true);
$('#vkNativeBtn').onclick=()=>{
  const target=vkState.target;
  closeDialogModal($('#vkbdDlg'));
  if(target){
    allowNativeInputFocus=true;
    target.focus();
    try{target.click()}catch{}
    setTimeout(()=>{allowNativeInputFocus=false},400);
  }
};
$('#vkbdDlg').onclick=e=>{
  const b=e.target.closest('button');
  if(!b||!vkState.target)return;
  const curVal=String(vkState.target.value||'');
  if(b.dataset.vkSet!==undefined){
    applyVkInputChange(b.dataset.vkSet);
    setTvFocus(b);
    return;
  }
  if(b.dataset.vkChar!==undefined){
    const ch=b.dataset.vkChar;
    applyVkInputChange(vkState.target.type==='number'?curVal+ch:curVal+ch);
    setTvFocus(b);
    return;
  }
  const act=b.dataset.vkAct;
  if(!act)return;
  if(act==='bksp'){applyVkInputChange(curVal.slice(0,-1));setTvFocus(b)}
  else if(act==='clear'){applyVkInputChange('');setTvFocus(b)}
  else if(act==='inc'){applyVkInputChange(String((Number(curVal)||1)+1));setTvFocus(b)}
  else if(act==='dec'){applyVkInputChange(String(Math.max(1,(Number(curVal)||1)-1)));setTvFocus(b)}
  else if(act==='shift'){vkState.mode=vkState.mode==='upper'?'lower':'upper';renderVirtualKeyboard('shift')}
  else if(act==='sym'){vkState.mode=vkState.mode==='sym'?'lower':'sym';renderVirtualKeyboard('sym')}
  else if(act==='lang'){vkState.lang=vkState.lang==='ar'?'en':'ar';vkState.mode='lower';renderVirtualKeyboard('lang')}
  else if(act==='done'){closeVirtualKeyboard(true)}
};
$('#qKbdBtn').onclick=()=>openVirtualKeyboard($('#q'));
$('#railSearchBtn').onclick=()=>openVirtualKeyboard($('#q'));
document.querySelectorAll('[data-kbd-for]').forEach(btn=>{
  btn.onclick=()=>{
    const el=document.getElementById(btn.dataset.kbdFor);
    if(el)openVirtualKeyboard(el);
  };
});

// Intercept text input clicks when TV Mode is active to show On-Screen Keyboard
document.addEventListener('click',e=>{
  if(!tvMode||allowNativeInputFocus)return;
  const inp=e.target.closest('input,textarea');
  if(inp&&!['file','color','checkbox','radio','hidden'].includes(inp.type)&&!isDialogOpen($('#vkbdDlg'))){
    e.preventDefault();
    inp.blur();
    openVirtualKeyboard(inp);
    return;
  }
  const sel=e.target.closest('select');
  if(sel&&!isDialogOpen($('#tvSelectDlg'))){
    e.preventDefault();
    sel.blur();
    openTvSelectPicker(sel);
  }
},true);
document.addEventListener('mousedown',e=>{
  if(!tvMode)return;
  const sel=e.target.closest('select');
  if(sel&&!isDialogOpen($('#tvSelectDlg'))){
    e.preventDefault();
    openTvSelectPicker(sel);
  }
},true);

let activeSelectEl=null;
function openTvSelectPicker(sel){
  if(!sel)return;
  activeSelectEl=sel;
  const lbl=getLabelForInput(sel)||sel.getAttribute('aria-label')||'Select Option';
  $('#tvSelectTitle').textContent=lbl;
  const opts=[...sel.options];
  $('#tvSelectList').innerHTML=opts.map((o,i)=>`<button type="button" class="tv-opt ${o.value===sel.value?'on':''}" data-tv-opt-idx="${i}"><span>${esc(o.textContent)}</span>${o.value===sel.value?UI.ico('check'):''}</button>`).join('');
  const activeBtn=$('#tvSelectList .tv-opt.on')||$('#tvSelectList .tv-opt')||$('#tvSelectClose');
  openDialogModal($('#tvSelectDlg'),activeBtn);
}
$('#tvSelectList').onclick=e=>{
  const b=e.target.closest('[data-tv-opt-idx]');
  if(!b||!activeSelectEl)return;
  const opt=activeSelectEl.options[Number(b.dataset.tvOptIdx)];
  if(opt){
    activeSelectEl.value=opt.value;
    activeSelectEl.dispatchEvent(new Event('change',{bubbles:true}));
  }
  const prevSel=activeSelectEl;
  activeSelectEl=null;
  closeDialogModal($('#tvSelectDlg'));
  if(prevSel&&isElVisible(prevSel))setTvFocus(prevSel);
};
$('#tvSelectClose').onclick=()=>{
  const prevSel=activeSelectEl;
  activeSelectEl=null;
  closeDialogModal($('#tvSelectDlg'));
  if(prevSel&&isElVisible(prevSel))setTvFocus(prevSel);
};
$('#tvExitCancel').onclick=()=>closeDialogModal($('#tvExitDlg'));
$('#tvExitConfirm').onclick=()=>{
  closeDialogModal($('#tvExitDlg'));
  if(window.webOS&&typeof window.webOS.platformBack==='function')window.webOS.platformBack();
  else window.close();
};

// --- TV Mode & 5-Way Spatial D-Pad Remote Controller Navigation ---
// checkVisibility() (Chromium 105+) answers "rendered and not visibility:hidden" without building a computed-style object.
const HAS_CHECK_VISIBILITY=typeof Element.prototype.checkVisibility==='function';
/** The element's rect when it can be seen and focused (enabled, no [hidden] ancestor, rendered, not visibility:hidden), else null. */
function visibleRect(el){
  if(!el||el.disabled||el.hidden||el.closest('[hidden]'))return null;
  if(HAS_CHECK_VISIBILITY){
    if(!el.checkVisibility({checkVisibilityCSS:true}))return null;
  }else{
    const st=getComputedStyle(el);
    if(st.display==='none'||st.visibility==='hidden')return null;
  }
  const r=el.getBoundingClientRect();
  return r.width>0&&r.height>0?r:null;
}
function isElVisible(el){return visibleRect(el)!==null}
/** Where the remote lands when nothing sensible has the focus: the open title's card, the hero, the first card, a category chip, the rail, Settings. */
function defaultTvFocus(){
  for(const sel of['#list .ch.on','#list [data-hero="play"]','#list .ch','#groups .g.on','#groups .g','#rail .sec.on','#settingsBtn']){
    const el=document.querySelector(sel);
    if(el&&isElVisible(el))return el;
  }
  return null;
}
/** Whether the ring can be seen: rendered and not hidden. Unlike isElVisible it ignores [disabled]: a button that is busy still shows the ring. */
function isRingShown(el){
  if(!el||!el.isConnected||el.hidden||el.closest('[hidden]'))return false;
  if(HAS_CHECK_VISIBILITY){
    if(!el.checkVisibility({checkVisibilityCSS:true}))return false;
  }else{
    const st=getComputedStyle(el);
    if(st.display==='none'||st.visibility==='hidden')return false;
  }
  const r=el.getBoundingClientRect();
  return r.width>0&&r.height>0;
}
/** The remote must always have a ring it can see. What a key just did may have hidden or removed the element that has it (a dialog or a
 *  title closed, a list was drawn again and nothing is left in the same place): the ring goes to the layer that is up now. It may also
 *  have scrolled that element out of the window: it is scrolled back. */
function settleTvFocus(){
  if(Platform.isMobile)return;
  if(isRingShown(tvFocusedEl)){
    // rendered, but a list drawn again after the ring was placed may have scrolled its row out of the window: bring it back
    const r=tvFocusedEl.getBoundingClientRect();
    if(r.bottom<=0||r.top>=innerHeight||r.right<=0||r.left>=innerWidth)try{tvFocusedEl.scrollIntoView({block:'nearest',inline:'nearest'})}catch{}
    return;
  }
  const layer=getActiveModalDialog();
  const next=layer?getDefaultFocusInDialog(layer):(tvMode?defaultTvFocus():null);
  if(next&&setTvFocus(next))return;
  tvFocusedEl?.classList.remove('tv-focus');
  tvFocusedEl=null;
}
function getDefaultFocusInDialog(d){
  if(!d)return null;
  if(d.id==='vkbdDlg')return $('#vkGrid .vk-row .vk-btn')||$('#vkDoneTopBtn');
  if(d.id==='tvSelectDlg')return $('#tvSelectList .tv-opt.on')||$('#tvSelectList .tv-opt')||$('#tvSelectClose');
  if(d.id==='dlg'){
    if(tab==='url')return $('#url')?.value.trim()?$('#load'):$('#url');
    if(tab==='xt'){
      if(!$('#xs')?.value.trim())return $('#xs');
      if(!$('#xu')?.value.trim())return $('#xu');
      if(!$('#xp')?.value)return $('#xp');
      return $('#load');
    }
    return $('#m3uPaste')||$('#load');
  }
  if(d.id==='subDlg')return $('#subResults .subitem.on')||$('#subResults .subitem')||$('#subSearchBtn');
  if(d.id==='logDlg')return $('#closeLogsBtn');
  if(d.id==='settingsDlg')return $('#addBtn')||$('#closeSettingsBtn');
  if(d.id==='tvExitDlg')return $('#tvExitCancel');
  return d.querySelector('button,input,select');
}
function setTvFocus(el){
  if(!el||!isElVisible(el))return false;
  if(tvFocusedEl&&tvFocusedEl!==el)tvFocusedEl.classList.remove('tv-focus');
  // live collections: far cheaper than a document-wide querySelectorAll on every key press
  for(const x of [...document.getElementsByClassName('tv-focus')])if(x!==el)x.classList.remove('tv-focus');
  for(const x of [...document.getElementsByClassName('hero-active')])x.classList.remove('hero-active');
  if(el.dataset.hero==='swap')el.closest('.hero-banner')?.classList.add('hero-active');
  tvFocusedEl=el;
  el.classList.add('tv-focus');
  try{el.scrollIntoView({block:'nearest',inline:'nearest'})}catch{try{el.scrollIntoView(false)}catch{}}
  const tag=el.tagName;
  if(tag==='INPUT'||tag==='SELECT'||tag==='TEXTAREA'){
    if(document.activeElement&&document.activeElement!==document.body&&!allowNativeInputFocus){
      try{document.activeElement.blur()}catch{}
    }
  }else{
    try{el.focus({preventScroll:true})}catch{try{el.focus()}catch{}}
  }
  return true;
}
function getActiveModalDialog(){
  return DialogManager.active();
}
/** Focusable elements of the active layer, in DOM order, each with its rect (read once, so scoring does not touch layout again). */
function collectFocusables(){
  const activeDlg=getActiveModalDialog();
  let nodes;
  if(activeDlg){
    const sel='button:not([disabled]),input:not([type="hidden"]):not([type="file"]):not([disabled]),textarea:not([disabled]),select:not([disabled]),.subitem,.tv-opt,#logBox';
    nodes=activeDlg.querySelectorAll(sel);
  }else{
    const sel=[
      'header input','header button',
      '#rail .rail-btn','#rail .sec',
      '#stage','#continueStageBtn',
      '.acts button',
      '#seriesNav button',
      '#groups .g',
      '#list [data-hero]','#list .ch','#list .star','#list .del-h','#list .empty button'
    ].join(',');
    nodes=document.querySelectorAll(sel);
  }
  const els=[],rects=[];
  for(let i=0;i<nodes.length;i++){
    const r=visibleRect(nodes[i]);
    if(r){els.push(nodes[i]);rects.push(r)}
  }
  return{els,rects};
}
function getFocusableCandidates(){return collectFocusables().els}
function focusRail(){
  const target=document.querySelector('#rail .sec.on')||document.querySelector('#rail .sec');
  return target?setTvFocus(target):false;
}
// Spatial navigation for the hero banner and poster rows/grid (always consumes the key when it handles it)
function moveInCards(dir){
  const el=tvFocusedEl;
  const go=t=>{if(t&&isElVisible(t))setTvFocus(t);return true};
  // Visible cards and their rects, read in a single pass and only when the move needs them (a grid can hold 500).
  let cards=null,rects=null;
  const scan=()=>{
    if(cards)return;
    cards=[];rects=[];
    const nodes=document.querySelectorAll('#list .ch.card');
    for(let i=0;i<nodes.length;i++){
      const r=visibleRect(nodes[i]);
      if(r){cards.push(nodes[i]);rects.push(r)}
    }
  };
  if(el.dataset.hero!==undefined){
    const swap=document.querySelector('#list [data-hero="swap"]');
    const nearestCard=()=>{
      scan();
      const first=cards[0]||document.querySelector('#list .ch');
      if(!first)return null;
      if(!cards.length)return first;
      const rowTop=rects[0].top;
      const er=el.getBoundingClientRect();
      const cx=er.left+er.width/2;
      let best=first,bestD=Infinity;
      for(let i=0;i<cards.length;i++){
        const cr=rects[i];
        if(Math.abs(cr.top-rowTop)>20)continue;
        const d=Math.abs(cr.left+cr.width/2-cx);
        if(d<bestD){bestD=d;best=cards[i]}
      }
      return best;
    };
    if(el.dataset.hero==='swap'){
      if(dir==='right'){
        if(heroSlide<heroPicks.length-1){heroStep(1);return true}
        return go(nearestCard());
      }
      if(dir==='left'){
        if(heroSlide>0){heroStep(-1);return true}
        focusRail();
        return true;
      }
      if(dir==='up')return go(document.querySelector('#list [data-hero="play"]'));
      return go(nearestCard());
    }
    const btns=[...document.querySelectorAll('#list [data-hero]')].filter(b=>b!==swap&&isElVisible(b));
    const i=btns.indexOf(el);
    if(dir==='right'){
      if(i<btns.length-1)return go(btns[i+1]);
      return go(swap);
    }
    if(dir==='left'){
      if(i>0)return go(btns[i-1]);
      focusRail();
      return true;
    }
    if(dir==='up')return go(document.querySelector('#groups .g.on')||document.querySelector('#groups .g'));
    if(dir==='down')return go(swap||nearestCard());
    return true;
  }
  if(!el.classList.contains('card'))return false;
  const r=el.getBoundingClientRect();
  scan();
  if(dir==='right'||dir==='left'){
    // the nearest card on the same row (top within 20px) on that side
    let best=null,bestLeft=0;
    for(let i=0;i<cards.length;i++){
      const c=cards[i];
      if(c===el)continue;
      const cr=rects[i];
      if(Math.abs(cr.top-r.top)>=20)continue;
      if(dir==='right'){
        if(cr.left>r.left+4&&(!best||cr.left<bestLeft)){best=c;bestLeft=cr.left}
      }else if(cr.left<r.left-4&&(!best||cr.left>bestLeft)){best=c;bestLeft=cr.left}
    }
    if(dir==='right')return go(best);
    if(best)return go(best);
    focusRail();
    return true;
  }
  const sign=dir==='down'?1:-1;
  const cx=r.left+r.width/2;
  // the closest row in that direction (more than 20px away), then the card on it whose centre is nearest to ours
  let nearest=Infinity;
  for(let i=0;i<rects.length;i++){
    const away=(rects[i].top-r.top)*sign;
    if(away>20&&away<nearest)nearest=away;
  }
  if(nearest!==Infinity){
    let best=null,bestD=Infinity;
    for(let i=0;i<cards.length;i++){
      const cr=rects[i];
      const away=(cr.top-r.top)*sign;
      if(away<=20||away>nearest+20)continue;
      const d=Math.abs(cr.left+cr.width/2-cx);
      if(d<bestD){bestD=d;best=cards[i]}
    }
    return go(best);
  }
  if(dir==='up'){
    const hero=document.querySelector('#list [data-hero="swap"]')||document.querySelector('#list [data-hero="play"]');
    if(hero&&isElVisible(hero)){
      $('#list').scrollTop=0;
      return go(hero);
    }
    return go(document.querySelector('#groups .g.on')||document.querySelector('#groups .g'));
  }
  return true;
}
function moveTvFocus(dir){
  const activeDlg=getActiveModalDialog();
  // Subtitles dialog: row-based navigation so the colour swatches/pickers are reachable
  if(activeDlg?.id==='subDlg'&&tvFocusedEl&&activeDlg.contains(tvFocusedEl)&&!tvFocusedEl.classList.contains('subitem')&&tvFocusedEl.id!=='logBox'){
    const els=getFocusableCandidates().filter(e=>!e.classList.contains('subitem'));
    const rows=[];
    for(const e of els.sort((a,b)=>a.getBoundingClientRect().top-b.getBoundingClientRect().top||a.getBoundingClientRect().left-b.getBoundingClientRect().left)){
      const r=e.getBoundingClientRect();
      const row=rows.find(x=>Math.abs(x.cy-(r.top+r.height/2))<r.height*0.6);
      if(row)row.items.push(e);else rows.push({cy:r.top+r.height/2,items:[e]});
    }
    rows.forEach(r=>r.items.sort((a,b)=>a.getBoundingClientRect().left-b.getBoundingClientRect().left));
    const ri=rows.findIndex(r=>r.items.includes(tvFocusedEl));
    if(ri>=0){
      const items=rows[ri].items,ci=items.indexOf(tvFocusedEl);
      if(dir==='left')return ci>0?setTvFocus(items[ci-1]):true;
      if(dir==='right')return ci<items.length-1?setTvFocus(items[ci+1]):true;
      const nr=rows[ri+(dir==='down'?1:-1)];
      if(!nr){
        if(dir==='down'){const l=$('#subResults .subitem');if(l&&isElVisible(l))return setTvFocus(l)}
        return true;
      }
      const fr=tvFocusedEl.getBoundingClientRect(),cx=fr.left+fr.width/2;
      let best=nr.items[0],bd=Infinity;
      for(const c of nr.items){const cr=c.getBoundingClientRect();const d=Math.abs(cr.left+cr.width/2-cx);if(d<bd){bd=d;best=c}}
      return setTvFocus(best);
    }
  }
  // Zone-specific fast paths for lists, horizontal bars, and virtual keyboard
  if(tvFocusedEl&&isElVisible(tvFocusedEl)&&(!activeDlg||activeDlg.contains(tvFocusedEl))){
    // 1. Virtual Keyboard rows
    if(activeDlg?.id==='vkbdDlg'){
      const allRows=[...activeDlg.querySelectorAll('.vk-head,.vk-row')].map(r=>[...r.querySelectorAll('button')].filter(isElVisible)).filter(r=>r.length>0);
      const rIdx=allRows.findIndex(r=>r.includes(tvFocusedEl));
      if(rIdx>=0){
        const row=allRows[rIdx];
        const cIdx=row.indexOf(tvFocusedEl);
        if(dir==='left')return setTvFocus(row[(cIdx-1+row.length)%row.length]);
        if(dir==='right')return setTvFocus(row[(cIdx+1)%row.length]);
        const nextRowIdx=dir==='up'?rIdx-1:rIdx+1;
        if(nextRowIdx>=0&&nextRowIdx<allRows.length){
          const curRect=tvFocusedEl.getBoundingClientRect();
          const curCx=curRect.left+curRect.width/2;
          const targetRow=allRows[nextRowIdx];
          let best=targetRow[0],bestDist=Infinity;
          for(const cand of targetRow){
            const cr=cand.getBoundingClientRect();
            const d=Math.abs((cr.left+cr.width/2)-curCx);
            if(d<bestDist){bestDist=d;best=cand}
          }
          return setTvFocus(best);
        }
        return true;
      }
    }
    // 2. TV Select Option Picker
    if(activeDlg?.id==='tvSelectDlg'){
      const opts=[...activeDlg.querySelectorAll('.tv-opt,#tvSelectClose')].filter(isElVisible);
      const idx=opts.indexOf(tvFocusedEl);
      if(idx>=0){
        if(dir==='up'&&idx>0)return setTvFocus(opts[idx-1]);
        if(dir==='down'&&idx<opts.length-1)return setTvFocus(opts[idx+1]);
        return true;
      }
    }
    // 3. Log box scrolling
    if(tvFocusedEl.id==='logBox'){
      if(dir==='up'&&tvFocusedEl.scrollTop>0){tvFocusedEl.scrollTop-=120;return true}
      if(dir==='down'&&tvFocusedEl.scrollTop+tvFocusedEl.clientHeight<tvFocusedEl.scrollHeight-4){tvFocusedEl.scrollTop+=120;return true}
    }
    // 4. Subtitle results list
    if($('#subResults')?.contains(tvFocusedEl)&&tvFocusedEl.classList.contains('subitem')){
      const items=[...document.querySelectorAll('#subResults .subitem')].filter(isElVisible);
      const idx=items.indexOf(tvFocusedEl);
      if(dir==='down'&&idx<items.length-1)return setTvFocus(items[idx+1]);
      if(dir==='up'&&idx>0)return setTvFocus(items[idx-1]);
    }
    // 5. Main list (#list): poster rows/grid in browse mode, vertical list while a player is open
    if(!activeDlg&&$('#list')?.contains(tvFocusedEl)){
      if(listTail.pending)revealCard('',Number(tvFocusedEl.closest('.ch')?.dataset.idx),LIST_HEAD.ahead); // the rows below may still be waiting in the tail
      if($('#list').classList.contains('rows-mode')||tvFocusedEl.dataset.hero!==undefined){
        if(moveInCards(dir))return true;
      }else{
        // Vertical list (up to 500 rows): visibility is only checked from the focused row outward, not for every row.
        const all=document.querySelectorAll('#list .ch');
        const parentRow=tvFocusedEl.closest('.ch');
        const at=parentRow&&isElVisible(parentRow)?Array.prototype.indexOf.call(all,parentRow):-1;
        const neighbour=step=>{
          for(let i=at+step;i>=0&&i<all.length;i+=step)if(isElVisible(all[i]))return all[i];
          return null;
        };
        if(tvFocusedEl.classList.contains('ch')&&at>=0){
          if(dir==='down'){
            const next=neighbour(1);
            if(next)return setTvFocus(next);
            return true;
          }
          if(dir==='up'){
            const prev=neighbour(-1);
            if(prev)return setTvFocus(prev);
            const grp=document.querySelector('#list [data-hero="swap"]')||document.querySelector('#list [data-hero="play"]')||document.querySelector('#groups .g.on')||document.querySelector('#groups .g')||document.querySelector('#seriesNav button');
            if(grp&&isElVisible(grp))return setTvFocus(grp);
            return true;
          }
          if(dir==='right'){
            const star=tvFocusedEl.querySelector('.star');
            if(star&&isElVisible(star))return setTvFocus(star);
          }
          if(dir==='left'){
            if(isElVisible($('#stage')))return setTvFocus($('#stage'));
            focusRail();
            return true;
          }
        }else if(parentRow&&at>=0){
          const star=parentRow.querySelector('.star');
          const del=parentRow.querySelector('.del-h');
          if(dir==='left'){
            if(tvFocusedEl===del&&star)return setTvFocus(star);
            return setTvFocus(parentRow);
          }
          if(dir==='right'&&tvFocusedEl===star&&del)return setTvFocus(del);
          if(dir==='down'){const next=neighbour(1);if(next)return setTvFocus(next)}
          if(dir==='up'){const prev=neighbour(-1);if(prev)return setTvFocus(prev)}
        }
      }
    }
    // 5b. Video Player Stage (#stage) -> Right returns to active list item, Down moves to action buttons
    if(!activeDlg&&tvFocusedEl.id==='stage'){
      if(dir==='right'){
        const activeRow=document.querySelector('#list .ch.on')||document.querySelector('#list .ch');
        if(activeRow&&isElVisible(activeRow))return setTvFocus(activeRow);
      }
      if(dir==='down'){
        const actBtn=document.querySelector('.acts button:not([hidden])');
        if(actBtn&&isElVisible(actBtn))return setTvFocus(actBtn);
      }
      if(dir==='left'){
        focusRail();
        return true;
      }
      if(dir==='up')return true;
    }
    // 5c. Series & History Navigation Bar (#seriesNav: ← Series, ▶ Resume, ♥, Clear All)
    if(!activeDlg&&$('#seriesNav')&&!$('#seriesNav').hidden&&$('#seriesNav').contains(tvFocusedEl)){
      const sBtns=[...document.querySelectorAll('#seriesNav button')].filter(isElVisible);
      const idx=sBtns.indexOf(tvFocusedEl);
      if(idx>=0){
        if(dir==='right'){
          if(idx<sBtns.length-1)return setTvFocus(sBtns[idx+1]);
          return true;
        }
        if(dir==='left'){
          if(idx>0)return setTvFocus(sBtns[idx-1]);
          if(isElVisible($('#stage')))return setTvFocus($('#stage'));
          focusRail();
          return true;
        }
        if(dir==='down'){
          const downEl=document.querySelector('#groups .g.on')||document.querySelector('#groups .g')||document.querySelector('#list .ch');
          if(downEl&&isElVisible(downEl))return setTvFocus(downEl);
        }
        if(dir==='up')return true;
      }
    }
    // 6. Horizontal group/season chips (#groups)
    if(!activeDlg&&$('#groups')?.contains(tvFocusedEl)){
      const chips=[...document.querySelectorAll('#groups .g')].filter(isElVisible);
      const idx=chips.indexOf(tvFocusedEl);
      if(idx>=0){
        if(dir==='right'&&idx<chips.length-1)return setTvFocus(chips[idx+1]);
        if(dir==='left'){
          if(idx>0)return setTvFocus(chips[idx-1]);
          if(isElVisible($('#stage')))return setTvFocus($('#stage'));
          focusRail();
          return true;
        }
        if(dir==='down'){
          const firstRow=document.querySelector('#list [data-hero="play"]')||document.querySelector('#list .ch')||document.querySelector('#list .empty button');
          if(firstRow&&isElVisible(firstRow)){
            $('#list').scrollTop=0;
            return setTvFocus(firstRow);
          }
        }
        if(dir==='up'){
          const upEl=document.querySelector('#seriesNav:not([hidden]) button');
          if(upEl&&isElVisible(upEl))return setTvFocus(upEl);
          return true;
        }
      }
    }
    // 7. Left navigation rail (#rail): Up/Down walk the items, Right enters the content
    if(!activeDlg&&$('#rail')?.contains(tvFocusedEl)){
      const items=[...document.querySelectorAll('#rail .rail-btn,#rail .sec')].filter(isElVisible);
      const idx=items.indexOf(tvFocusedEl);
      if(idx>=0){
        if(dir==='down'){
          if(idx<items.length-1)return setTvFocus(items[idx+1]);
          return true;
        }
        if(dir==='up'){
          if(idx>0)return setTvFocus(items[idx-1]);
          return true;
        }
        if(dir==='left')return true;
        if(dir==='right'){
          const target=(isElVisible($('#stage'))&&$('#stage'))||document.querySelector('#seriesNav:not([hidden]) button')||document.querySelector('#list [data-hero="play"]')||document.querySelector('#groups .g.on')||document.querySelector('#groups .g')||document.querySelector('#list .ch');
          if(target&&isElVisible(target))return setTvFocus(target);
          return true;
        }
      }
    }
  }

  const {els:cands,rects:candRects}=collectFocusables();
  if(!cands.length)return false;
  if(!tvFocusedEl||!isElVisible(tvFocusedEl)||!cands.includes(tvFocusedEl)){
    const def=activeDlg?getDefaultFocusInDialog(activeDlg):(document.querySelector('#list .ch.on')||document.querySelector('#list [data-hero="play"]')||document.querySelector('#list .ch')||$('#settingsBtn')||cands[0]);
    return setTvFocus(def||cands[0]);
  }

  const r1=candRects[cands.indexOf(tvFocusedEl)];
  const cx1=r1.left+r1.width/2,cy1=r1.top+r1.height/2;
  let best=null,bestScore=Infinity;
  for(let i=0;i<cands.length;i++){
    const el=cands[i];
    if(el===tvFocusedEl)continue;
    const r2=candRects[i];
    const cx2=r2.left+r2.width/2,cy2=r2.top+r2.height/2;
    const dx=cx2-cx1,dy=cy2-cy1;
    let primary=0,perp=0,overlap=false;
    if(dir==='right'){if(dx<=4)continue;primary=dx;perp=Math.abs(dy);overlap=r2.bottom>=r1.top&&r2.top<=r1.bottom}
    else if(dir==='left'){if(dx>=-4)continue;primary=-dx;perp=Math.abs(dy);overlap=r2.bottom>=r1.top&&r2.top<=r1.bottom}
    else if(dir==='down'){if(dy<=4)continue;primary=dy;perp=Math.abs(dx);overlap=r2.right>=r1.left&&r2.left<=r1.right}
    else if(dir==='up'){if(dy>=-4)continue;primary=-dy;perp=Math.abs(dx);overlap=r2.right>=r1.left&&r2.left<=r1.right}
    const score=primary+(overlap?perp*0.45:perp*2.8+120);
    if(score<bestScore){bestScore=score;best=el}
  }
  if(best)return setTvFocus(best);
  return true;
}
function activateTvFocused(){
  if(!tvFocusedEl||!isElVisible(tvFocusedEl)){
    const cands=getFocusableCandidates();
    if(cands.length)setTvFocus(cands[0]);
    return;
  }
  const el=tvFocusedEl;
  const tag=el.tagName;
  if((tag==='INPUT'&&!['file','color','checkbox','radio','hidden'].includes(el.type))||tag==='TEXTAREA'){
    openVirtualKeyboard(el);
    return;
  }
  if(tag==='INPUT'&&el.type==='color'){
    const pal=['#ffffff','#ffeb3b','#00e5ff','#69f0ae','#ff9100','#ff80ab','#b388ff','#ff5252','#000000','#333333'];
    const i=pal.indexOf(el.value.toLowerCase());
    el.value=pal[(i+1)%pal.length];
    el.dispatchEvent(new Event('input',{bubbles:true}));
    return;
  }
  if(tag==='SELECT'){
    openTvSelectPicker(el);
    return;
  }
  if(el.id==='stage'){
    const contBtn=$('#continueStageBtn');
    if(!cur&&contBtn&&isElVisible(contBtn)){contBtn.click();return}
    if(cur){toggleFullscreen();return}
    $('#addBtn').click();
    return;
  }
  el.click();
}
// ---- Back navigation: each UI layer registers a handler (see js/navigation.js), lowest priority first ----
const openDialogHandler=(id,priority,close)=>BackNavigator.register({
  id,priority,
  canHandle:()=>isDialogOpen($('#'+id)),
  handle:close||(()=>closeDialogModal($('#'+id)))
});
openDialogHandler('vkbdDlg',10,()=>closeVirtualKeyboard(false));
openDialogHandler('tvSelectDlg',20,()=>$('#tvSelectClose').click());
openDialogHandler('tvExitDlg',30);
openDialogHandler('logDlg',40);
openDialogHandler('subDlg',50);
openDialogHandler('dlg',60);
openDialogHandler('settingsDlg',70);
BackNavigator.register({id:'fullscreen',priority:80,canHandle:()=>isFullscreen(),handle:exitFullscreenMode});
BackNavigator.register({
  id:'series',priority:90,
  canHandle:()=>sec==='series'&&Boolean(activeSeries),
  handle(){
    const prevSeriesId=activeSeries.id;
    activeSeries=null;
    render();
    const sRow=prevSeriesId?cardOf(prevSeriesId):document.querySelector('#list .ch');
    if(sRow)setTvFocus(sRow);
  }
});
BackNavigator.register({id:'player',priority:100,canHandle:()=>Boolean(cur),handle:closePlayer});

// Nothing left to close: let the platform decide (TV asks to exit, webOS leaves, others report "not handled").
function handleRootBack(){
  if(isSmartTvUA){
    openDialogModal($('#tvExitDlg'),$('#tvExitCancel'));
    return true;
  }
  if(window.webOS&&typeof window.webOS.platformBack==='function'){
    window.webOS.platformBack();
    return true;
  }
  return false;
}
function handleTvBack(){
  const now=Date.now();
  if(now-lastBackHandledAt<250)return true;
  lastBackHandledAt=now;
  if(BackNavigator.dispatch()){
    pushTvBackHistory('guard');
    return true;
  }
  return handleRootBack();
}
window.addEventListener('popstate',()=>{
  handleTvBack();
});
// Hardware/gesture back goes through the same handler, then exits the app at the root
NativeBridge.onHardwareBack(()=>{if(!handleTvBack())NativeBridge.exitApp()});
function cycleSectionTab(){
  const order=['history','vod','series','live'];
  const nextSec=order[(order.indexOf(sec)+1)%order.length];
  activeSeries=null;
  sec=nextSec;
  render();
  $('#list').scrollTop=0;
  const secBtn=$(`#sections .sec[data-sec="${sec}"]`);
  if(secBtn)setTvFocus(secBtn);
  showSeekHud(`Section: ${secBtn?secBtn.querySelector('.rl').textContent:sec}`);
}
function applyTvModeState(enabled){
  tvMode=isMobile?false:Boolean(enabled);
  if(!isMobile)store.set('tvMode',tvMode);
  document.body.classList.toggle('tv-mode',tvMode);
  const v=$('#v');
  if(v)v.controls=!tvMode&&Platform.profile.nativeVideoControls;
  $('#tvModeBtn').classList.toggle('pri',tvMode);
  $('#tvModeBtn').textContent=tvMode?'TV Mode: ON':'TV Mode';
  if(!cur){
    $('#sub').textContent=tvMode
      ?'Remote D-Pad navigate · OK select/keyboard · CH± channel · BACK return · Red/Green/Yellow/Blue shortcuts'
      :'Left/Right ±10s · Up/Down volume · C subtitles · / search · F fullscreen';
  }
  if(tvMode&&(!tvFocusedEl||!isElVisible(tvFocusedEl))){
    const initial=document.querySelector('#list .ch.on')||document.querySelector('#list .ch')||$('#settingsBtn');
    if(initial)setTvFocus(initial);
  }else if(!tvMode&&tvFocusedEl){
    tvFocusedEl.classList.remove('tv-focus');
  }
}
function toggleFavFromRemote(){
  const row=tvFocusedEl?.closest?.('.ch,.hero-banner');
  const target=row?shownItems[Number(row.dataset.idx)]:(cur||(sec==='series'?activeSeries:null));
  if(!target)return;
  toggleFav(target);
  const nowFav=isFav(target);
  showSeekHud(`${nowFav?'Added to Favorites':'Removed from Favorites'}: ${itemTitle(target)||'Item'}`);
  render();
}
$('#tvModeBtn').onclick=()=>applyTvModeState(!tvMode);
function applyFooterState(hidden){
  document.body.classList.toggle('hide-footer',hidden);
  $('#footerBtn').textContent=hidden?'Footer: Hidden':'Footer: Shown';
  $('#footerBtn').classList.toggle('pri',!hidden);
  store.set('hideFooter',hidden);
}
$('#footerBtn').onclick=()=>applyFooterState(!document.body.classList.contains('hide-footer'));
applyFooterState(Boolean(store.get('hideFooter',false,'boolean')));

// LG webOS system events (virtual keyboard visibility & cursor state)
document.addEventListener('keyboardStateChange',e=>{
  webosKeyboardVisible=Boolean(e?.detail?.visibility);
});

// The remote's colour, transport and channel keys by keyCode or key name: what acts on the page, so what an open dialog must not pass through.
const REMOTE_SHORTCUT_CODES=new Set([403,404,405,406,412,413,415,417,19,427,428,176]);
const REMOTE_SHORTCUT_KEYS=new Set(['ColorF0Red','ColorF1Green','ColorF2Yellow','ColorF3Blue','MediaPlay','MediaPause','MediaPlayPause','MediaStop','MediaRewind','MediaFastForward','MediaTrackNext','ChannelUp','ChannelDown','PageUp','PageDown']);
window.addEventListener('keydown',e=>{
  const kc=e.keyCode||e.which||0;
  const key=e.key||'';
  const isBackKey=kc===461||key==='GoBack'||key==='XF86Back'||key==='BrowserBack'||key==='Escape';
  const inNativeInput=/INPUT|SELECT|TEXTAREA/.test(e.target?.tagName)&&document.activeElement===e.target&&!isDialogOpen($('#vkbdDlg'));

  // 1. Handle LG webOS Back key (461) / Escape / Backspace
  if(isBackKey||(key==='Backspace'&&!inNativeInput&&!isDialogOpen($('#vkbdDlg')))){
    if(handleTvBack()){
      e.preventDefault();
      e.stopPropagation();
    }
    return;
  }

  // 2. If Virtual Keyboard is open, allow remote color shortcuts, physical keyboard typing + D-Pad navigation
  if(isDialogOpen($('#vkbdDlg'))){
    const curVal=String(vkState.target?.value||'');
    if(kc===403||key==='ColorF0Red'){
      e.preventDefault();e.stopPropagation();
      if(vkState.target)applyVkInputChange(curVal.slice(0,-1));
      return;
    }
    if(kc===404||key==='ColorF1Green'){
      e.preventDefault();e.stopPropagation();
      closeVirtualKeyboard(true);
      return;
    }
    if(kc===405||key==='ColorF2Yellow'){
      e.preventDefault();e.stopPropagation();
      if(vkState.target&&vkState.target.type!=='number')applyVkInputChange(curVal+' ');
      return;
    }
    if(kc===406||key==='ColorF3Blue'){
      e.preventDefault();e.stopPropagation();
      vkState.lang=vkState.lang==='ar'?'en':'ar';
      vkState.mode='lower';
      renderVirtualKeyboard('lang');
      return;
    }
    if(kc===412||key==='MediaRewind'){
      e.preventDefault();e.stopPropagation();
      if(vkState.target)applyVkInputChange('');
      return;
    }
    if(kc===427||key==='ChannelUp'||key==='PageUp'){
      e.preventDefault();e.stopPropagation();
      vkState.mode=vkState.mode==='upper'?'lower':'upper';
      renderVirtualKeyboard('shift');
      return;
    }
    if(kc===428||key==='ChannelDown'||key==='PageDown'){
      e.preventDefault();e.stopPropagation();
      vkState.mode=vkState.mode==='sym'?'lower':'sym';
      renderVirtualKeyboard('sym');
      return;
    }
    if(key==='ArrowUp'||kc===38){e.preventDefault();e.stopPropagation();moveTvFocus('up');return}
    if(key==='ArrowDown'||kc===40){e.preventDefault();e.stopPropagation();moveTvFocus('down');return}
    if(key==='ArrowLeft'||kc===37){e.preventDefault();e.stopPropagation();moveTvFocus('left');return}
    if(key==='ArrowRight'||kc===39){e.preventDefault();e.stopPropagation();moveTvFocus('right');return}
    if(key==='Enter'||kc===13){
      e.preventDefault();e.stopPropagation();
      if(tvFocusedEl&&$('#vkbdDlg').contains(tvFocusedEl))tvFocusedEl.click();
      else closeVirtualKeyboard(true);
      return;
    }
    if(key==='Backspace'&&vkState.target){
      e.preventDefault();e.stopPropagation();
      applyVkInputChange(String(vkState.target.value||'').slice(0,-1));
      return;
    }
    if(key.length===1&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&vkState.target){
      e.preventDefault();e.stopPropagation();
      applyVkInputChange(String(vkState.target.value||'')+key);
      return;
    }
    return;
  }

  // 3. If user explicitly activated native IME on an input, let them type until Enter/Escape
  if(inNativeInput){
    if(key==='Enter'||kc===13){
      e.preventDefault();
      const t=e.target;
      t.blur();
      setTvFocus(t);
      if(t.id==='subQuery')searchOnlineSubtitles();
    }
    return;
  }
  if(webosKeyboardVisible)return;

  // An open dialog owns the remote: its colour, transport and channel keys do nothing to the page behind it (the keyboard has its own, above).
  if((REMOTE_SHORTCUT_CODES.has(kc)||REMOTE_SHORTCUT_KEYS.has(key))&&getActiveModalDialog()){
    if(key!=='PageUp'&&key!=='PageDown')e.preventDefault(); // those two may still scroll a long dialog
    return;
  }

  // 4. LG Remote Color Buttons & Dedicated Media Keys
  if(kc===403||key==='ColorF0Red'){e.preventDefault();toggleFavFromRemote();return}
  if(kc===404||key==='ColorF1Green'){e.preventDefault();setTvFocus($('#q'));openVirtualKeyboard($('#q'));return}
  if(kc===405||key==='ColorF2Yellow'){e.preventDefault();openSubDialog();return}
  if(kc===406||key==='ColorF3Blue'){e.preventDefault();cycleSectionTab();return}
  if(kc===415||key==='MediaPlay'){e.preventDefault();$('#v').play().catch(()=>{});showSeekHud('Playing');return}
  if(kc===19||key==='MediaPause'){e.preventDefault();$('#v').pause();showSeekHud('Paused');return}
  if(key==='MediaPlayPause'){e.preventDefault();const v=$('#v');v.paused?v.play().catch(()=>{}):v.pause();return}
  if(kc===413||key==='MediaStop'){e.preventDefault();closePlayer();showSeekHud('Stopped');return}
  if(kc===412||key==='MediaRewind'){e.preventDefault();seekBy(-10,true);if(isFullscreen())showFsCtrlBar('timeline');return}
  if(kc===417||key==='MediaFastForward'){e.preventDefault();seekBy(10,true);if(isFullscreen())showFsCtrlBar('timeline');return}
  if(kc===176||key==='MediaTrackNext'){e.preventDefault();playNextEpisode();return}
  if(kc===427||key==='ChannelUp'||key==='PageUp'){e.preventDefault();e.stopPropagation();step(-1);return}
  if(kc===428||key==='ChannelDown'||key==='PageDown'){e.preventDefault();e.stopPropagation();step(1);return}

  // 5. Fullscreen Video Playback Mode:
  //    - Left/Right on Timeline (or when bar is hidden) continually seeks along the timeline without jumping to buttons!
  //    - Down from Timeline moves to Control Buttons; Up from Control Buttons moves back to Timeline!
  //    - OK pauses/plays film & shows control bar (or clicks the focused control button)
  if(isFullscreen()&&!getActiveModalDialog()){
    const barBtns=[...document.querySelectorAll('#fsCtrlBar .fs-btns button')].filter(isElVisible);
    const onBtnRow=isFsCtrlVisible()&&tvFocusedEl&&barBtns.includes(tvFocusedEl);
    if(key==='Enter'||kc===13||key===' '){
      e.preventDefault();e.stopPropagation();
      if(onBtnRow&&tvFocusedEl.id!=='fsPlayBtn'){
        tvFocusedEl.click();
      }else{
        toggleFsPlayAndBar();
      }
      return;
    }
    if(key==='ArrowRight'||kc===39){
      e.preventDefault();e.stopPropagation();
      if(onBtnRow){
        const idx=barBtns.indexOf(tvFocusedEl);
        setTvFocus(barBtns[(idx+1)%barBtns.length]);
        showFsCtrlBar('keep');
      }else{
        seekBy(10,true);
        showFsCtrlBar('timeline');
      }
      return;
    }
    if(key==='ArrowLeft'||kc===37){
      e.preventDefault();e.stopPropagation();
      if(onBtnRow){
        const idx=barBtns.indexOf(tvFocusedEl);
        setTvFocus(barBtns[(idx-1+barBtns.length)%barBtns.length]);
        showFsCtrlBar('keep');
      }else{
        seekBy(-10,true);
        showFsCtrlBar('timeline');
      }
      return;
    }
    if(key==='ArrowUp'||kc===38){
      e.preventDefault();e.stopPropagation();
      if(onBtnRow){
        showFsCtrlBar('timeline');
        return;
      }
      if(!isFsCtrlVisible()){
        showFsCtrlBar('timeline');
        return;
      }
      if(!tvMode)adjustVolume(0.05);
      return;
    }
    if(key==='ArrowDown'||kc===40){
      e.preventDefault();e.stopPropagation();
      if(isFsCtrlVisible()&&tvFocusedEl?.id==='fsProgWrap'){
        showFsCtrlBar('play');
        return;
      }
      if(isFsCtrlVisible()){hideFsCtrlBar();return}
      if(tvMode){showFsCtrlBar('play');return}
      adjustVolume(-0.05);
      return;
    }
  }

  // 6. 5-Way D-Pad Navigation in TV Mode or inside any open Modal Dialog
  if((tvMode||getActiveModalDialog())&&!isMobile){
    if(key==='ArrowUp'||kc===38){e.preventDefault();e.stopPropagation();moveTvFocus('up');return}
    if(key==='ArrowDown'||kc===40){e.preventDefault();e.stopPropagation();moveTvFocus('down');return}
    if(key==='ArrowLeft'||kc===37){e.preventDefault();e.stopPropagation();moveTvFocus('left');return}
    if(key==='ArrowRight'||kc===39){e.preventDefault();e.stopPropagation();moveTvFocus('right');return}
    if(key==='Enter'||kc===13){
      e.preventDefault();e.stopPropagation();
      activateTvFocused();
      return;
    }
  }

  // 7. Standard Desktop Keyboard Shortcuts
  if(getActiveModalDialog())return;
  if(key==='ArrowRight'&&cur){e.preventDefault();e.stopPropagation();seekBy(10)}
  else if(key==='ArrowLeft'&&cur){e.preventDefault();e.stopPropagation();seekBy(-10)}
  else if(key==='ArrowUp'){e.preventDefault();e.stopPropagation();adjustVolume(0.05)}
  else if(key==='ArrowDown'){e.preventDefault();e.stopPropagation();adjustVolume(-0.05)}
  else if((key==='n'||key==='N')&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&nextEpisodeOf(cur)){e.preventDefault();playNextEpisode()}
  else if((key==='c'||key==='C')&&cur){
    e.preventDefault();
    if(!subState.cues.length&&!subState.activeId?.startsWith('hls:'))openSubDialog();
    else{
      subState.enabled=!subState.enabled;
      if(hls&&subState.activeId?.startsWith('hls:'))hls.subtitleTrack=subState.enabled?Number(subState.activeId.slice(4)):-1;
      syncNativeFallbackTrack();renderSubOverlayNow();updateSubBtnLabel();
      showSeekHud(`CC: ${subState.enabled?(subState.label||'ON'):'Off'}`);
    }
  }
  else if(key==='['&&subState.cues.length){e.preventDefault();adjustSubDelay(-0.5)}
  else if(key===']'&&subState.cues.length){e.preventDefault();adjustSubDelay(0.5)}
  else if(key==='/'){
    e.preventDefault();
    if(tvMode){setTvFocus($('#q'));openVirtualKeyboard($('#q'))}
    else{$('#q').focus();$('#q').select()}
  }
  else if(key==='f'||key==='F'){e.preventDefault();toggleFullscreen()}
  else if(key==='m'||key==='M'){
    e.preventDefault();
    const v=$('#v');v.muted=!v.muted;
    showSeekHud(v.muted?'Muted':`Volume: ${Math.round(v.volume*100)}%`);
  }
  else if(key===' '&&e.target?.tagName!=='BUTTON'&&e.target?.tagName!=='VIDEO'){
    e.preventDefault();
    const v=$('#v');v.paused?v.play().catch(()=>{}):v.pause();
  }
},true);
// TV: whatever a key just did (closed a title or a dialog, drew the list again), the remote must still have a ring to move. The arrow
// keys only ever move it onto visible elements, so they are left out; the check runs once the key's own work has settled.
window.addEventListener('keydown',e=>{
  if(!tvMode||/^Arrow/.test(e.key||''))return;
  requestAnimationFrame(settleTvFocus);
},true);

window.addEventListener('keyup',e=>{
  const kc=e.keyCode||e.which||0;
  const key=e.key||'';
  if(kc===461||key==='GoBack'||key==='XF86Back'||key==='BrowserBack'){
    if(handleTvBack()){
      e.preventDefault();
      e.stopPropagation();
    }
  }
},true);

if(location.protocol!=='file:')fetch('/ping').then(r=>r.text()).then(t=>{proxy=t==='ok'}).catch(()=>{});
if(!api){$('#openLogFileBtn').hidden=true;$('#devToolsBtn').hidden=true}
const savedXt=store.get('xtMeta',null,'object');
const savedField=(value,fallback)=>typeof value==='string'?value:fallback; // a login field of the wrong type is as good as missing
if(savedXt){
  $('#xs').value=savedField(savedXt.s,DEFAULT_XT_SERVER);
  $('#xu').value=savedField(savedXt.u,DEFAULT_XT_USER);
  $('#xp').value=savedField(savedXt.p,'');
}else{
  $('#xs').value=DEFAULT_XT_SERVER;
  $('#xu').value=DEFAULT_XT_USER;
}
switchDlgTab('xt');
const saveXtDraft=()=>store.set('xtMeta',{s:$('#xs').value,u:$('#xu').value.trim(),p:$('#xp').value});
$('#xs').addEventListener('input',saveXtDraft);
$('#xu').addEventListener('input',saveXtDraft);
$('#xp').addEventListener('input',saveXtDraft);
const savedProxyUrl=store.get('proxyUrl','','urlOrEmpty');if(savedProxyUrl&&$('#proxyUrl'))$('#proxyUrl').value=savedProxyUrl;
const savedUaChoice=store.get('uaChoice','auto','string');if([...$('#ua').options].some(o=>o.value===savedUaChoice))$('#ua').value=savedUaChoice;
$('#themes').innerHTML=Theme.list.map(t=>`<button class="sw${t.light?' light':''}" data-th="${t.key}" title="${t.name}" aria-label="${t.name} theme" style="--a:${t.g[0]};--a2:${t.g[2]};--b:${t.bg};--s:${t.surf}"></button>`).join('');
function applyTheme(k){const key=Theme.apply(k);document.querySelectorAll('.sw').forEach(b=>b.classList.toggle('on',b.dataset.th===key));Events.emit('theme:change',key)}
$('#themes').onclick=e=>{const k=e.target.dataset.th;if(k)applyTheme(k)};
applyTheme(Theme.initial(matchMedia('(prefers-color-scheme: light)').matches));
$('#favCur').onclick=()=>{if(!cur)return;toggleFav(cur);render()};

// The safety net logs from the very first script; its entries (and later ones) reach the app's log buffer from here on.
SafetyNet.subscribe(e=>logApp(e.level,e.message,e.details));

/** One startup step. If it throws (a corrupt cache entry, an unexpected shape) the viewer still gets a working app, not a stuck loading screen. */
async function bootStage(name,fn,cleanup){
  try{return await fn()}
  catch(err){
    logApp('ERROR',`Startup step "${name}" failed, continuing without it`,err?.message||String(err));
    SafetyNet.report(err,{source:`startup:${name}`});
    try{await cleanup?.()}catch{}
    return undefined;
  }
}
const dropStored=key=>()=>{try{localStorage.removeItem(key)}catch{}};
const looksLikeNetworkFailure=err=>!isAbort(err)&&(!navigator.onLine||/Failed to fetch|timed out|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONN|socket hang up|ERR_(?:NAME|CONNECTION|INTERNET)|HTTP 5\d\d|returned 5\d\d/i.test(String(err?.message||err)));
let refreshRetry=null; // set when a background refresh failed for lack of a connection; "net:online" asks again
Events.on('net:online',()=>{if(refreshRetry){const retry=refreshRetry;refreshRetry=null;retry()}});

/** A background refresh that left the saved list as it was: one WARN, the failure remembered (not while offline: that is no fault of the provider), and the event for the UI (every asked section is kept). */
function reportRefreshKept(reason,asked){
  logApp('WARN','Could not refresh, showing saved list',reason);
  if(navigator.onLine)noteRefresh(asked,asked);
  Events.emit('catalog:refresh-failed',{reason,sections:asked,kept:asked,source:savedCatalog.source});
}

/**
 * Re-downloads what plan says is due (Core.Refresh.plan) with the saved login. A manual load (or a newer refresh) cancels it, and a
 * cancelled one never touches the screen. With a saved catalog a refresh can only improve it: no /get.php, nothing of another source or
 * login, and one that delivers nothing leaves the list as it is (reportRefreshKept). The first load, with nothing saved, may fall back to /get.php.
 */
async function refreshCatalogInBackground(plan,trigger='start'){
  const scope=beginLoad(),{signal}=scope;
  const asked=plan.sections;
  const keeping=Boolean(savedCatalog.source); // a saved list stays on screen whatever happens here
  try{
    const uas=getUaCandidates($('#ua').value);
    const res=await loadViaXtream($('#xs').value,$('#xu').value,$('#xp').value,uas,txt=>{
      if(!keeping)showAppLoader(txt);
    },signal,{sections:asked,m3uFallback:plan.m3uFallback});
    throwIfAborted(signal);
    if(!res?.catalog)return;
    if(keeping){
      const all=Core.Refresh.SECTIONS.length,failed=Object.keys(res.health?.failed||{});
      const verdict=Core.Refresh.mayReplace(trigger,{source:savedCatalog.source,user:xtSession?.user},{source:Core.Refresh.sourceOfLoad(res.xtSession),user:res.xtSession?.user},
        {partialOnly:asked.length<all,mergeable:Core.Catalog.sameAccount(xtSession,res.xtSession)});
      if(!verdict.ok)return reportRefreshKept(`The saved list comes from another ${verdict.why==='source'?'source':'login'}.`,asked);
      if(failed.length===asked.length||(asked.length===all&&asked.every(s=>!res.catalog[s].length))){
        return reportRefreshKept(failed.map(s=>res.health.failed[s]).join('; ')||'The provider returned no titles.',asked);
      }
    }
    await applyLoaded(res.catalog,res.xtSession,res.health,keeping,asked);
  }catch(err){
    if(isAbort(err))return;
    const reason=describeNetworkError(err);
    if(keeping)reportRefreshKept(reason,asked);
    else{
      logApp('WARN','Background catalog refresh failed',reason);
      SafetyNet.toast(`Could not load your playlist: ${reason.split('\n')[0]}`,{kind:'warn',ms:7000});
      Events.emit('catalog:refresh-failed',{reason,sections:asked,kept:[],source:null});
    }
    if(looksLikeNetworkFailure(err))refreshRetry=()=>refreshIfDue('online');
  }finally{
    if(loadScope===scope){loadScope=null;hideAppLoader()}
  }
}

/**
 * Asks Core.Refresh.plan what a background refresh may do now - what is saved and where it came from, how old it is, which sections
 * failed lately - and runs it. Resolves true when a refresh ran.
 */
async function refreshIfDue(trigger){
  const saved=savedCatalog.source?{...savedCatalog}:null;
  const hasLogin=Boolean($('#xs')?.value.trim()&&$('#xu')?.value.trim()&&$('#xp')?.value);
  const plan=Core.Refresh.plan({trigger,cache:saved,failedAt:refreshFailures(),now:Date.now(),hasLogin});
  if(!plan.run){
    if(plan.why==='source')logApp('INFO','The saved list comes from an M3U playlist, so it is not refreshed in the background: load it again to refresh it');
    else if(plan.why==='backoff')logApp('INFO',`Not asking the provider again yet: ${Core.Catalog.sectionLabels(plan.cooling)} failed a moment ago (next try in ${Core.Refresh.describeWait(plan.waitMs)})`);
    return false;
  }
  tab='xt';
  if(saved&&saved.partial.length)logApp('INFO',`The saved catalog lacks ${Core.Catalog.sectionLabels(saved.partial)} from the last refresh: asking the provider again`);
  if(!saved)showAppLoader('Loading 2026 Arabic | عربي Movies & Catalog…');
  await refreshCatalogInBackground(plan,trigger);
  return true;
}

(async()=>{
  let loadedFromCache=false;
  let cacheSource=null,cacheSavedAt=0;
  let cachePartial=[]; // sections the saved catalog says the last refresh could not deliver (see applyLoaded)
  // 1. Instant 0ms synchronous Fast-Boot render from localStorage if available
  await bootStage('fast-boot',()=>{
    const fastBoot=store.get('fastBootV1',null,'object');
    if(fastBoot&&fastBoot.vod?.length){
      sec=historyList.length?'history':'vod';
      setCatalog(fastBoot,fastBoot.xtSession||null,false);
      cacheSource=Core.Refresh.sourceOf(fastBoot);
      loadedFromCache=true;
    }
  },dropStored('fastBootV1'));
  applyTvModeState(tvMode);

  // 2. Hydrate full catalog from IndexedDB or Electron disk cache
  let idbCat=null,hadIdbCatalog=false;
  await bootStage('catalog-cache',async()=>{
    idbCat=await idbCache.get('catalogV3');
    hadIdbCatalog=Boolean(idbCat);
    if(idbCat&&(idbCat.live?.length||idbCat.vod?.length||idbCat.series?.length)){
      cacheSavedAt=Number(idbCat.savedAt)||0;
      cachePartial=Core.Catalog.partialOf(idbCat);
      cacheSource=Core.Refresh.sourceOf(idbCat);
      setCatalog(idbCat,idbCat.xtSession||null,loadedFromCache);
      loadedFromCache=true;
    }else if(api){
      const diskCat=await api.loadCatalog();
      if(diskCat&&(diskCat.live?.length||diskCat.vod?.length||diskCat.series?.length)){
        cacheSavedAt=diskCat.savedAt?new Date(diskCat.savedAt).getTime():0;
        cachePartial=Core.Catalog.partialOf(diskCat);
        cacheSource=Core.Refresh.sourceOf(diskCat);
        setCatalog(diskCat,diskCat.xtSession||null,loadedFromCache);
        await idbCache.set('catalogV3',{...diskCat,savedAt:cacheSavedAt||Date.now()});
        loadedFromCache=true;
      }
    }
    idbCat=null; // hydrated: the raw payload (about 3.5 MB for 58,000 titles) must not stay alive through the network refresh below
  },async()=>{idbCat=null;hadIdbCatalog=false;await idbCache.set('catalogV3',null)});
  if(xtSession?.pass&&!$('#xp').value){
    $('#xp').value=xtSession.pass;
    saveXtDraft();
  }
  if(!loadedFromCache){
    await bootStage('legacy-cache',async()=>{
      const v2=store.get('cacheV2',null,'object');
      if(v2&&(v2.live?.length||v2.vod?.length||v2.series?.length)){
        sec=historyList.length?'history':'vod';
        cacheSavedAt=Number(v2.savedAt)||0;
        cachePartial=Core.Catalog.partialOf(v2);
        cacheSource=Core.Refresh.sourceOf(v2);
        setCatalog(v2,v2.xtSession||null,false);
        await idbCache.set('catalogV3',{...v2,savedAt:cacheSavedAt||Date.now()});
        loadedFromCache=true;
      }else{
        const legacy=store.get('cache',[],'array');
        if(legacy.length){
          const migratedM3u=legacy.map(c=>`#EXTINF:-1 tvg-logo="${c.logo||''}" group-title="${c.group||'Other'}",${c.name}\n${c.url}`).join('\n');
          setCatalog(parseM3UCatalog(migratedM3u),null,false);
          loadedFromCache=true; // from before catalogs were saved with their source: shown until the provider's own lists replace it
        }else{
          render();
        }
      }
    },dropStored('cacheV2'));
  }
  applyTvModeState(tvMode);

  // 3. If no cache exists yet, show loading screen until fetched; if cache is stale (> 4h), refresh in background while keeping cached UI live!
  // What is asked of the provider, and what may replace the saved list, is decided by Core.Refresh.plan (see refreshIfDue): a saved catalog
  // is only ever refreshed from its own source, a section that failed lately is left alone for a while, a snapshot or a partial cache is completed.
  Object.assign(savedCatalog,loadedFromCache
    ?{source:cacheSource,savedAt:cacheSavedAt,partial:cachePartial,incomplete:!hadIdbCatalog&&!api}
    :{source:null,savedAt:0,partial:[],incomplete:false});
  if(await refreshIfDue('start')){
    const firstFilm=document.querySelector('#list .ch');
    if(firstFilm&&tvMode&&!tvFocusedEl)setTvFocus(firstFilm);
  }else{
    hideAppLoader();
    if(!loadedFromCache){
      openDialogModal($('#dlg'));
    }
  }
  bootIdle.open(); // the first screen is complete: the search index, the rest of the list and the hero's backdrop may take their idle slots
})().catch(err=>{
  // Whatever happened, the loading screen must not stay up forever.
  hideAppLoader();
  bootIdle.open();
  SafetyNet.report(err,{source:'startup'});
});
// Reaching this line means the whole app script ran: from here on a crash is a toast, not a failed boot.
SafetyNet.markReady();
