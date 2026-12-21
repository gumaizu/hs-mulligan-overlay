"use strict";
const fs=require("fs"),path=require("path"),assert=require("assert"),openDb=require("../../../src/core/openCardDb");
const {createHandMetaTracker:create}=require("../../../src/core/handMetaTracker");
const {formatHandSlotBadge:badge,buildOpponentHandSignals:signals}=require("../../../src/core/handSignals");
const R=path.join(__dirname,"../../.."),DATA=path.join(R,"data/cards-open.json");
const TRK=path.join(R,"src/core/handMetaTracker.js"),SIG=path.join(R,"src/core/handSignals.js");
const CN="GAME_005",FI="CS2_029",KB="CS2_142",MS="EX1_277",NC="NEW_1";
const DB={cards:{[CN]:{name:"幸运币"},[FI]:{name:"火球术"},[KB]:{name:"狗头人地卜师"},[MS]:{name:"奥术飞弹"},[NC]:{name:"发现的法术"}}};
const eq=assert.strictEqual,dp=assert.deepStrictEqual,z=(id,fz,tz,p,x)=>({entityId:id,controller:2,fromZone:fz,toZone:tz,zonePosition:p,...x});
const zc=(t,o)=>t.onEntityZoneChange(o),en=(t,i,p,x)=>zc(t,z(i,"DECK","HAND",p,x));
const rd=(t,n)=>{t.setTurn(n);t.onStepChange("BEGIN_MULLIGAN");t.onStepChange("MAIN_READY");};
const by=(h,i)=>h.find(x=>x.entityId===i),gt=(t,i)=>by(t.getOpponentHand(),i);
const rv=(t,i,c)=>t.onEntityRevealed({entityId:i,cardId:c}),hd=(t,i)=>t.onEntityHidden({entityId:i});
function tB(){
for(const [f,m] of [[TRK,6500],[SIG,4500],[__filename,8500]]){const n=fs.statSync(f).size;assert(n<=m,`${path.basename(f)}>${m}:${n}`);}
for(const f of [TRK,SIG])assert(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(f,"utf8")));
}
function tM(){
const t=create();t.setTurn(0);t.onStepChange("BEGIN_MULLIGAN");
for(let i=1;i<=3;i++)en(t,100+i,i,{cardId:FI});
zc(t,z(102,"HAND","DECK",0));en(t,104,2,{cardId:KB});t.onStepChange("MAIN_READY");
const h=t.getOpponentHand();
dp(h.map(x=>[x.entityId,x.origin,x.zonePosition,x.knownCardId]),[[101,"MULLIGAN_KEPT",1,null],[104,"MULLIGAN_REDRAW",2,null],[103,"MULLIGAN_KEPT",3,null]]);
h[0].tags.push("X");dp(t.getOpponentHand()[0].tags,[]);JSON.stringify(t.getOpponentHand());t.reset();eq(t.getOpponentHand().length,0);
}
function tC(){
const t=create({oppGoingSecond:true});t.setTurn(0);t.onStepChange("BEGIN_MULLIGAN");
for(let i=1;i<=4;i++)en(t,200+i,i,{cardId:FI});
zc(t,z(299,"GAME","HAND",5,{creatorEntityId:0}));zc(t,{entityId:301,controller:1,fromZone:"DECK",toZone:"HAND",zonePosition:1,cardId:FI});
t.onStepChange("MAIN_READY");const h=t.getOpponentHand(),c=by(h,299);
dp([h.length,c.origin,c.knownCardId,c.zonePosition],[5,"COIN",CN,5]);eq(h.filter(x=>x.origin==="MULLIGAN_KEPT").length,4);
const s=signals(h,{currentTurn:10,staleTurns:4,db:DB});dp([s.hasCoin,s.keptCount,s.staleHoldCount],[true,4,4]);
zc(t,z(300,"SETASIDE","HAND",6,{isCoin:true}));dp([gt(t,300).origin,gt(t,300).knownCardId],["COIN",CN]);
hd(t,299);eq(gt(t,299).knownCardId,CN);
}
function tCr(){
const t=create();rd(t,3);t.onBlockStart({type:"POWER",entityId:"s1",cardId:KB});t.onBlockStart({type:"TRIGGER",entityId:"s2",cardId:MS});
const a=(i,p,x)=>zc(t,z(i,"SETASIDE","HAND",p,{cardId:NC,...x}));
a("c1",1,{creatorEntityId:"s1",creatorCardId:FI,displayedCreatorCardId:MS});a("c2",2,{creatorEntityId:"s1",creatorCardId:FI});
a("c3",3,{creatorEntityId:"s1"});a("c4",4,{});t.onBlockStart({type:"TRIGGER",entityId:"s3"});rv(t,"s3",FI);
a("c5",5,{});t.onBlockEnd();t.onBlockEnd();a("c6",6,{});t.onBlockEnd();
const h=t.getOpponentHand();dp(["c1","c2","c3","c4","c5","c6"].map(i=>by(h,i).creatorCardId),[MS,FI,KB,MS,FI,KB]);
assert(h.every(x=>x.origin==="CREATED"&&x.knownCardId===NC));
const s=signals(h,{db:DB}),c1=by(s.createdCards,"c1");dp([s.createdCards.length,c1.name,c1.creatorName],[6,"发现的法术","奥术飞弹"]);
eq(badge(by(h,"c4"),{db:DB}),"[衍:奥术飞弹]");
}
function tR(){
const t=create();rd(t,4);en(t,401,1);rv(t,401,FI);zc(t,z(401,"HAND","PLAY",0));zc(t,z(401,"PLAY","HAND",1));
let m=gt(t,401);dp([m.origin,m.knownCardId],["RETURNED",FI]);hd(t,401);eq(gt(t,401).knownCardId,FI);eq(badge(m,{db:DB}),"[回:火球术]");
en(t,402,2);zc(t,z(402,"HAND","PLAY",0));rv(t,402,KB);zc(t,z(402,"PLAY","HAND",2));
m=gt(t,402);dp([m.origin,m.knownCardId],["RETURNED",KB]);hd(t,402);eq(gt(t,402).knownCardId,KB);
en(t,403,3);rv(t,403,FI);hd(t,403);eq(gt(t,403).knownCardId,null);
eq(badge({origin:"RETURNED",enteredTurn:4,knownCardId:null,tags:[]},{db:DB}),"[回]");
eq(badge({origin:"RETURNED",enteredTurn:4,knownCardId:FI,tags:["HAND_BUFFED"]},{db:DB}),"[回:火球术·增益]");
}
function tT(){
const t=create();rd(t,2);en(t,501,1);en(t,502,2);en(t,503,3);
t.onTagChange({entityId:501,tag:"ZONE_POSITION",value:4});dp(t.getOpponentHand().map(x=>x.entityId),[502,503,501]);
t.onTagChange({entityId:503,tag:"FORGED",value:1});t.onTagChange({entityId:503,tag:"FORGED",value:1});
t.markHandTag("HAND_BUFFED",[502,503,502,999]);t.markHandTag("DISCOUNTED",[502]);
t.markHandTag("HAND_BUFFED",[502]);t.markHandTag("NOPE",[502]);
dp([gt(t,501).tags,gt(t,502).tags,gt(t,503).tags],[[],["HAND_BUFFED","DISCOUNTED"],["FORGED","HAND_BUFFED"]]);
const b=(o,x)=>badge({origin:o,enteredTurn:3,tags:[],...x},{db:DB});
for(const [a,e] of [[b("DRAWN"),"[T3]"],[b("DRAWN",{tags:["HAND_BUFFED","FORGED"]}),"[T3·增益·锻造]"],[b("MULLIGAN_KEPT",{enteredTurn:1}),"[留]"],[b("MULLIGAN_REDRAW",{enteredTurn:1}),"[换]"],[b("COIN",{knownCardId:CN,enteredTurn:0}),"[币]"],[b("DRAWN",{knownCardId:FI}),"[明:火球术]"],[b("DRAWN",{knownCardId:"MISSING"}),"[明:MISSING]"],[b("CREATED",{creatorCardId:KB}),"[衍:狗头人地卜师]"],[b("RETURNED",{knownCardId:FI}),"[回:火球术]"],[b("RETURNED"),"[回]"]])eq(a,e);
}
function tD(){
const t=create();rd(t,5);en(t,601,1);rv(t,601,FI);eq(gt(t,601).knownCardId,FI);
zc(t,z(601,"HAND","DECK",0));eq(t.getOpponentHand().length,0);
en(t,601,1,{cardId:KB});let m=gt(t,601);dp([m.origin,m.knownCardId,m.enteredTurn],["DRAWN",null,5]);
zc(t,z(601,"HAND","DECK",0));zc(t,z(601,"PLAY","HAND",1));m=gt(t,601);dp([m.origin,m.knownCardId],["RETURNED",null]);
}
function tS(){
const sl=(i,p,n,o,k,g,c)=>({entityId:i,zonePosition:p,enteredTurn:n,origin:o,creatorCardId:c||null,knownCardId:k||null,tags:g||[]});
const h=[sl(1,1,1,"MULLIGAN_KEPT"),sl(2,2,1,"MULLIGAN_KEPT",0,["HAND_BUFFED"]),sl(3,3,1,"MULLIGAN_REDRAW"),sl(4,4,0,"COIN",CN),sl(5,5,3,"CREATED",NC,["FORGED"],KB),sl(6,6,4,"DRAWN",FI,["DISCOUNTED"]),sl(7,7,5,"RETURNED",KB),sl(8,8,5,"RETURNED")];
const s=signals(h,{currentTurn:6,staleTurns:4,db:DB});
dp([s.handCount,s.keptCount,s.returnedCount,s.staleHoldCount,s.hasCoin],[8,2,2,2,true]);
dp(s.slots,["[留]","[留·增益]","[换]","[币]","[衍:狗头人地卜师·锻造]","[明:火球术·减费]","[回:狗头人地卜师]","[回]"]);
eq(s.knownCards.length,4);eq(s.knownCards.find(x=>x.cardId===FI).name,"火球术");
dp([s.createdCards.length,s.createdCards[0].creatorName,s.createdCards[0].name],[1,"狗头人地卜师","发现的法术"]);
assert(!s.summaryText.includes("\n")&&["回2","滞留2","有币","火球术"].every(k=>s.summaryText.includes(k)));
eq(signals(h.slice(0,3),{currentTurn:4,staleTurns:4,db:DB}).staleHoldCount,0);
}
function tSt(){
const {buildIntelHtml}=require("../../../src/renderer/intelStrip"),o=(b,g,k,t)=>({badge:b,origin:g,knownCardId:k||null,enteredTurn:t});
const h=buildIntelHtml({oppHand:{handCount:5,slots:[o("[留]","MULLIGAN_KEPT",0,1),o("[换]","MULLIGAN_REDRAW",0,1),o("[回:火球术]","RETURNED",FI,4),o("[回]","RETURNED",0,5),o("[明:狗头人地卜师]","DRAWN",KB,3)]}}).html;
for(const s of ["intel-slot kept","起手保留","第1回合入","intel-slot redraw","起手换入","intel-slot returned revealed","回手牌 · 明牌 · 第4回合入",'intel-slot returned"',"回手牌 · 第5回合入","intel-slot revealed","牌库抽取"])assert(h.includes(s),s);
}
function tRl(){
if(!fs.existsSync(DATA))return;
try{openDb.setOpenDbFile(null);openDb.setOpenDbIndex(null);
const c=openDb.getCardMeta(FI)||openDb.getCardMeta("CORE_"+FI);if(!c)return;
const s=signals([{entityId:1,zonePosition:1,enteredTurn:3,origin:"DRAWN",creatorCardId:null,knownCardId:c.id,tags:[]}],{currentTurn:5});
assert(s.slots[0].includes(c.name));eq(s.knownCards[0].name,c.name);assert(s.summaryText.includes(c.name));
}finally{openDb.setOpenDbIndex(null);openDb.setOpenDbFile(null);}
}
module.exports=async function section99(){
assert(require("../index").listSections().some(f=>f.startsWith("99-")),"99缺失");
tB();tM();tC();tCr();tR();tT();tD();tS();tSt();tRl();console.log("  [99] hand-meta-tracker OK");
};