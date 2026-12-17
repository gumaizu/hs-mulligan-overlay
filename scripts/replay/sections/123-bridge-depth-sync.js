"use strict";
const assert=require("assert");
const B=require("../../../src/core/decisionIntelBridge");
const eq=assert.strictEqual,ok=assert.ok;
const base=()=>({mana:{avail:5,max:5},me:{hp:30,armor:0,hand:[],minions:[]},opp:{hp:30,armor:0,minions:[]}});
const idx=new Map([["DR2",["抽二",2,"抽两张牌"]]]);
const myDeck={remainingTotal:10,cards:[
 {cardId:"B1",name:"火球术",text:"造成3点伤害",remainCopies:2},
 {cardId:"D1",name:"盾牌格挡",text:"获得5点护甲",remainCopies:1}]};
const inf={remainingKeyCards:[
 {cardId:"A1",name:"烈焰风暴",cost:7,remain:1,text:"对所有敌方随从造成伤害"},
 {cardId:"B1",name:"火球术",cost:4,remain:1,text:"造成6点伤害"}]};

function quiet(){
 const plain=base();
 eq(B.formatCoachContextSnippet(null,[],{state:plain}),B.COACH_SYNERGY_GUARD_RULE,"plain quiet");
 eq(B.formatCoachContextSnippet({},[],{state:{opp:{}},oppSecrets:[]}),B.formatCoachContextSnippet({},[],{}),"zero noise");
 const intel=B.formatCoachContextSnippet({oppHand:{handCount:3,summaryText:"对手手牌3张"}},[],{});
 ok(intel.includes("【对手情报】")&&intel.includes("对手手牌3张")&&intel.includes(B.COACH_SYNERGY_GUARD_RULE),"old format");
}

function counterLine(){
 const out=B.formatCoachContextSnippet(null,[],{state:base(),oppDeckInference:inf});
 ok(out.includes("敌下回合(6费)未交")&&out.includes("直伤/斩杀"),out);
 ok(!out.includes("清场"),"nextMana filters cost7");
 const viaIntel=B.formatCoachContextSnippet({state:base(),oppInference:inf},[],{});
 ok(viaIntel.includes("敌下回合(6费)未交"),"overlayIntel path");
 const pre=B.formatCoachContextSnippet(null,[],{state:base(),oppThreats:"敌下回合(5费)未交：回血(慎空手交直伤)"});
 ok(pre.includes("回血(慎空手交直伤)"),"optional oppThreats");
}

function drawChain(){
 const hand=[{cardId:"DR2",cost:2}];
 const out=B.formatCoachContextSnippet(null,hand,{state:base(),myDeck,cardTextIndex:idx});
 ok(out.includes("过牌链(可过2)")&&out.includes("直伤20%→53.3%"),out);
 ok(out.includes("抽牌Outs(剩10张)"),"draw outs kept");
 const viaIntel=B.formatCoachContextSnippet({state:base(),myDeck,cardTextIndex:idx},hand,{});
 ok(viaIntel.includes("过牌链(可过2)"),"overlayIntel path");
 const poor={...base(),mana:{avail:1,max:5}};
 ok(!B.formatCoachContextSnippet(null,hand,{state:poor,myDeck,cardTextIndex:idx}).includes("过牌链"),"mana filter");
}

function arbitration(){
 const state={mana:{avail:10,max:10},me:{hp:12,armor:0,hand:[{name:"一费杂牌",cost:1,type:"SPELL"}],minions:[]},opp:{hp:30,atk:0,armor:0,minions:[{atk:8,hp:8},{atk:6,hp:6}],secretCount:1}};
 const hand=[{cardId:"DR2",cost:2}];
 const oi={state,myDeck,cardTextIndex:idx,oppSecrets:[{candidates:[{cardId:"CORE_EX1_287",name:"法术反制"}]}],oppInference:inf};
 const full=B.formatCoachContextSnippet(oi,hand,{});
 for(const k of ["明牌叫杀警戒","奥秘排雷","敌下回合(10费)未交","抽牌Outs","过牌链"])ok(full.includes(k),k);
 const tight=B.formatCoachContextSnippet(oi,hand,{signalMaxChars:20});
 ok(tight.includes("明牌叫杀警戒"),"S0 survives");
 ok(!tight.includes("奥秘排雷")&&!tight.includes("敌下回合")&&!tight.includes("过牌链"),"lower dropped");
 const mid=B.formatCoachContextSnippet(oi,hand,{signalMaxChars:150});
 ok(mid.includes("明牌叫杀警戒")&&!mid.includes("敌下回合"),"budget trims lower");
}

function malformed(){
 for(const b of [null,undefined,0,"x",[],{},true]){let r;assert.doesNotThrow(()=>{r=B.formatCoachContextSnippet(b,b,b);});ok(typeof r==="string");}
 assert.doesNotThrow(()=>B.formatCoachContextSnippet(null,[],{state:base(),oppInference:"bad",myDeck:{remainingTotal:"bad",cards:"bad"},cardTextIndex:idx}));
 const boom={};Object.defineProperty(boom,"oppInference",{get(){throw new Error("x");}});
 assert.doesNotThrow(()=>B.formatCoachContextSnippet(null,[],boom));
 const badDeck={};Object.defineProperty(badDeck,"remainingTotal",{get(){throw new Error("x");}});
 assert.doesNotThrow(()=>B.formatCoachContextSnippet(null,[{cardId:"DR2"}],{state:base(),myDeck:badDeck,cardTextIndex:idx}));
 eq(B.formatCoachContextSnippet({},[],{oppThreats:{summary:""}}),B.COACH_SYNERGY_GUARD_RULE,"empty threat zero noise");
}

module.exports=async function section123(){
 console.log("\n=== 123. 情报桥深度同步 ===");
 quiet();counterLine();drawChain();arbitration();malformed();
 console.log("  [123] bridge-depth-sync OK");
};
