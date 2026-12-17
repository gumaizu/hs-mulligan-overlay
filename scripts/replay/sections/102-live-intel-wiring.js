"use strict";
// 102. Power.log 实盘片段 -> liveIntelAdapter -> overlayIntel 快照端到端离线回归。
const fs=require("fs"),path=require("path"),assert=require("assert");
const {createLiveIntelAdapter}=require("../../../src/core/liveIntelAdapter");
const runner=require("../index");
const ROOT=path.join(__dirname,"../../..");
const COIN="GAME_005",FIRE="CORE_CS2_029",KOB="CS2_142",NEWC="NEW_1";
const CS="CORE_EX1_287",ME="CORE_EX1_294",ER="CORE_LOOT_101",VA="EX1_594",IB="EX1_295";
const mkS=(id,cls,name)=>({id,cardClass:cls,cost:3,set:id===VA||id===IB?"EXPERT1":"CORE",name,type:"SPELL",mechanics:["SECRET"],collectible:true});
const DB={cards:{
[COIN]:{name:"幸运币",type:"SPELL"},[FIRE]:{name:"火球术",type:"SPELL"},
[KOB]:{name:"狗头人地卜师",type:"MINION"},[NEWC]:{name:"发现的法术",type:"SPELL"},
[CS]:mkS(CS,"MAGE","法术反制"),[ME]:mkS(ME,"MAGE","镜像实体"),[ER]:mkS(ER,"MAGE","扰咒术"),
[VA]:mkS(VA,"MAGE","蒸发"),[IB]:mkS(IB,"MAGE","寒冰屏障"),
}};
const eq=assert.strictEqual,deep=assert.deepStrictEqual;
const L=(body,ts="12:00:00.0000000")=>`D ${ts} GameState.DebugPrintPower() -     ${body}`;
const T=(a,id,z,pos,cid,pl,tag,val)=>a.push(L(`TAG_CHANGE Entity=[entityName=UNKNOWN ENTITY [cardType=INVALID] id=${id} zone=${z} zonePos=${pos} cardId=${cid} player=${pl}] tag=${tag} value=${val}`));
const E=(a,name,id,z,pos,cid,pl,tag,val)=>a.push(L(`TAG_CHANGE Entity=[entityName=${name} id=${id} zone=${z} zonePos=${pos} cardId=${cid} player=${pl}] tag=${tag} value=${val}`));
const T1=(id)=>L(`TAG_CHANGE Entity=[entityName=UNKNOWN ENTITY [cardType=INVALID] id=${id} zone=DECK zonePos=0 cardId= player=2] tag=ZONE value=HAND`);
const F=(a,id,cid,ctrl,type,zone,pos,tags)=>{
a.push(L(`FULL_ENTITY - Creating ID=${id} CardID=${cid}`));
const kv=[["CONTROLLER",ctrl],["CARDTYPE",type],["ZONE",zone],["ZONE_POSITION",pos],...(tags||[])];
for(const [k,v] of kv)if(v!=null)a.push(L(`    tag=${k} value=${v}`));
};

function buildLog(){
const a=[];
a.push(L("CREATE_GAME"),L("    GameEntity EntityID=1"),L("        tag=CARDTYPE value=GAME"));
a.push(L("    Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]"),L("        tag=CONTROLLER value=1"),L("        tag=HERO_ENTITY value=64"),L("        tag=FIRST_PLAYER value=1"));
a.push(L("    Player EntityID=3 PlayerID=2 GameAccountId=[hi=1 lo=2]"),L("        tag=CONTROLLER value=2"),L("        tag=HERO_ENTITY value=66"));
F(a,64,"HERO_08a",1,"HERO","PLAY",null,[["CLASS","MAGE"]]);
F(a,66,"HERO_08",2,"HERO","PLAY",null,[["CLASS","MAGE"]]);
a.push(L("TAG_CHANGE Entity=GameEntity tag=STEP value=BEGIN_MULLIGAN"));
for(let i=1;i<=4;i++)F(a,100+i,"",2,null,"DECK");
for(let i=1;i<=4;i++){T(a,100+i,"DECK",0,"",2,"ZONE","HAND");T(a,100+i,"HAND",i,"",2,"ZONE_POSITION",i);}
// 换掉 102 补进 105；后手 4 张起手 + 幸运币
T(a,102,"HAND",2,"",2,"ZONE","DECK");
F(a,105,"",2,null,"DECK");
T(a,105,"DECK",0,"",2,"ZONE","HAND");
T(a,105,"HAND",2,"",2,"ZONE_POSITION",2);
F(a,68,COIN,2,"SPELL","HAND",5,[["COIN_CARD",1]]);
a.push(L("TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_READY"));
a.push(L("TAG_CHANGE Entity=GameEntity tag=TURN value=1"));
// 对手挂奥秘：隐藏牌 -> COST 3 -> ZONE=SECRET
F(a,201,"",2,null,"HAND",6);
T(a,201,"HAND",6,"",2,"COST",3);
T(a,201,"HAND",6,"",2,"ZONE","SECRET");
// 我方下随从、打法术、随从打脸
F(a,301,KOB,1,"MINION","HAND",1);
E(a,"狗头人地卜师",301,"HAND",1,KOB,1,"ZONE","PLAY");
F(a,302,FIRE,1,"SPELL","HAND",2);
E(a,"火球术",302,"HAND",2,FIRE,1,"ZONE","PLAY");
a.push(L("BLOCK_START BlockType=ATTACK Entity=[entityName=狗头人地卜师 id=301 zone=PLAY zonePos=1 cardId=CS2_142 player=1] EffectCardId=0 EffectIndex=0 Target=[entityName=HERO_08 id=66 zone=PLAY zonePos=0 cardId=HERO_08 player=2] SubOption=-1"));
a.push(L("BLOCK_END"));
// 对手随从入场 -> 衍生牌入手 -> 回手牌 -> 随从死亡
F(a,401,KOB,2,"MINION","HAND",6);
E(a,"狗头人地卜师",401,"HAND",6,KOB,2,"ZONE","PLAY");
a.push(L("BLOCK_START BlockType=POWER Entity=[entityName=狗头人地卜师 id=401 zone=PLAY zonePos=1 cardId=CS2_142 player=2] EffectCardId=0 EffectIndex=0 Target=0 SubOption=-1"));
F(a,402,"",2,null,"HAND",6,[["CREATOR",401]]);
a.push(L("SHOW_ENTITY - Updating Entity=402 CardID=NEW_1"),L("    tag=CONTROLLER value=2"),L("    tag=CARDTYPE value=SPELL"),L("    tag=ZONE value=HAND"),L("BLOCK_END"));
F(a,403,FIRE,2,"SPELL","HAND",7);
E(a,"火球术",403,"HAND",7,FIRE,2,"ZONE","PLAY");
E(a,"火球术",403,"PLAY",0,FIRE,2,"ZONE","HAND");
T(a,403,"HAND",7,FIRE,2,"ZONE_POSITION",7);
F(a,404,KOB,2,"MINION","PLAY",1);
E(a,"狗头人地卜师",404,"PLAY",1,KOB,2,"ZONE","GRAVEYARD");
a.push(L("TAG_CHANGE Entity=GameEntity tag=TURN value=8"));
return a;
}

function testSizes(){
for(const [rel,max] of [["src/core/liveIntelAdapter.js",6500],["src/core/powerParser.js",20000],["src/main/main.js",20000],[path.relative(ROOT,__filename).replace(/\\/g,"/"),8500]]){
const n=fs.statSync(path.join(ROOT,rel)).size;assert(n<=max,`${rel} > ${max}: ${n}`);
}
const src=fs.readFileSync(path.join(ROOT,"src/core/liveIntelAdapter.js"),"utf8");
assert(!/require\(\s*["']electron["']\s*\)/.test(src),"adapter 不应依赖 electron");
assert(runner.listSections().some((f)=>f.startsWith("102-")),"第 102 节未被发现");
}

function testFlow(){
const ad=createLiveIntelAdapter({db:DB,standardSets:["CORE","EXPERT1"]});
for(const line of buildLog())ad.feedLine(line);
let s=ad.getSnapshot();
eq(s.oppSecrets.length,1);
eq(s.oppSecrets[0].secretClass,"MAGE");
deep(s.oppSecrets[0].candidates.map((c)=>[c.cardId,c.name]),[[IB,"寒冰屏障"]]);
deep([s.oppHand.handCount,s.oppHand.keptCount,s.oppHand.staleHoldCount,s.oppHand.hasCoin],[7,3,3,true]);
deep(s.oppHand.slots.map((x)=>x.entityId),[101,105,103,104,68,402,403]);
deep(s.oppHand.slots.map((x)=>x.badge),["[留]","[换]","[留]","[留]","[币]","[衍:狗头人地卜师]","[明:火球术]"]);
assert(s.oppHand.summaryText.includes("有币")&&s.oppHand.summaryText.includes("衍:狗头人地卜师"));
// 奥秘揭晓后清空
ad.feedLine(L("SHOW_ENTITY - Updating Entity=201 CardID=CORE_EX1_295"));
ad.feedLine(L("    tag=ZONE value=GRAVEYARD"));
s=ad.getSnapshot();
eq(s.oppSecrets.length,0);
// 畸形脏行容错：永不抛错、不污染快照
const before=JSON.stringify(s);
const dirty=[null,undefined,123,{},"","   ","not a log line",L("TAG_CHANGE Entity=[broken tag=ZONE value=HAND"),L("SHOW_ENTITY - Updating Entity=[bad] CardID="),L("HIDE_ENTITY - Entity=[bad"),L("FULL_ENTITY - Creating ID=abc CardID="),L("tag=ZONE value=HAND"),"D 12:00:00.0 GameState.DebugPrintPower() - 中文乱码 ???",L("TAG_CHANGE Entity=GameEntity tag=STEP value=NOPE"),"x".repeat(6000)];
for(const line of dirty)assert.doesNotThrow(()=>ad.feedLine(line));
eq(JSON.stringify(ad.getSnapshot()),before);
}

function testResetAndWiring(){
const ad=createLiveIntelAdapter({db:DB,standardSets:["CORE","EXPERT1"]});
ad.feedLine(L("CREATE_GAME"));
let s=ad.getSnapshot();
deep([s.oppSecrets.length,s.oppHand.handCount,s.oppHand.slots.length],[0,0,0]);
ad.feedLine(L("TAG_CHANGE Entity=GameEntity tag=STEP value=BEGIN_MULLIGAN"));
ad.feedLine(L("TAG_CHANGE Entity=GameEntity tag=TURN value=2"));
ad.feedLine(T1(901));
s=ad.getSnapshot();
eq(s.oppHand.handCount,1);
ad.reset();
s=ad.getSnapshot();
deep([s.oppSecrets.length,s.oppHand.handCount],[0,0]);
// CREATE_GAME 自动 reset
ad.feedLine(T1(902));
eq(ad.getSnapshot().oppHand.handCount,1);
ad.feedLine(L("CREATE_GAME"));
eq(ad.getSnapshot().oppHand.handCount,0);
const parser=require("../../../src/core/powerParser");
assert(parser.liveIntelAdapter&&typeof parser.liveIntelAdapter.getSnapshot==="function");
const p=new parser.PowerLogParser();
assert.doesNotThrow(()=>p.feedLine("garbage line"));
assert.doesNotThrow(()=>p.feedText("D 12:00:00.0 GameState.DebugPrintPower() - CREATE_GAME"));
}

module.exports=async function section102(){
testSizes();testFlow();testResetAndWiring();
console.log("  [102] live-intel-wiring OK");
};
