"use strict";
// 103. 决策情报桥：云端情报片段 + 本地剪枝/护栏安全封装与微创接线回归。
const fs=require("fs"),path=require("path"),assert=require("assert");
const B=require("../../../src/core/decisionIntelBridge"),P=require("../../../src/core/actionPruner");
const {buildFreePlanPrompt,MAX_FREE_PROMPT_CHARS}=require("../../../src/core/freePlan");
const {simulateTurnLines}=require("../../../src/core/turnSimulator");
const runner=require("../index"),ROOT=path.join(__dirname,"../../..");
const eq=assert.strictEqual,ok=assert.ok,deep=assert.deepStrictEqual;
const base=()=>({mana:{avail:5,max:5},me:{hp:30,armor:0,hand:[],minions:[],weapon:null,heroPower:null},opp:{hp:30,armor:0,handCount:0,minions:[]}});
const st=({me={},opp={},...r}={})=>{const b=base();return{...b,...r,me:{...b.me,...me},opp:{...b.opp,...opp}};};
const fullHand=()=>st({me:{hand:Array.from({length:9},(_,i)=>({cardId:"H"+i,cost:1}))}});
const fullBoard=()=>st({me:{minions:Array.from({length:6},(_,i)=>({entityId:i,attack:1,health:1}))}});
const face=(entityId,extra={})=>({type:"ATTACK",entityId,targetId:"hero",attack:entityId,...extra});
const snap={
oppSecrets:[
{entityId:1,candidateCount:5,candidates:[{cardId:"A",name:"法术反制"},{cardId:"B",name:"镜像实体"},{cardId:"C",name:"扰咒术"},{cardId:"D",name:"蒸发"},{cardId:"E",name:"寒冰屏障"}]},
{entityId:2,candidateCount:2,candidates:[{cardId:"F",name:"爆炸陷阱"},{cardId:"G",name:"冰冻陷阱"}]},
],
oppHand:{handCount:6,keptCount:2,staleHoldCount:2,hasCoin:true,slots:[{badge:"[明:火球术]"},{badge:"[明:寒冰箭]"},{badge:"[币]"}],summaryText:"对手手牌6张 | 留2 | 滞留2 | 有币 | 明:火球术/寒冰箭"},
};

function testSizes(){
const own=path.relative(ROOT,__filename).replace(/\\/g,"/");
for(const [rel,max] of [["src/core/decisionIntelBridge.js",7500],[own,13000],["src/core/freePlan.js",20000],["src/core/turnSimulator.js",20000],["src/main/freePlanCoach.js",20000],["src/main/trackerPush.js",20000],["src/main/main.js",20000]]){
const n=fs.statSync(path.join(ROOT,rel)).size;ok(n<=max,`${rel} ${n}>${max}`);
}
ok(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(path.join(ROOT,"src/core/decisionIntelBridge.js"),"utf8")),"electron");
ok(runner.listSections().some((f)=>f.startsWith("103-")),"103 not discovered");
}

function testSnippet(){
eq(B.formatCoachIntelSnippet(null),"");eq(B.formatCoachIntelSnippet(undefined),"");
eq(B.formatCoachIntelSnippet({}),"");eq(B.formatCoachIntelSnippet({oppSecrets:[],oppHand:{handCount:0,slots:[],summaryText:""}}),"");
eq(B.formatCoachIntelSnippet({oppSecrets:"bad",oppHand:{summaryText:{},slots:[null,5]}}),"");
const s=B.formatCoachIntelSnippet(snap);
ok(s.length>0&&s.length<=120,`len ${s.length}`);ok(!/[\r\n]/.test(s));
ok(s.includes("敌奥秘候选5")&&s.includes("法术反制/镜像实体/扰咒术"));
ok(!s.includes("蒸发")&&!s.includes("寒冰屏障"));
ok(s.includes("敌奥秘候选2")&&s.includes("爆炸陷阱"));
ok(s.includes("滞留2")&&s.includes("有币")&&s.includes("明:火球术/寒冰箭"));
const only=B.formatCoachIntelSnippet({oppHand:{handCount:3,staleHoldCount:1,hasCoin:true,knownCards:[{name:"火球术"},{name:"寒冰箭"}]}});
ok(only.includes("敌手牌3张")&&only.includes("滞留1")&&only.includes("有币")&&only.includes("明:火球术/寒冰箭"),"structured hand");
ok(B.formatCoachIntelSnippet({oppHand:{handCount:1,slots:[{badge:"[明:寒冰箭·锻造]"}]}}).includes("明:寒冰箭"),"slot known");
const long=B.formatCoachIntelSnippet({oppSecrets:Array.from({length:4},(_,i)=>({candidateCount:99,candidates:[{name:"超长奥秘名称".repeat(8)+i}]})),oppHand:{summaryText:"对手手牌9张 | "+"滞留".repeat(100),hasCoin:true}});
ok(long.length<=120&&long===long.replace(/\s+/g," "),"long clip");
const boom={};Object.defineProperty(boom,"oppSecrets",{get(){throw new Error("boom");}});
eq(B.formatCoachIntelSnippet(boom),"","throw safe");
}

function testPrune(){
const dup=[{type:"PLAY",entityId:7,cardId:"X",cost:2,attack:2,health:2,buffKey:"b",targetId:""},{type:"PLAY",entityId:3,cardId:"X",cost:2,attack:2,health:2,buffKey:"b",targetId:""}];
const kept=B.pruneTurnCandidates(dup,base());
eq(kept.length,1);eq(kept[0].entityId,3);deep(kept,P.pruneCandidateActions(dup,base()));
deep(B.pruneTurnCandidates([face(3),face(5)],base(),{prevAction:face(4)}).map((a)=>a.entityId),[5],"reverse");
eq(B.pruneTurnCandidates([face(5),face(6)],base(),{prevAction:face(4)}).length,2);
eq(B.pruneTurnCandidates([face(3),face(5)],st({oppSecretsCount:1}),{prevAction:face(4)}).length,2,"sensitive");
eq(B.pruneTurnCandidates(null,base()),null);eq(B.pruneTurnCandidates("x",base()),"x");
const arr=[face(1)];
eq(B.pruneTurnCandidates(arr,null),arr,"no state");eq(B.pruneTurnCandidates(arr,123),arr,"bad state");
eq(B.pruneTurnCandidates(arr,undefined,"bad"),arr);eq(B.pruneTurnCandidates([],base()).length,0);
assert.doesNotThrow(()=>B.pruneTurnCandidates([null,{},5],base()));
const throwing={};Object.defineProperty(throwing,"oppSecretsCount",{get(){throw new Error("boom");}});
eq(B.pruneTurnCandidates(arr,throwing,{prevAction:face(0)}),arr);
}

function testGuards(){
const loc={type:"PLAY_LOCATION",cardId:"LOC",drawsCard:true};
const r1=B.scoreLocationWeaponDelta(loc,fullHand());
ok(r1.delta<0&&r1.penaltyReasons.includes("location-overflow"),"loc overflow");
const r2=B.scoreLocationWeaponDelta({type:"PLAY_LOCATION",cardId:"LOC"},fullBoard());
eq(r2.delta,-25);ok(r2.penaltyReasons.includes("location-full-board"),"loc full board");
const equip={type:"EQUIP_WEAPON",cardId:"W"};
const r3=B.scoreLocationWeaponDelta(equip,st({me:{weapon:{attack:3,durability:2}}}));
ok(r3.delta<=-30&&r3.penaltyReasons.includes("weapon-overwrite-unswung")&&r3.penaltyReasons.includes("weapon-residual-durability"),"weapon overwrite");
deep(B.scoreLocationWeaponDelta({type:"PLAY",cardId:"X"},base()),{delta:0,penaltyReasons:[]});
for(const bad of [null,undefined,5,"x",{}])deep(B.scoreLocationWeaponDelta(bad,base()),{delta:0,penaltyReasons:[]});
deep(B.scoreLocationWeaponDelta(equip,null),{delta:0,penaltyReasons:[]});
deep(B.scoreLocationWeaponDelta(loc,"bad"),{delta:0,penaltyReasons:[]});
const throwing={};Object.defineProperty(throwing,"lethal",{get(){throw new Error("boom");}});
deep(B.scoreLocationWeaponDelta(loc,throwing),{delta:0,penaltyReasons:[]},"throw zero");
}

function testWiring(){
const board={displayTurn:3,mana:{avail:4,max:4},me:{hp:30,armor:0,handCount:2,hand:[],minions:[]},opp:{classZh:"法师",hp:30,armor:0,minions:[],handCount:5}};
const bare=buildFreePlanPrompt({boardSnapshot:board});
ok(!bare.includes("【对手情报】"),"bare no intel");
const wired=buildFreePlanPrompt({boardSnapshot:board,extraContext:{overlayIntel:snap}});
ok(wired.includes("【对手情报】")&&wired.includes("法术反制")&&wired.includes("滞留2")&&wired.includes("明:火球术"),"wired intel");
ok(wired.includes("【局面】")&&wired.includes("【协议】"),"prompt structure");
ok(wired.length<=MAX_FREE_PROMPT_CHARS,"prompt budget");
const simBoard={active:true,isMyTurn:true,mana:{avail:5,max:10},me:{hp:30,armor:0,damage:0,spellPower:0,minions:[],hand:[],weapon:{attack:3,durability:2}},opp:{classZh:"法师",hp:30,armor:0,damage:0,minions:[]}};
const weaponLine={id:"w",label:"换武器",plays:[{name:"武器",cardId:"TEST_W",cost:2,type:"EQUIP_WEAPON",cardType:"WEAPON"}]};
const dummyLine={id:"d",label:"空牌",plays:[{name:"空牌",cardId:"TEST_S",cost:2,type:"S"}]};
const rw=simulateTurnLines(simBoard,[weaponLine],{strategies:["face"],timeBudgetMs:1000});
const rd=simulateTurnLines(simBoard,[dummyLine],{strategies:["face"],timeBudgetMs:1000});
ok(rw&&rd&&Number.isFinite(rw.score)&&Number.isFinite(rd.score),"sim returns");
ok(rw.score<rd.score,`weapon guard ${rw.score} vs ${rd.score}`);
const lb={active:true,isMyTurn:true,mana:{avail:2,max:2},me:{hp:30,armor:0,damage:0,spellPower:0,minions:[{id:1,name:"3/2",atk:3,hp:2,rem:1,canHitFace:true}],hand:[]},opp:{classZh:"法师",hp:7,armor:0,damage:0,minions:[]}};
const lethal=simulateTurnLines(lb,[{id:"fire",plays:[{name:"火球术",cardId:"CS2_029",cost:2,type:"S",damage:6}]}],{strategies:["face"],timeBudgetMs:1000});
ok(lethal&&lethal.oppEffectiveHp===0&&lethal.summary.includes("斩杀"),"lethal chain");
}

function testHandEffects(){
const D=require("../../../src/core/openCardDb");
D.setOpenDbIndex({_meta:{count:4},cards:{
T1:{id:"T1",name:"时光扭曲先知",cost:1,text:"<b>受伤时</b>：法术伤害+$1。\n<b>嘲讽</b>"},
T2:{id:"T2",name:"重复卡",cost:2,text:"<i>战吼：</i>抽一张牌"},
T3:{id:"T3",name:"超长效果",cost:3,text:"这是一段非常非常长的卡牌效果文本用来测试单张效果压到二十六字以内的截断逻辑是否生效"},
T4:{id:"T4",name:"白板",cost:1,text:"  <b></b> $ "},
}});
try{
const h=[{cardId:"T1"},{cardId:"T1"},{cardId:"T2"},{cardId:"T4"}];
const s=B.formatHandEffectsSnippet(h);
ok(s.startsWith("手牌效果: "),"prefix");ok(s.includes("时光扭曲先知(1费):"),"name cost");
ok(!/[<>$]/.test(s)&&!/[\r\n]/.test(s),"clean tags");ok((s.match(/重复卡/g)||[]).length===1,"dedupe");
ok(!s.includes("白板"),"empty effect skipped");
for(const entry of s.slice("手牌效果: ".length).split("; ")){const eff=entry.split("):")[1]||"";ok(eff.length<=26,`effect len ${eff.length}`);}
const cut=B.formatHandEffectsSnippet(h,{maxChars:30});ok(cut.length<=30&&cut.startsWith("手牌效果: "),"maxChars");
eq(B.formatHandEffectsSnippet(h,{maxChars:4}),"","tiny max");
const inj=B.formatHandEffectsSnippet([{cardId:"X"}],{db:{getCardMeta:()=>({name:"测试",cost:2,text:"<b>冲锋</b>$"})}});
ok(inj.includes("测试(2费):冲锋"),"injected db");
for(const bad of [null,undefined,"x",5,{},[null,5,{}],[]])eq(B.formatHandEffectsSnippet(bad),"","bad input");
eq(B.formatHandEffectsSnippet([{cardId:"T1"}],{db:{getCardMeta(){throw new Error("boom");}}}),"","db throw");
const boomCard={};Object.defineProperty(boomCard,"cardId",{get(){throw new Error("boom");}});
eq(B.formatHandEffectsSnippet([boomCard]),"","card getter throw");
const rule=B.COACH_SYNERGY_GUARD_RULE;
ok(typeof rule==="string"&&rule.length<=75&&rule.includes("法强")&&rule.includes("禁止")&&rule.includes("空过"),"guard rule");
const ctx=B.formatCoachContextSnippet(snap,h);
ok(ctx.includes("【对手情报】")&&ctx.includes("手牌效果: ")&&ctx.includes(rule),"context bundle");
const board=st({me:{hand:[{cardId:"T1",cost:1}]}});
const p=buildFreePlanPrompt({boardSnapshot:board,extraContext:{overlayIntel:snap}});
ok(p.includes("手牌效果: ")&&p.includes("时光扭曲先知(1费):")&&p.includes(rule),"prompt wired");
ok(p.includes("【对手情报】")&&p.includes("仅输出JSON")&&p.length<=MAX_FREE_PROMPT_CHARS,"prompt intact");
const p0=buildFreePlanPrompt({boardSnapshot:st({})});ok(p0.includes(rule)&&!p0.includes("手牌效果: "),"no hand safe");
D.setOpenDbIndex({_meta:{count:1},cards:{NT:{id:"NT",name:"白板"}}});
eq(D.getCardMeta("NT").text,"","default empty text");
}finally{D.setOpenDbIndex(null);}
const realFile=path.join(ROOT,"data","cards-open.json");
ok(fs.existsSync(realFile),"real cards-open.json exists");
const D2=require("../../../src/core/openCardDb");ok(D2.getOpenDbMeta().count>0,"real db loaded");
const withText=D2.listOpenCards((c)=>c&&typeof c.text==="string"&&c.text.trim());
ok(withText.length>1000,`real db text cards ${withText.length}`);
const sample=withText.find((c)=>c.name==="时光扭曲先知")||withText.find((c)=>/法术伤害/.test(c.text))||withText.find((c)=>/战吼/.test(c.text));
ok(sample&&/法术伤害|战吼|受伤时/.test(sample.text),`real effect sample ${sample&&sample.name}`);
ok(!/[<>\$]|\[x\]|[\r\n]/.test(sample.text),"real text cleaned");
const real=B.formatHandEffectsSnippet([{cardId:sample.id}]);
ok(real.startsWith("手牌效果: ")&&real.includes(sample.name+"("),"real effect prefix");
ok(/[\u4e00-\u9fff]/.test(real)&&!/[<>\$]|\[x\]|[\r\n]/.test(real),"real effect chinese clean");
const noText=D2.listOpenCards((c)=>c&&c.text==="")[0];
ok(noText,"real db has blank text card");eq(D2.getCardMeta(noText.id).text,"","real blank text default");
}

module.exports=async function section103(){
console.log("\n=== 103. 决策情报桥 ===");
testSizes();testSnippet();testPrune();testGuards();testWiring();testHandEffects();
console.log("  [103] decision-intel-bridge OK");
};
