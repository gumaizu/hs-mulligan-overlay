"use strict";
// 113. 分类别抽牌 Outs + 疲劳倒计时：概率精确值 / 疲劳伤 / 桥接注入 / 安全兜底。
const fs=require("fs"),path=require("path"),assert=require("assert");
const {analyzeDrawOutsAndFatigue}=require("../../../src/core/drawOutsAdvisor");
const B=require("../../../src/core/decisionIntelBridge");
const D=require("../../../src/core/openCardDb");
const runner=require("../index");
const ROOT=path.join(__dirname,"../../..");
const eq=assert.strictEqual,ok=assert.ok;
const card=(text,id="X",extra={})=>({cardId:id,text,remainCopies:1,...extra});
const state=(me={},opp={},extra={})=>({me:{hp:30,armor:0,hand:[],minions:[],...me},opp:{hp:30,armor:0,handCount:0,minions:[],...opp},...extra});

function testSizes(){
const own=path.relative(ROOT,__filename).replace(/\\/g,"/");
for(const [rel,max] of [["src/core/drawOutsAdvisor.js",6000],["src/core/decisionIntelBridge.js",9500],[own,7000]]){
const n=fs.statSync(path.join(ROOT,rel)).size;ok(n<=max,`${rel} ${n}>${max}`);
}
ok(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(path.join(ROOT,"src/core/drawOutsAdvisor.js"),"utf8")),"electron");
ok(runner.listSections().some(f=>f.startsWith("113-")),"113 not discovered");
}

function testCategories(){
const ti=new Map([["DEF6",["治疗术",1,"恢复4点生命值"]]]);
const myDeck={remainingTotal:8,cards:[
card("造成3点伤害"),
card("对敌方英雄造成5点伤害"),
card("造成2点伤害。嘲讽"),
card("法术伤害+1"),
card("对所有随从造成伤害"),
{cardId:"DEF6",remainCopies:1},
card("白板随从"),
card("白板法术"),
]};
const r=analyzeDrawOutsAndFatigue(state(),{myDeck,db:{getCardMeta:()=>null},cardTextIndex:ti});
eq(r.deckRemaining,8);
// 3 直伤（含双标签牌只算 1 张）/ 1 法强 / 2 保命 / 1 AOE
eq(r.categories.burn.count,3,"burn count");
eq(r.categories.burn.nextDrawPct,37.5,"burn next 37.5");
eq(r.categories.burn.draw2Pct,64.3,"burn draw2 64.3");
eq(r.categories.spellPower.count,1,"sp count");
eq(r.categories.spellPower.nextDrawPct,12.5,"sp next 12.5");
eq(r.categories.spellPower.draw2Pct,25,"sp draw2 25");
eq(r.categories.defense.count,2,"defense count");
eq(r.categories.defense.nextDrawPct,25,"defense next 25");
eq(r.categories.defense.draw2Pct,46.4,"defense draw2 46.4");
eq(r.categories.aoe.count,1,"aoe count");
ok(r.summary.includes("抽牌Outs(剩8张)")&&r.summary.includes("直伤3张(37.5%/64.3%)")&&r.summary.includes("保命2张(25%/46.4%)"),r.summary);
// db 回退路径
D.setOpenDbIndex({_meta:{count:1},cards:{DB1:{id:"DB1",name:"火球",cost:2,text:"造成6点伤害"}}});
try{
const d=analyzeDrawOutsAndFatigue(state(),{myDeck:{remainingTotal:4,cards:[{cardId:"DB1",remainCopies:1}]}});
eq(d.categories.burn.count,1,"db burn");eq(d.categories.burn.nextDrawPct,25,"db next");
}finally{D.setOpenDbIndex(null);}
}

function testSingleCard(){
const r=analyzeDrawOutsAndFatigue(state(),{myDeck:{remainingTotal:1,cards:[card("造成3点伤害")]}});
eq(r.categories.burn.count,1);
eq(r.categories.burn.nextDrawPct,100,"1 抽 100");
eq(r.categories.burn.draw2Pct,100,"2 抽同 100");
ok(r.categories.burn.draw2Pct<=100&&Number.isFinite(r.categories.burn.draw2Pct));
}

function testThick(){
const r=analyzeDrawOutsAndFatigue(state({deckCount:20},{deckCount:20}),{});
eq(r.deckRemaining,20);eq(r.oppDeckRemaining,20);
eq(r.fatigueWarning,"","厚牌库无疲劳");eq(r.summary,"","厚牌库无噪声");
}

function testFatigue(){
let r=analyzeDrawOutsAndFatigue(state({deckCount:2},{deckCount:20}),{});
ok(r.fatigueWarning.includes("我方牌库剩2张进疲劳")&&r.fatigueWarning.includes("下次疲劳伤1"),r.fatigueWarning);
r=analyzeDrawOutsAndFatigue(state({deckCount:0,fatigue:3},{deckCount:20}),{});
ok(r.fatigueWarning.includes("我方已疲劳3层")&&r.fatigueWarning.includes("下次疲劳伤4"),r.fatigueWarning);
r=analyzeDrawOutsAndFatigue(state({deckCount:20},{deckCount:1}),{});
ok(r.fatigueWarning.includes("敌方牌库剩1张进疲劳")&&r.fatigueWarning.includes("下次疲劳伤1"),r.fatigueWarning);
r=analyzeDrawOutsAndFatigue(state({deckCount:2,hand:[card("抽一张牌")]},{deckCount:20}),{db:{getCardMeta:()=>null}});
ok(r.fatigueWarning.includes("防爆牌"),"过牌提醒 "+r.fatigueWarning);
const hand=Array.from({length:9},()=>({cardId:"Y"}));
r=analyzeDrawOutsAndFatigue(state({deckCount:2,hand},{deckCount:20}),{db:{getCardMeta:()=>null}});
ok(r.fatigueWarning.includes("防爆牌"),"近满手提醒 "+r.fatigueWarning);
}

function testWiring(){
const thick=state({deckCount:20},{deckCount:20});
const base=B.formatCoachContextSnippet(null,[],{state:thick});
ok(!base.includes("抽牌Outs")&&!base.includes("疲劳"),"厚牌库原输出不变");
ok(base.includes(B.COACH_SYNERGY_GUARD_RULE),"guard rule intact");
const withDeck=B.formatCoachContextSnippet(null,[],{state:thick,myDeck:{remainingTotal:8,cards:[card("造成3点伤害"),card("造成4点伤害"),card("造成5点伤害")]}});
ok(withDeck.includes("抽牌Outs(剩8张)")&&withDeck.includes("直伤3张"),"outs 注入");
eq(withDeck.split("\n").filter(l=>!l.includes("抽牌Outs")).join("\n"),base,"仅注入 1 行");
const thin=B.formatCoachContextSnippet(null,[],{state:state({deckCount:2},{deckCount:20})});
ok(thin.includes("下次疲劳伤1")&&!thin.includes("抽牌Outs"),"疲劳注入");
eq(B.formatCoachContextSnippet(null,[]),B.COACH_SYNERGY_GUARD_RULE,"无输入不变");
}

function testSafe(){
for(const bad of [null,undefined,5,"x",{},[],true]){
let r;assert.doesNotThrow(()=>{r=analyzeDrawOutsAndFatigue(bad,{});});
ok(r&&typeof r.summary==="string");eq(r.summary,"");
}
let r;
assert.doesNotThrow(()=>{r=analyzeDrawOutsAndFatigue(state(),{myDeck:"bad",db:{getCardMeta(){throw new Error("boom");}},cardTextIndex:"bad"});});
eq(r.summary,"");
const boomState={};Object.defineProperty(boomState,"me",{get(){throw new Error("boom");}});
assert.doesNotThrow(()=>{analyzeDrawOutsAndFatigue(boomState,{});});
assert.doesNotThrow(()=>{B.formatCoachContextSnippet(null,[],{state:boomState});});
const boomCard={};Object.defineProperty(boomCard,"text",{get(){throw new Error("boom");}});
assert.doesNotThrow(()=>{analyzeDrawOutsAndFatigue(state(),{myDeck:{remainingTotal:2,cards:[boomCard]}});});
}

module.exports=async function section113(){
console.log("\n=== 113. 分类别抽牌 Outs + 疲劳倒计时 ===");
testSizes();testCategories();testSingleCard();testThick();testFatigue();testWiring();testSafe();
console.log("  [113] draw-outs-and-fatigue OK");
};
