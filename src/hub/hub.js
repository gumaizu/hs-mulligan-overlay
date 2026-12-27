"use strict";
(function(root,factory){
const x=factory();
if(typeof module==="object"&&module.exports)module.exports=x;
else root.HsLightCompassHub=x;
})(typeof globalThis!=="undefined"?globalThis:this,function(){
const M=(typeof require==="function")?require("./hubModel.js"):(typeof globalThis!=="undefined"?globalThis.HsLightCompassModel:null);
const {EMPTY_TEXT,TABS,num,formatTime,parseCardSections,buildHistoryRow,filterHistory,computeSummary,buildReviewView}=M;
function createHubApp({doc=null,bridge=null}={}){
if(!doc)return null;
const $=(id)=>(doc.getElementById?doc.getElementById(id):null),E={};
for(const k of "statusLogsDot statusLogsText statusApiDot statusApiText deckBtn overlayBtn settingsBtn statTotal statWinRate statWins statLosses statReviewed tabAll tabLoss tabReviewed historySearchInput historyList emptyState reviewDetail reviewHeader reviewSections reviewTurns drawerMask drawer drawerTitle closeDrawerBtn deckPanel settingsPanel deckCodeInput deckImportBtn deckStatus providerSelect baseUrlRow baseUrlInput modelInput apiKeyInput apiKeySaveBtn cloudProbeBtn apiKeyMasked apiStatus cloudMetaStatus cloudRadarStatus cloudBlunderStatus cloudGeminiStatus cloudUsageToday cloudUsageWeek cloudRefreshBtn cloudRefreshStatus historyDigest".split(" "))E[k]=$(k);
const CV=(typeof require==="function")?require("./hubCloudView.js"):(typeof globalThis!=="undefined"?globalThis.HsLightCompassCloudView:null);
const BASIC_TEXT=(CV&&CV.BASIC_TEXT)||"基础版 · 纯本地免费";
const DV=(typeof require==="function")?require("./hubDigestView.js"):(typeof globalThis!=="undefined"?globalThis.HsLightCompassDigestView:null);
let ents=[],filter="all",query="",sel="",st={};
const mk=(tag,cls,text)=>{const n=doc.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=String(text);return n;};
const add=(p,c)=>(p.appendChild(c),c);
const call=(name,...a)=>{if(!bridge||typeof bridge[name]!=="function")return Promise.resolve(null);try{return Promise.resolve(bridge[name](...a)).catch(()=>null);}catch{return Promise.resolve(null);}};
const on=(el,evt,fn)=>{if(el&&typeof el.addEventListener==="function")el.addEventListener(evt,fn);};
const tog=(el,cls,flag)=>{if(el&&el.classList&&typeof el.classList.toggle==="function")el.classList.toggle(cls,Boolean(flag));};
const hide=(el,h)=>{if(el)el.hidden=h;};
const focused=(el)=>Boolean(el&&doc&&doc.activeElement&&doc.activeElement===el);
const syncProvider=()=>{
const open=Boolean(E.providerSelect&&E.providerSelect.value==="openai");
hide(E.baseUrlRow,!open);
if(E.apiKeyInput)E.apiKeyInput.placeholder=open?"sk-...":"AIza...";
};
const setTabs=()=>{tog(E.tabAll,"active",filter==="all");tog(E.tabLoss,"active",filter==="loss");tog(E.tabReviewed,"active",filter==="reviewed");};
const setFilter=(n)=>{filter=TABS.includes(n)?n:"all";setTabs();};
function renderSummary(){
const s=computeSummary(ents);
if(E.statTotal)E.statTotal.textContent=String(s.total);
if(E.statWinRate)E.statWinRate.textContent=s.winRate;
if(E.statWins)E.statWins.textContent=String(s.wins);
if(E.statLosses)E.statLosses.textContent=String(s.losses);
if(E.statReviewed)E.statReviewed.textContent=String(s.reviewed);
if(DV&&DV.renderReviewDigest)call("getHistoryDigest").then((r)=>{DV.renderReviewDigest(E.historyDigest,r&&r.digest);},()=>{});
}
function visibleEntries(){
const list=filterHistory(ents,filter),q=query.trim().toLowerCase();
return q?list.filter((e)=>{const r=buildHistoryRow(e);return `${r.title} ${r.meta}`.toLowerCase().includes(q);}):list;
}
function setStatus(s){
st=s&&typeof s==="object"?s:{};
const ai=st.api&&typeof st.api==="object"?st.api:null;
const basic=String(st.edition||(ai&&ai.edition)||"pro").toLowerCase()==="basic";
const li=Boolean((st.logs&&(st.logs.listening||st.logs.watching))||st.logWatching);
const api=basic?false:Boolean((st.api&&(st.api.configured||st.api.ready))||st.apiReady);
tog(E.statusLogsDot,"on",li);
if(CV&&CV.applyCloudStatus)CV.applyCloudStatus(E,st,{api,formatTime,num});else tog(E.statusApiDot,"on",api||basic);
if(E.statusLogsText)E.statusLogsText.textContent="日志监听";
if(E.statusApiText)E.statusApiText.textContent=basic||!api?"纯本地":"云端模型";
if(E.apiKeyMasked)E.apiKeyMasked.textContent=basic?BASIC_TEXT:api&&ai&&ai.masked?`当前密钥：${ai.masked}`:"纯本地运行 · 无需配置密钥";
if(E.apiStatus)E.apiStatus.textContent=basic?BASIC_TEXT:api?`云端已就绪${ai&&ai.model?` · ${ai.model}`:""}`:"纯本地模式 · 无需配置密钥";
for(const k of["providerSelect","baseUrlInput","apiKeyInput","apiKeySaveBtn","cloudProbeBtn"])if(E[k])E[k].disabled=basic;
if(ai){
if(E.providerSelect&&!focused(E.providerSelect))E.providerSelect.value=ai.provider==="openai"?"openai":"gemini";
if(E.baseUrlInput&&!focused(E.baseUrlInput))E.baseUrlInput.value=ai.baseUrl||"";
if(E.modelInput&&!focused(E.modelInput))E.modelInput.value=ai.model||"";
}
syncProvider();
}
function renderList(){
if(!E.historyList)return;E.historyList.textContent="";
for(const e of visibleEntries()){
const r=buildHistoryRow(e),b=mk("button",`history-row${String(e.id)===sel?" selected":""}`);
b.type="button";add(b,mk("span",`row-result ${r.result}`));
const body=add(b,mk("div","history-row-body"));
add(body,mk("div","row-title",r.title));add(body,mk("div","row-meta",r.meta));
on(b,"click",()=>select(r.id));add(E.historyList,b);
}
}
function showEmpty(){
hide(E.emptyState,false);hide(E.reviewDetail,true);
for(const k of ["reviewHeader","reviewSections","reviewTurns"])if(E[k])E[k].textContent="";
}
function section(title,lines,cls){
const s=mk("div",cls?`section ${cls}`:"section");add(s,mk("div","section-head",title));
const body=add(s,mk("div","section-body"));
for(const l of lines)add(body,mk("div","section-line",l));
return s;
}
function renderDetail(entry){
const v=buildReviewView(entry);hide(E.emptyState,true);hide(E.reviewDetail,false);
if(E.reviewHeader){
E.reviewHeader.textContent="";
add(E.reviewHeader,mk("span",`result-mark ${v.result}`,v.resultText));
add(E.reviewHeader,mk("span","header-title",v.title));
add(E.reviewHeader,mk("span","header-meta",`${v.turnsText} · ${v.timeText}`));
add(E.reviewHeader,mk("span","source-tag",v.sourceTag));
const del=mk("button","header-delete","删除");del.type="button";
on(del,"click",()=>deleteEntry(entry.id));add(E.reviewHeader,del);
}
if(E.reviewSections){
E.reviewSections.textContent="";
add(E.reviewSections,section("本局定位",v.sections.position,"sec-pos"));
add(E.reviewSections,section("核心问题",v.sections.issues,"sec-issue"));
add(E.reviewSections,section("改进建议",v.sections.advice,"sec-advice"));
}
if(E.reviewTurns){
E.reviewTurns.textContent="";
const s=mk("div","section");add(s,mk("div","section-head","关键回合 · 本地 / 云端"));
const body=add(s,mk("div","section-body"));
if(!v.rows.length)add(body,mk("div","section-line dim","暂无关键回合数据"));
for(const r of v.rows){
const w=mk("div","turn-row");add(w,mk("span","turn-no",r.no));
const main=add(w,mk("div","turn-main"));add(main,mk("div","turn-head",r.turnText));
const cols=add(main,mk("div","turn-cols"));
const lc=add(cols,mk("div","turn-col"));add(lc,mk("div","turn-col-label","本地"));add(lc,mk("div","turn-col-text",r.local));
const cc=add(cols,mk("div","turn-col"));add(cc,mk("div","turn-col-label","云端"));
add(cc,mk("div",`turn-col-text${r.cloud==="云端未点评"?" empty":" cloud"}`,r.cloud));
add(body,w);
}
add(E.reviewTurns,s);
}
}
function select(id){
const key=String(id==null?"":id);sel=key;renderList();
if(!key){showEmpty();return Promise.resolve();}
return call("getHistory",key).then((res)=>{if(sel!==key)return;const e=res&&res.entry;if(!e)showEmpty();else renderDetail(e);});
}
function refresh(pref){
return call("listHistory").then((res)=>{
ents=res&&Array.isArray(res.entries)?res.entries:[];renderSummary();
const p=pref==null?"":String(pref),vis0=filterHistory(ents,filter);
if(p&&ents.some((e)=>String(e.id)===p)&&!vis0.some((e)=>String(e.id)===p))setFilter("all");
renderList();
const vis=visibleEntries();let pick="";
if(p&&vis.some((e)=>String(e.id)===p))pick=p;
else if(sel&&vis.some((e)=>String(e.id)===sel))pick=sel;
else if(vis.length)pick=String(vis[0].id);
if(!pick){sel="";renderList();showEmpty();return;}
return select(pick);
});
}
const deleteEntry=(id)=>call("deleteHistory",id).then(()=>{sel="";return refresh("");});
const refreshStatus=()=>call("getStatus").then((res)=>setStatus(res||{}));
function openDrawer(mode){
const deck=mode==="deck";
hide(E.drawer,false);hide(E.drawerMask,false);hide(E.deckPanel,!deck);hide(E.settingsPanel,deck);
if(E.drawerTitle)E.drawerTitle.textContent=deck?"导入卡组":"设置";
if(E.deckStatus)E.deckStatus.textContent="";
if(deck&&E.deckCodeInput&&E.deckCodeInput.focus)E.deckCodeInput.focus();
}
const closeDrawer=()=>{hide(E.drawer,true);hide(E.drawerMask,true);};
function bind(){
on(E.tabAll,"click",()=>{setFilter("all");refresh(sel);});
on(E.tabLoss,"click",()=>{setFilter("loss");refresh("");});
on(E.tabReviewed,"click",()=>{setFilter("reviewed");refresh("");});
on(E.historySearchInput,"input",()=>{query=String(E.historySearchInput.value||"");renderList();});
on(E.deckBtn,"click",()=>openDrawer("deck"));on(E.settingsBtn,"click",()=>openDrawer("settings"));
on(E.closeDrawerBtn,"click",closeDrawer);on(E.drawerMask,"click",closeDrawer);
on(E.overlayBtn,"click",()=>call("toggleOverlay").then((r)=>{if(r&&r.ok)refreshStatus();}));
on(E.deckImportBtn,"click",()=>{
const code=E.deckCodeInput?String(E.deckCodeInput.value||"").trim():"";
if(!code){if(E.deckStatus)E.deckStatus.textContent="请输入卡组代码";return;}
call("importDeck",code).then((r)=>{
if(E.deckStatus)E.deckStatus.textContent=(r&&r.message)||(r&&r.ok?"已导入":"导入失败");
if(r&&r.ok){if(E.deckCodeInput)E.deckCodeInput.value="";refreshStatus();}
});
});
on(E.providerSelect,"change",syncProvider);
on(E.apiKeySaveBtn,"click",()=>{
const payload={
provider:E.providerSelect&&E.providerSelect.value==="openai"?"openai":"gemini",
baseUrl:E.baseUrlInput?String(E.baseUrlInput.value||"").trim():"",
apiKey:E.apiKeyInput?String(E.apiKeyInput.value||"").trim():"",
model:E.modelInput?String(E.modelInput.value||"").trim():"",
};
call("saveApiKey",payload).then((r)=>{
if(E.apiKeyMasked)E.apiKeyMasked.textContent=(r&&r.masked?`当前密钥：${r.masked}`:"")||(r&&r.message)||"";
if(E.apiKeyInput&&r&&r.ok)E.apiKeyInput.value="";
if(r&&r.ok)refreshStatus();
});
});
on(E.cloudProbeBtn,"click",()=>{
if(E.cloudProbeBtn)E.cloudProbeBtn.disabled=true;
if(E.apiStatus)E.apiStatus.textContent="正在测速…";
call("refreshCloud",{force:false,probe:true}).then((r)=>{
if(E.cloudProbeBtn)E.cloudProbeBtn.disabled=false;
if(r&&r.status)setStatus(r.status);
if(String(st.edition||(st.api&&st.api.edition)||"").toLowerCase()==="basic"){if(E.apiStatus)E.apiStatus.textContent=BASIC_TEXT;return;}
const p=r&&r.results&&r.results.geminiProbe;
if(p&&p.ok){if(E.apiStatus)E.apiStatus.textContent=`连通正常 · ${Number(p.latencyMs)||0}ms${p.model?` · ${p.model}`:""}`;}
else{if(E.apiStatus)E.apiStatus.textContent=`测速失败：${(p&&p.status)||"error"}${p&&p.error?` (${p.error})`:""}`;}
});
});
on(E.cloudRefreshBtn,"click",()=>{
if(E.cloudRefreshBtn)E.cloudRefreshBtn.disabled=true;
if(E.cloudRefreshStatus)E.cloudRefreshStatus.textContent="正在刷新云端…";
call("refreshCloud").then((r)=>{
if(E.cloudRefreshBtn)E.cloudRefreshBtn.disabled=false;
if(r&&r.status)setStatus(r.status);else refreshStatus();
if(E.cloudRefreshStatus&&!(r&&r.status&&r.status.cloud&&r.status.cloud.lastRefreshAt))E.cloudRefreshStatus.textContent=r&&r.ok?"已完成刷新":"刷新失败";
});
});
}
bind();
if(bridge&&typeof bridge.onHistoryUpdated==="function")bridge.onHistoryUpdated((p)=>refresh(p&&p.id));
if(bridge&&typeof bridge.onFocusMatch==="function")bridge.onFocusMatch((p)=>{const id=p&&p.id;if(id)select(id);else refresh("");});
if(bridge&&typeof bridge.onStatusUpdated==="function")bridge.onStatusUpdated((p)=>{if(p&&typeof p==="object")setStatus(p);else refreshStatus();});
if(bridge&&typeof bridge.onRefresh==="function")bridge.onRefresh(()=>{refreshStatus();refresh(sel);});
refreshStatus();refresh("");
return{refresh,select,refreshStatus,getState:()=>({entries:ents.slice(),filter,selectedId:sel,status:st})};
}
if(typeof document!=="undefined"&&typeof window!=="undefined"){
const boot=()=>{if(window.__hsLightCompassApp)return;try{window.__hsLightCompassApp=createHubApp({doc:document,bridge:window.lightCompass||null});}catch{}};
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",boot);else boot();
}
return{EMPTY_TEXT,TABS,formatTime,parseCardSections,buildHistoryRow,filterHistory,computeSummary,buildReviewView,createHubApp};
});
