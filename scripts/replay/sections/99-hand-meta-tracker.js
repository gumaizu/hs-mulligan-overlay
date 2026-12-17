"use strict";
const fs=require("fs"),path=require("path"),assert=require("assert");
const openDb=require("../../../src/core/openCardDb");
const {createHandMetaTracker:create}=require("../../../src/core/handMetaTracker");
const {formatHandSlotBadge:badge,buildOpponentHandSignals:signals}=require("../../../src/core/handSignals");
const ROOT=path.join(__dirname,"../../.."),DATA=path.join(ROOT,"data/cards-open.json");
const TRACKER=path.join(ROOT,"src/core/handMetaTracker.js"),SIGNALS=path.join(ROOT,"src/core/handSignals.js");
const COIN="GAME_005",FIRE="CS2_029",KOB="CS2_142",MISSILE="EX1_277",NEWC="NEW_1";
const DB={cards:{
[COIN]:{name:"幸运币"},[FIRE]:{name:"火球术"},[KOB]:{name:"狗头人地卜师"},
[MISSILE]:{name:"奥术飞弹"},[NEWC]:{name:"发现的法术"},
}};
const eq=assert.strictEqual,deep=assert.deepStrictEqual;
const z=(id,fz,tz,pos,x)=>({entityId:id,controller:2,fromZone:fz,toZone:tz,zonePosition:pos,...x});
const zc=(t,o)=>t.onEntityZoneChange(o);
const enter=(t,id,pos,x)=>zc(t,z(id,"DECK","HAND",pos,x));
const ready=(t,turn)=>{t.setTurn(turn);t.onStepChange("BEGIN_MULLIGAN");t.onStepChange("MAIN_READY");};
const by=(h,id)=>h.find(x=>x.entityId===id),get=(t,id)=>by(t.getOpponentHand(),id);
const rev=(t,id,c)=>t.onEntityRevealed({entityId:id,cardId:c}),hid=(t,id)=>t.onEntityHidden({entityId:id});

function testBasics(){
for(const [f,max] of [[TRACKER,6500],[SIGNALS,4500],[__filename,8500]]){
const n=fs.statSync(f).size;assert(n<=max,`${path.basename(f)} > ${max}: ${n}`);
}
for(const f of [TRACKER,SIGNALS]) assert(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(f,"utf8")));
}

function testMulligan(){
const t=create();t.setTurn(0);t.onStepChange("BEGIN_MULLIGAN");
for(let i=1;i<=3;i++) enter(t,100+i,i,{cardId:FIRE});
zc(t,z(102,"HAND","DECK",0));enter(t,104,2,{cardId:KOB});t.onStepChange("MAIN_READY");
const h=t.getOpponentHand();
deep(h.map(x=>[x.entityId,x.origin,x.zonePosition,x.knownCardId]),[
[101,"MULLIGAN_KEPT",1,null],[104,"MULLIGAN_REDRAW",2,null],[103,"MULLIGAN_KEPT",3,null],
]);
h[0].tags.push("X");deep(t.getOpponentHand()[0].tags,[]);JSON.stringify(t.getOpponentHand());
t.reset();eq(t.getOpponentHand().length,0);
}

function testCoin(){
const t=create({oppGoingSecond:true});t.setTurn(0);t.onStepChange("BEGIN_MULLIGAN");
for(let i=1;i<=4;i++) enter(t,200+i,i,{cardId:FIRE});
zc(t,z(299,"GAME","HAND",5,{creatorEntityId:0}));
zc(t,{entityId:301,controller:1,fromZone:"DECK",toZone:"HAND",zonePosition:1,cardId:FIRE});
t.onStepChange("MAIN_READY");
const h=t.getOpponentHand(),coin=by(h,299);
deep([h.length,coin.origin,coin.knownCardId,coin.zonePosition],[5,"COIN",COIN,5]);
eq(h.filter(x=>x.origin==="MULLIGAN_KEPT").length,4);
const s=signals(h,{currentTurn:10,staleTurns:4,db:DB});
deep([s.hasCoin,s.keptCount,s.staleHoldCount],[true,4,4]);
zc(t,z(300,"SETASIDE","HAND",6,{isCoin:true}));
const c2=get(t,300);deep([c2.origin,c2.knownCardId],["COIN",COIN]);
hid(t,299);eq(get(t,299).knownCardId,COIN);
}

function testCreated(){
const t=create();ready(t,3);
t.onBlockStart({type:"POWER",entityId:"s1",cardId:KOB});
t.onBlockStart({type:"TRIGGER",entityId:"s2",cardId:MISSILE});
const add=(id,pos,x)=>zc(t,z(id,"SETASIDE","HAND",pos,{cardId:NEWC,...x}));
add("c1",1,{creatorEntityId:"s1",creatorCardId:FIRE,displayedCreatorCardId:MISSILE});
add("c2",2,{creatorEntityId:"s1",creatorCardId:FIRE});
add("c3",3,{creatorEntityId:"s1"});
add("c4",4,{});
t.onBlockStart({type:"TRIGGER",entityId:"s3"});rev(t,"s3",FIRE);
add("c5",5,{});t.onBlockEnd();t.onBlockEnd();
add("c6",6,{});t.onBlockEnd();
const h=t.getOpponentHand();
deep(["c1","c2","c3","c4","c5","c6"].map(id=>by(h,id).creatorCardId),[MISSILE,FIRE,KOB,MISSILE,FIRE,KOB]);
assert(h.every(x=>x.origin==="CREATED"&&x.knownCardId===NEWC));
const s=signals(h,{db:DB}),c1=by(s.createdCards,"c1");
deep([s.createdCards.length,c1.name,c1.creatorName],[6,"发现的法术","奥术飞弹"]);
eq(badge(by(h,"c4"),{db:DB}),"[衍:奥术飞弹]");
}

function testReturnedHidden(){
const t=create();ready(t,4);
enter(t,401,1);rev(t,401,FIRE);
zc(t,z(401,"HAND","PLAY",0));zc(t,z(401,"PLAY","HAND",1));
let m=get(t,401);deep([m.origin,m.knownCardId],["RETURNED",FIRE]);
hid(t,401);eq(get(t,401).knownCardId,FIRE);
enter(t,402,2);zc(t,z(402,"HAND","PLAY",0));rev(t,402,KOB);
zc(t,z(402,"PLAY","HAND",2));
m=get(t,402);deep([m.origin,m.knownCardId],["RETURNED",KOB]);
hid(t,402);eq(get(t,402).knownCardId,KOB);
enter(t,403,3);rev(t,403,FIRE);hid(t,403);eq(get(t,403).knownCardId,null);
}

function testTagsOrder(){
const t=create();ready(t,2);enter(t,501,1);enter(t,502,2);enter(t,503,3);
t.onTagChange({entityId:501,tag:"ZONE_POSITION",value:4});
deep(t.getOpponentHand().map(x=>x.entityId),[502,503,501]);
t.onTagChange({entityId:503,tag:"FORGED",value:1});
t.onTagChange({entityId:503,tag:"FORGED",value:1});
t.markHandTag("HAND_BUFFED",[502,503,502,999]);t.markHandTag("DISCOUNTED",[502]);
t.markHandTag("HAND_BUFFED",[502]);t.markHandTag("NOPE",[502]);
deep([get(t,501).tags,get(t,502).tags,get(t,503).tags],[
[],["HAND_BUFFED","DISCOUNTED"],["FORGED","HAND_BUFFED"],
]);
const b=(o,x)=>badge({origin:o,enteredTurn:3,tags:[],...x},{db:DB});
eq(b("DRAWN"),"[T3]");
eq(b("DRAWN",{tags:["HAND_BUFFED","FORGED"]}),"[T3·增益·锻造]");
eq(b("MULLIGAN_KEPT",{enteredTurn:1}),"[留]");
eq(b("MULLIGAN_REDRAW",{enteredTurn:1}),"[换]");
eq(b("COIN",{knownCardId:COIN,enteredTurn:0}),"[币]");
eq(b("DRAWN",{knownCardId:FIRE}),"[明:火球术]");
eq(b("DRAWN",{knownCardId:"MISSING"}),"[明:MISSING]");
eq(b("CREATED",{creatorCardId:KOB}),"[衍:狗头人地卜师]");
}

function testDeckClear(){
const t=create();ready(t,5);enter(t,601,1);rev(t,601,FIRE);
eq(get(t,601).knownCardId,FIRE);
zc(t,z(601,"HAND","DECK",0));eq(t.getOpponentHand().length,0);
enter(t,601,1,{cardId:KOB});
let m=get(t,601);deep([m.origin,m.knownCardId,m.enteredTurn],["DRAWN",null,5]);
zc(t,z(601,"HAND","DECK",0));zc(t,z(601,"PLAY","HAND",1));
m=get(t,601);deep([m.origin,m.knownCardId],["RETURNED",null]);
}

function testSignals(){
const slot=(id,pos,turn,origin,known,tags,creator)=>({
entityId:id,zonePosition:pos,enteredTurn:turn,origin,
creatorCardId:creator||null,knownCardId:known||null,tags:tags||[],
});
const hand=[
slot(1,1,1,"MULLIGAN_KEPT"),slot(2,2,1,"MULLIGAN_KEPT",null,["HAND_BUFFED"]),
slot(3,3,1,"MULLIGAN_REDRAW"),slot(4,4,0,"COIN",COIN),
slot(5,5,3,"CREATED",NEWC,["FORGED"],KOB),slot(6,6,4,"DRAWN",FIRE,["DISCOUNTED"]),
];
const s=signals(hand,{currentTurn:6,staleTurns:4,db:DB});
deep([s.handCount,s.keptCount,s.staleHoldCount,s.hasCoin],[6,2,2,true]);
deep(s.slots,["[留]","[留·增益]","[换]","[币]","[衍:狗头人地卜师·锻造]","[明:火球术·减费]"]);
eq(s.knownCards.length,3);eq(s.knownCards.find(x=>x.cardId===FIRE).name,"火球术");
deep([s.createdCards.length,s.createdCards[0].creatorName,s.createdCards[0].name],[1,"狗头人地卜师","发现的法术"]);
assert(!s.summaryText.includes("\n"));
assert(s.summaryText.includes("滞留2")&&s.summaryText.includes("有币")&&s.summaryText.includes("火球术"));
eq(signals(hand.slice(0,3),{currentTurn:4,staleTurns:4,db:DB}).staleHoldCount,0);
}

function testReal(){
if(!fs.existsSync(DATA)) return;
try{
openDb.setOpenDbFile(null);openDb.setOpenDbIndex(null);
const card=openDb.getCardMeta(FIRE)||openDb.getCardMeta("CORE_"+FIRE);
if(!card) return;
const s=signals([{entityId:1,zonePosition:1,enteredTurn:3,origin:"DRAWN",creatorCardId:null,knownCardId:card.id,tags:[]}],{currentTurn:5});
assert(s.slots[0].includes(card.name),"real badge name");
eq(s.knownCards[0].name,card.name);assert(s.summaryText.includes(card.name));
}finally{
openDb.setOpenDbIndex(null);openDb.setOpenDbFile(null);
}
}

module.exports=async function section99(){
assert(require("../index").listSections().some(f=>f.startsWith("99-")),"第99节未发现");
testBasics();testMulligan();testCoin();testCreated();testReturnedHidden();
testTagsOrder();testDeckClear();testSignals();testReal();
console.log("  [99] hand-meta-tracker OK");
};
