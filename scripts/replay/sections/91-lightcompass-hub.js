"use strict";
const fs=require("fs"),os=require("os"),path=require("path");
const{assert}=require("../helpers");
const{MatchHistoryStore,summarizeEntry}=require("../../../src/main/matchHistoryStore");
const{registerHubIpc}=require("../../../src/main/hubIpc");
const{setupHub,disposeHub}=require("../../../src/main/hubBootstrap");
const{createBlunderLoop}=require("../../../src/main/blunderWiring");
const{mkHindsightSnap}=require("../helpers/hindsightFixtures");
const hub=require("../../../src/hub/hub.js");
const H=require("../helpers/lightcompassHub");
const{testStore,testVisual}=require("../helpers/lightcompassHubChecks");
const R=path.join(__dirname,"../../..");
const rd=(p)=>fs.readFileSync(path.join(R,p),"utf8");
const wait=(ms=20)=>new Promise((r)=>setTimeout(r,ms));
const ok=(c,m)=>assert(c,m);
function testArenaHistory() {
  const { recordGameStart, recordGameReview } = require("../../../src/main/historyRecorder");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-lc-arena-"));
  try {
    const file = path.join(tmp, "history.jsonl"), reviewHistory = new MatchHistoryStore(file);
    const state = { reviewHistory, sceneSync: { isArenaMatch: () => true } };
    for (const key of ["selectedDeckFull", "autoMatch", "lastOppArchetype", "lastOppRadarSlug"]) {
      Object.defineProperty(state, key, { get() { throw new Error(key); } });
    }
    const payload = { fingerprint: "arena-1" };
    const base = recordGameStart({ state, payload, mySlug: "old", oppSlug: "mage" });
    ok(base.mode === "arena" && base.mySlug === "arena" && base.myName === "地下竞技场" && base.oppName === "mage", "arena scene");
    state.isArenaMatch = false;
    const rv = { gameKey: payload.fingerprint, myDeckName: "old", oppArchetype: "old", card: "复盘" };
    recordGameReview({ state, isArena: true, rv, game: { oppArchetype: "old" }, oppSlug: "mage" });
    const disk = new MatchHistoryStore(file), e = disk.get(payload.fingerprint);
    ok(disk.summaries()[0].mode === "arena" && e.mode === "arena" && e.oppName === "mage", "arena persisted");
    ok(e.review.card === "复盘" && !JSON.stringify(e).includes("old") && rv.myDeckName === "old", "arena review isolated");
    state.isArenaMatch = true;
    state.sceneSync = null;
    const unknown = recordGameReview({ state, rv: { gameKey: "arena-2", oppArchetype: "old" } });
    ok(unknown.mode === "arena" && !unknown.oppName && unknown.oppSlug === "unknown", "no radar fallback");
    const standard = { reviewHistory, isArenaMatch: true, autoMatch: { userDeckName: "法师" }, lastOppRadarSlug: "priest" };
    const std = recordGameReview({ state: standard, isArena: false, rv: { gameKey: "std", oppArchetype: "牧师" } });
    ok(!("mode" in std) && std.myName === "法师" && std.oppSlug === "priest" && std.oppName === "牧师", "explicit standard");
    standard.isArenaMatch = false;
    standard.sceneSync = { isArenaMatch: () => true };
    ok(recordGameStart({ state: standard, payload: { fingerprint: "std-2" } }).myName === "法师", "state before scene");
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
async function testWiring(){
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"hs-lc-w-"));
try{
const file=path.join(tmp,"match-history.jsonl"),st=new MatchHistoryStore(file),notified=[];
const state={
cloudClient:{configured:true,async generatePostGameReview(){return{ok:true,status:"ready",advice:{summary:"T5 未解场",points:[{turn:5,verdict:"关键伏笔",reason:"T5 没解场",lesson:"先解场"}]}};}},
selectedDeckFull:{"卡组原型":"直伤法","卡组原型英文":"burn-mage"},lastOppArchetype:"任务牧",lastOppRadarSlug:"quest-priest",
cardTextIndex:new Map(),gameSeq:1,reviewHistory:st,hub:{onReviewSaved(e){notified.push(e);}},
};
const loop=createBlunderLoop({state,userDataDir:tmp,smokeTest:false,log:()=>{},telemetry:{logBlunderEnd:()=>{}}});
for(const turn of[5,6]){
loop.onTrackerSnapshot(mkHindsightSnap(turn,{myHp:18,oppHp:12,myAtk:5,oppAtk:3,myHand:["火球术"],oppPlayed:["血沼迅猛龙"]}),{hasLethal:false,lethalSteps:[],playSuggestion:null});
loop.onCardPlayed({name:"火球术",cardId:"C_火球术",turn,isCoinCard:false});
}
loop.onGameEnd({result:"loss",turns:9,fingerprint:"seed:lc-1",gameEndTs:Date.UTC(2026,11,17,1,39)});
await wait(40);
const e=st.list()[0];
ok(state.lastPostGameReview&&state.lastPostGameReview.source==="gemini"&&st.list().length===1&&e.id==="seed:lc-1"&&e.result==="loss"&&e.turns===9,"auto save");
ok(e.mySlug==="burn-mage"&&e.myName==="直伤法"&&e.oppSlug==="quest-priest"&&e.oppName==="任务牧"&&e.status==="ready"&&e.reviewReason==="loss_postgame_review","entry meta");
ok(e.review&&Array.isArray(e.review.localIssues)&&e.review.card&&notified.length===2&&notified[0].id==="seed:lc-1"&&new MatchHistoryStore(file).get("seed:lc-1").turns===9,"entry review/notify");
}finally{fs.rmSync(tmp,{recursive:true,force:true});}
}
async function testIpc(){
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"hs-lc-i-"));
try{
const env=path.join(tmp,".env.local");
fs.writeFileSync(env,"FOO=bar\nCOACH_PROVIDER=ollama\n","utf8");
const st=new MatchHistoryStore(path.join(tmp,"h.jsonl"));
st.add({id:"m1",endedAt:"2026-12-17T01:39:00Z",result:"loss",turns:9,myName:"直伤法",oppName:"任务牧",review:{source:"gemini",card:"本局定位：x"}});
const h={},c={f:0,t:0,focus:"",sync:0};
const state={
watcher:{},watcherStatus:{status:"watching"},cloudClient:{configured:true,model:"m",apiKey:"AIzaSyABCDEFGH12345678"},
windowManager:{isAnyTrackerVisible:()=>true,toggleTrackersVisible:()=>false},selectedDeckFull:{"卡组原型":"直伤法"},
coachController:{syncConfig:()=>{c.sync+=1;}},_refreshTrayMenu:()=>{c.t+=1;},
};
registerHubIpc({
ipcMain:{handle:(ch,fn)=>{h[ch]=fn;}},state,store:st,envFilePath:env,
hubWindow:{refreshTrayMenu:()=>{c.t+=1;},focusMatch:(id)=>{c.focus=id;}},
selectDeckByCode:async()=>({"卡组原型":"任务牧"}),flushTrackerPush:()=>{c.f+=1;},
});
const chs=["hub:status","hub:history:list","hub:history:get","hub:history:delete","hub:import-deck","hub:toggle-overlay","hub:focus-match","hub:save-api-key"];
ok(Object.keys(h).length===17&&chs.every((k)=>typeof h[k]==="function"),"17 channels");
const s=h["hub:status"]();
ok(s.logs.listening&&s.api.configured&&s.api.masked==="AIza...5678"&&s.overlay.visible&&s.deck.name==="直伤法","status");
ok(h["hub:history:list"]().entries[0].review===undefined&&h["hub:history:get"](null,"m1").entry.review.card.includes("本局定位"),"list/get");
const imp=await h["hub:import-deck"](null,"AAEC");
ok(imp.ok&&imp.name==="任务牧"&&c.f===1,"import");
const ov=h["hub:toggle-overlay"]();
ok(ov.ok&&!ov.visible&&c.t>=2&&h["hub:focus-match"](null,"m1").ok&&c.focus==="m1","overlay/focus");
ok(h["hub:history:delete"](null,"m1").deleted&&st.get("m1")===null,"delete");
const sv=h["hub:save-api-key"](null,"AIzaSyTestKey1234"),txt=fs.readFileSync(env,"utf8");
ok(sv.ok&&sv.masked==="AIza...1234"&&sv.configured&&c.sync===1&&txt.includes("FOO=bar")&&txt.includes("GEMINI_API_KEY=AIzaSyTestKey1234")&&txt.includes("COACH_PROVIDER=gemini"),"save key/env");
}finally{fs.rmSync(tmp,{recursive:true,force:true});}
}
function testBoot(){
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"hs-lc-b-"));
try{
const h={},state={selectedDeckFull:null,coachController:{syncConfig(){}}};
const hb=setupHub({app:null,ipcMain:{handle:(ch,fn)=>{h[ch]=fn;}},state,userDataDir:tmp,smokeTest:true});
ok(hb.window===null&&state.hub===hb&&state.reviewHistory===hb.store&&Object.keys(h).length===17,"smoke boot");
disposeHub(state);disposeHub(state);hb.dispose();
const cr={w:0,t:0,d:0,n:[]};
const fw={createWindow(){cr.w+=1;},createTray(){cr.t+=1;},notifyHistory(e){cr.n.push(e.id);return true;},refreshTrayMenu(){},focusMatch(){},show(){},destroy(){cr.d+=1;}};
let cap=null;
const st2={selectedDeckFull:null,coachController:{syncConfig(){}}};
const hb2=setupHub({app:null,ipcMain:{handle(){}},state:st2,userDataDir:tmp,smokeTest:false,windowFactory:(o)=>{cap=o;return fw;}});
ok(hb.window===null&&cap.iconIcoPath.includes("lightcompass.ico")&&cap.htmlPath.includes("hub.html")&&cap.preloadPath.includes("hubPreload.js"),"paths/dispose");
ok(cr.w===1&&cr.t===1&&hb2.window===fw&&hb2.onReviewSaved({id:"n1"})===true&&cr.n[0]==="n1","create/notify");
disposeHub(st2);
ok(cr.d===1&&hb2.window===null,"destroy");
const src=rd("src/main/hubWindow.js"),w=require("../../../src/main/hubWindow");
ok(w.HUB_TITLE==="圣光罗盘"&&w.HUB_WIDTH===1160&&w.HUB_HEIGHT===740&&w.HUB_MIN_WIDTH===920&&w.HUB_MIN_HEIGHT===600&&w.HUB_BG==="#111316","window consts");
for(const s of["buildHubTrayTemplate","legacyTrayItems","彻底退出","setMenuBarVisibility(false)","win.hide()","setToolTip(TITLE)"])ok(src.includes(s),s);
}finally{fs.rmSync(tmp,{recursive:true,force:true});}
}
async function testView(){
const{base,win,loc}=H.fixtures();
ok(hub.EMPTY_TEXT==="暂无对局记录 — 启动炉石传说对局后将自动记录并生成复盘"&&rd("src/hub/hub.html").includes(`>${hub.EMPTY_TEXT}<`),"empty text");
const row=hub.buildHistoryRow(base),es=[base,win,loc],v=hub.buildReviewView(base),lv=hub.buildReviewView(loc);
ok(row.title==="直伤法 vs 任务牧"&&row.meta==="T09 · 12-17 01:39 · 已复盘"&&row.result==="loss"&&row.hasReview===true&&hub.buildHistoryRow(win).meta.includes("无复盘"),"row");
ok(hub.filterHistory(es,"all").length===3&&hub.filterHistory(es,"loss").length===2&&hub.filterHistory(es,"reviewed").length===2,"filters");
ok(v.title==="直伤法 vs 任务牧"&&v.turnsText==="T09"&&v.timeText==="12-17 01:39"&&v.sourceTag==="Gemini"&&v.resultText==="负","header");
ok(v.sections.position[0]==="中期被抢血"&&v.sections.position[1]==="中期被抢血"&&v.sections.position[2].includes("终局血量 我18 / 敌12"),"position");
ok(v.sections.issues.length===2&&v.sections.issues[0].includes("T05")&&v.sections.advice.includes("先解场保血"),"issues/advice");
ok(v.rows.length===2&&v.rows[0].no==="01"&&v.rows[0].turnText==="T05"&&v.rows[0].local.includes("我出:火球术")&&v.rows[0].cloud.includes("关键伏笔")&&v.rows[1].no==="02","turns");
ok(lv.sourceTag==="本地摘要"&&lv.sections.issues[0]==="本局未记录到可分析的回合数据"&&lv.rows.length===0,"local fallback");
const{m,doc}=H.D(),C={data:[],details:{},calls:[],ls:{}},bridge=H.mkBridge(C);
const app=hub.createHubApp({doc,bridge});
await wait(10);
ok(m.emptyState.hidden===false&&m.reviewDetail.hidden===true&&m.historyList.children.length===0,"empty state");
C.data=[summarizeEntry(base),summarizeEntry(loc)];
C.details.m1=base;C.details.m3=loc;
C.ls.updated({id:"m1"});await wait(10);
ok(app.getState().entries.length===2&&app.getState().selectedId==="m1"&&m.emptyState.hidden===true&&m.reviewDetail.hidden===false,"init select");
ok(m.historyList.children.length===2&&m.historyList.children[0].className.includes("selected")&&m.historyList.children[0].children[1].textContent.includes("直伤法 vs 任务牧"),"list render");
ok(m.statusLogsDot.classList.contains("on")&&m.statusApiDot.classList.contains("on")&&m.reviewHeader.children.length===5&&m.reviewHeader.children[3].textContent==="Gemini"&&m.reviewSections.children.length===3,"detail render");
const tt=m.reviewTurns.children[0].textContent;
ok(tt.includes("关键回合 · 本地 / 云端")&&tt.includes("01")&&tt.includes("T05"),"turns render");
m.reviewHeader.children[4].click();await wait(10);
ok(C.calls.some((c)=>c[0]==="del"&&c[1]==="m1")&&app.getState().entries.length===1&&app.getState().selectedId==="m3","delete");
C.data=[summarizeEntry(base),summarizeEntry(win),summarizeEntry(loc)];
C.details.m2=win;
C.ls.updated({id:"m2"});await wait(10);
ok(app.getState().selectedId==="m2","updated select");
m.tabLoss.click();await wait(10);
ok(app.getState().filter==="loss"&&m.historyList.children.length===2,"loss tab");
m.tabReviewed.click();await wait(10);
ok(app.getState().filter==="reviewed"&&m.historyList.children.length===2,"reviewed tab");
C.ls.focus({id:"m3"});await wait(10);
ok(app.getState().selectedId==="m3","focus match");
}
module.exports=async function testLightCompassHub(){
console.log("\n=== 91. 圣光罗盘宽屏客户端 / 托盘 / 历史复盘落盘断言 ===");
testStore();
testArenaHistory();
await testWiring();
await testIpc();
testBoot();
await testView();
testVisual();
console.log("  [PASS] 历史落盘/裁剪/删除 + 自动入库 + 13 通道 IPC + 窗口托盘 + 主界面空态/复盘视图 + 视觉守卫");
};
