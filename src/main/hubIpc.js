"use strict";
/** 圣光罗盘主进程 IPC（零 Electron 依赖，依赖注入便于单测）。 */
const fs=require("fs");
const{isUsableKey,resolveProviderConfig,normalizeChatCompletionsUrl,resolveEdition}=require("../core/coachProvider");
const{buildCloudStatus,refreshCloudClients}=require("./hubCloudStatus");
const{buildReviewDigest}=require("../core/reviewDigest");
const{recommendMetaDecksByCollection}=require("../core/collectionDeckRecommender");
const{readConstructedMemory,readCollectionMemory}=require("./hsMemoryBridge");
const{REPO_ENV_PATH,maskKey,upsertEnvFile,readEnvFile}=require("./hubEnv");
function buildHubStatus(state,opts={}){
const s=state||{},env=opts.env||process.env,cloud=s.cloudClient||null,provider=resolveProviderConfig(env);
const edition=provider.edition||"pro",basic=edition==="basic";
const repoEnvPath=opts.repoEnvPath===undefined?REPO_ENV_PATH:opts.repoEnvPath;
const envPaths=Array.isArray(s._hubEnvPaths)&&s._hubEnvPaths.length?s._hubEnvPaths:[repoEnvPath,opts.envFilePath||s._hubEnvFilePath||""];
const prov=basic?"local":String(env.COACH_PROVIDER||"").trim().toLowerCase()==="openai"?"openai":"gemini";
const keyOrder=prov==="openai"?["COACH_API_KEY","GEMINI_API_KEY"]:["GEMINI_API_KEY","COACH_API_KEY"];
const files=basic?[]:envPaths.map((p)=>readEnvFile(p));
let key="";
if(!basic)for(const c of[cloud&&cloud.configured?cloud.apiKey:"",...keyOrder.map((k)=>env[k]),...files.flatMap((e)=>e?keyOrder.map((k)=>e[k]):[])]){
if(isUsableKey(c)){key=String(c).trim();break;}
}
const configured=basic?false:Boolean((cloud&&cloud.configured)||provider.configured||key);
const ws=s.watcherStatus||{},w=s.watcher||null,logsStatus=String(ws.status||(w?"watching":"init"));
const running=Boolean(w)&&(typeof w._running!=="boolean"||w._running);
const listening=running&&logsStatus!=="error"&&logsStatus!=="stopped"&&logsStatus!=="no_logs_dir";
let overlayVisible=false;
try{
if(s.windowManager&&typeof s.windowManager.isAnyTrackerVisible==="function")overlayVisible=Boolean(s.windowManager.isAnyTrackerVisible());
}catch{
overlayVisible=false;
}
const deck=s.selectedDeckFull||null,model=basic?"":(cloud&&cloud.model)||provider.model||env.COACH_MODEL||"";
return{
logs:{status:logsStatus,listening,watching:listening,logsDir:ws.logsDir||ws.filePath||""},
api:{configured,ready:configured,model,masked:key?maskKey(key):"",provider:prov,baseUrl:basic?"":String(env.COACH_BASE_URL||"").trim(),edition},
apiReady:configured,
edition,
logWatching:listening,
overlay:{visible:overlayVisible},
cloud:buildCloudStatus(s),
deck:{
code:s.myDeckCode||(s.configStore&&typeof s.configStore.get==="function"?s.configStore.get("selectedDeckCode"):"")||"",
name:(deck&&(deck["卡组原型"]||deck["卡组名称"]))||(s.autoMatch&&s.autoMatch.archetype)||"",
},
};
}
function registerHubIpc({
ipcMain,
state,
hubWindow=null,
store=null,
envFilePath="",
fsImpl=fs,
selectDeckByCode=null,
flushTrackerPush=null,
notifyStatus=null,
env=null,
repoEnvPath,
}={}){
const history=store||(state&&state.reviewHistory)||null;
const statusOpts={envFilePath};
if(env)statusOpts.env=env;
if(repoEnvPath!==undefined)statusOpts.repoEnvPath=repoEnvPath;
const getStatus=()=>buildHubStatus(state,statusOpts);
const pushStatus=()=>{
if(typeof notifyStatus!=="function")return;
try{
notifyStatus(getStatus());
}catch{
// ignore
}
};
const emit=()=>{
if(typeof flushTrackerPush!=="function")return;
try{
flushTrackerPush();
}catch{
// ignore
}
};
const winState=()=>(hubWindow&&typeof hubWindow.getHubWindowState==="function"?hubWindow.getHubWindowState():{maximized:false,fullScreen:false});
const winCall=(method)=>{
if(!hubWindow||typeof hubWindow[method]!=="function")return{ok:false};
try{
const st=hubWindow[method]();
return{ok:true,...(st&&typeof st==="object"?st:{})};
}catch{
return{ok:false};
}
};
const handlers={
"hub:status":()=>({ok:true,...getStatus()}),
"hub:refresh-cloud":async(_ev,opts)=>{
const r=await refreshCloudClients(state,{force:Boolean(opts&&opts.force),flushBlunders:true,probeCloud:Boolean(opts&&opts.probe)});
pushStatus();
return{...r,status:getStatus()};
},
"hub:win-minimize":()=>winCall("minimizeHub"),
"hub:win-toggle-maximize":()=>winCall("toggleMaximizeHub"),
"hub:win-toggle-fullscreen":()=>winCall("toggleFullscreenHub"),
"hub:win-close":()=>winCall("closeHubToTray"),
"hub:win-state":()=>({ok:true,...winState()}),
"hub:history:list":()=>({ok:true,entries:history?history.summaries():[]}),
"hub:history:digest":(_ev,opts)=>({ok:true,digest:buildReviewDigest(history?history.list():[],opts||{})}),
"hub:history:get":(_ev,id)=>({ok:true,entry:history?history.get(id):null}),
"hub:history:delete":(_ev,id)=>{
const deleted=history?history.delete(id):false;
return{ok:true,deleted,entries:history?history.summaries():[]};
},
"hub:import-deck":async(_ev,rawCode)=>{
const code=String(rawCode==null?"":rawCode).trim().slice(0,500);
if(!code)return{ok:false,message:"请输入卡组代码"};
if(typeof selectDeckByCode!=="function")return{ok:false,message:"卡组数据尚未就绪"};
let full=null;
try{
full=await selectDeckByCode(code,{isManual:true});
}catch(err){
return{ok:false,message:`导入失败：${(err && err.message) || String(err)}`};
}
if(!full)return{ok:false,message:"未匹配到该卡组代码，请检查后重试"};
if(state)state.myDeckCode=code;
emit();
pushStatus();
const name=full["卡组原型"]||full["卡组名称"]||"";
return{
ok:true,
code,
name,
classZh:full["职业"]||"",
message:`已导入：${name || code.slice(0, 12)}`,
};
},
"hub:toggle-overlay":()=>{
const wm=state&&state.windowManager;
if(!wm||typeof wm.toggleTrackersVisible!=="function")return{ok:false,visible:false};
let visible=false;
try{
visible=Boolean(wm.toggleTrackersVisible());
}catch{
visible=false;
}
emit();
try{
if(typeof state._refreshTrayMenu==="function")state._refreshTrayMenu();
}catch{
// ignore
}
if(hubWindow&&typeof hubWindow.refreshTrayMenu==="function")hubWindow.refreshTrayMenu();
pushStatus();
return{ok:true,visible};
},
"hub:focus-match":(_ev,matchId)=>{
if(!hubWindow)return{ok:false};
const id=String(matchId==null?"":matchId);
if(typeof hubWindow.focusMatch==="function")hubWindow.focusMatch(id);
else if(typeof hubWindow.show==="function")hubWindow.show();
return{ok:true,id};
},
"hub:save-api-key":(_ev,raw)=>{
if(resolveEdition(env||process.env)==="basic")return{ok:false,configured:false,masked:"",message:"基础版 · 纯本地免费（无需配置密钥）",edition:"basic"};
const obj=raw&&typeof raw==="object";
const src=obj?raw:{apiKey:raw};
const prov=obj&&String(src.provider||"").trim().toLowerCase()==="openai"?"openai":"gemini";
const base=obj?String(src.baseUrl==null?"":src.baseUrl).trim().slice(0,300):"";
const key=String(src.apiKey==null?"":src.apiKey).replace(/\s+/g,"").trim().slice(0,300);
const model=obj?String(src.model==null?"":src.model).trim().slice(0,120):"";
if(!obj&&!key)return{ok:false,configured:false,masked:"",message:"请输入 Gemini API Key"};
const normBase=base?normalizeChatCompletionsUrl(base):"";
if(prov==="openai"&&base&&!normBase)return{ok:false,configured:false,masked:"",message:"端点 URL 非法（须以 http:// 或 https:// 开头）"};
let exist="";
if(obj&&!key){
const files=[envFilePath,repoEnvPath===undefined?REPO_ENV_PATH:repoEnvPath].map((p)=>readEnvFile(p));
const order=prov==="openai"?["COACH_API_KEY","GEMINI_API_KEY"]:["GEMINI_API_KEY","COACH_API_KEY"];
for(const c of[...order.map((k)=>process.env[k]),...files.flatMap((e)=>e?order.map((k)=>e[k]):[])]){
if(isUsableKey(c)){exist=String(c).trim();break;}
}
if(!exist)return{ok:false,configured:false,masked:"",message:prov==="openai"?"请输入 API Key":"请输入 Gemini API Key"};
}
const updates=obj?(prov==="openai"?{COACH_PROVIDER:"openai",COACH_BASE_URL:normBase}:{COACH_PROVIDER:"gemini",COACH_BASE_URL:""}):{COACH_PROVIDER:"gemini",GEMINI_API_KEY:key};
if(obj){
if(model)updates.COACH_MODEL=model;
if(key)updates[prov==="openai"?"COACH_API_KEY":"GEMINI_API_KEY"]=key;
}
try{
if(envFilePath)upsertEnvFile(fsImpl,envFilePath,updates);
}catch{
return{ok:false,configured:false,masked:"",message:"写入配置失败"};
}
process.env.COACH_PROVIDER=updates.COACH_PROVIDER;
if(obj){
if(prov==="openai"&&normBase)process.env.COACH_BASE_URL=normBase;else delete process.env.COACH_BASE_URL;
if(model)process.env.COACH_MODEL=model;
}
if(key)process.env[obj&&prov==="openai"?"COACH_API_KEY":"GEMINI_API_KEY"]=key;
const effKey=key||exist;
let configured=false;
try{
if(state&&state.coachController&&typeof state.coachController.syncConfig==="function"){
state.coachController.syncConfig();
}else if(state&&state.cloudClient&&typeof state.cloudClient.configure==="function"){
state.cloudClient.configure({apiKey:effKey});
}
configured=Boolean(state&&state.cloudClient&&state.cloudClient.configured);
}catch{
configured=false;
}
pushStatus();
const masked=maskKey(effKey);
return{
ok:true,
configured,
masked,
message:configured?`已保存：${masked}`:"已写入配置，但密钥未通过校验",
};
},
"hub:memory:constructed":async(_ev,opts)=>{
const r=await readConstructedMemory(opts||{});
if(!r||!r.ok)return{ok:false,reason:(r&&r.reason)||"unavailable"};
return r;
},
"hub:memory:collection-recommend":async(_ev,opts)=>{
const coll=await readCollectionMemory(opts||{});
if(!coll||!coll.ok)return{ok:false,reason:(coll&&coll.reason)||"unavailable"};
const decks=(state&&state.dataClient&&Array.isArray(state.dataClient.decks))?state.dataClient.decks:[];
const rec=recommendMetaDecksByCollection({ownedCards:coll.cards,arcaneDust:coll.dust,decks,limit:(opts&&opts.limit)||10});
return{ok:true,source:"memory",uniqueCards:coll.uniqueCards,totalOwned:coll.totalOwned,...rec};
},
};
for(const[channel,fn]of Object.entries(handlers))ipcMain.handle(channel,fn);
return handlers;
}
module.exports={registerHubIpc,buildHubStatus};
