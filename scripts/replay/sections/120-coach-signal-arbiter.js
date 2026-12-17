"use strict";
const fs=require("fs"),path=require("path"),assert=require("assert");
const {arbitrateCoachSignals:arb}=require("../../../src/core/coachSignalArbiter");
const {buildCoachPrompt}=require("../../../src/core/aiCoach");
const {planCoachRequest}=require("../../../src/main/coachDispatch");
const ROOT=path.join(__dirname,"../../.."),eq=assert.strictEqual,ok=assert.ok,TAC={hasLethal:false};
const SECRETS=[{candidates:[{cardId:"CORE_EX1_287",name:"法术反制"}]}];
const snap=()=>({active:true,isMyTurn:true,displayTurn:3,turn:3,mana:{avail:3,max:10,oppMax:3},
 me:{hp:30,armor:0,hand:[{name:"一费杂牌",cost:1,type:"SPELL",cardId:"X1"}],handCount:1,minions:[],locations:[],deckCount:20},
 opp:{classZh:"法师",hp:30,armor:0,atk:0,secretCount:0,secretHints:[],handCount:0,minions:[],deckCount:20}});

function sizes(){
 const own=path.relative(ROOT,__filename).replace(/\\/g,"/");
 for(const [r,m] of [["src/core/coachSignalArbiter.js",4500],["src/core/aiCoach.js",17900],[own,4500]]){
  const n=fs.statSync(path.join(ROOT,r)).size; ok(n<=m,`${r} ${n}>${m}`);
 }
}

function order(){
 const r=arb([
  {type:"extra",text:"附加低优先"},{type:"draw",text:"抽牌 Outs：下回合抽到解牌"},
  {type:"oppThreats",text:"敌下回合(7费)未交：清场"},{type:"probe",text:"奥秘排雷(剩1个/法术触发)"},
  {type:"survival",text:"濒死保命：先解场\n\n再回血"},{type:"survival",text:" 濒死保命：先解场\n再回血 "},
  {type:"probe",text:"  \n \n"},
 ]);
 eq(r.kept.length,5); eq(r.dropped.length,1);
 eq(r.text,"濒死保命：先解场\n再回血\n敌下回合(7费)未交：清场\n奥秘排雷(剩1个/法术触发)\n抽牌 Outs：下回合抽到解牌\n附加低优先");
 ok(!r.text.includes("\n\n"));
}

function budget(){
 const base=[{type:"extra",text:"附加：注意站位"},{type:"probe",text:"奥秘排雷：先打小法术"},
  {type:"draw",text:"抽牌 Outs：找寒冰箭保命"},{type:"survival",text:"濒死保命：先解场回血"}];
 const t=arb(base,{maxChars:26,isThreatened:true});
 ok(t.text.includes("濒死保命")&&t.text.includes("抽牌 Outs"),"S0+关键S2");
 ok(!t.text.includes("奥秘排雷")&&!t.text.includes("附加")&&t.text.length<=26,"危急裁剪");
 const n=arb(base,{maxChars:22});
 ok(n.text.includes("濒死保命")&&n.text.includes("奥秘排雷")&&!n.text.includes("抽牌 Outs")&&!n.text.includes("附加"),"S0>S1");
 const c=arb([{type:"survival",text:"濒死保命：先解场回血"}],{maxChars:6});
 ok(c.text.length<=6&&c.text.startsWith("濒死保命"),"S0截断");
}

function emptyAndBad(){
 for(const bad of [[],null,undefined,"x",0,[null,1,"x",{}, {type:"draw",text:" \n "}]]){
  let r; assert.doesNotThrow(()=>{r=arb(bad);},String(bad));
  eq(r.text,""); eq(r.kept.length,0); eq(r.dropped.length,0);
 }
 for(const opts of [null,"x",1,{maxChars:0},{maxChars:"bad"},{maxChars:NaN},{isThreatened:true}]){
  let r; assert.doesNotThrow(()=>{r=arb([{type:"survival",text:"保命"}],opts);},String(opts));
  ok(r&&typeof r.text==="string");
 }
 eq(arb([{type:"survival",text:"保命"}],{maxChars:0}).text,"");
}

function wiring(){
 const s0=snap(),s1=snap(); s1.opp={...s1.opp,secretCount:1};
 const plan=planCoachRequest({ctx:{boardSnapshot:s1,tactical:TAC,oppSecrets:[],overlayIntel:{oppSecrets:SECRETS}}});
 ok(plan.prompt.includes("奥秘排雷"),"oppSecrets=[] 回退");
 const inf={remainingKeyCards:[{cardId:"A1",name:"烈焰风暴",cost:4,remain:1,text:"对所有敌方随从造成4点伤害"}]};
 const p=buildCoachPrompt({boardSnapshot:s0,tactical:TAC,oppThreats:"敌下回合(7费)未交：回血(慎空手交直伤)"});
 ok(p.includes("回血(慎空手交直伤)"),"oppThreats");
 const p2=buildCoachPrompt({boardSnapshot:s0,tactical:TAC,oppInference:inf});
 ok(p2.includes("敌下回合(4费)未交")&&p2.includes("清场"),"oppInference");
 for(const x of [{oppDeckInference:inf},{turnIntelligence:{oppDeck:inf}},{trackerSnapshot:{oppDeckInference:inf}}]){
  ok(planCoachRequest({ctx:{boardSnapshot:s0,tactical:TAC,...x}}).prompt.includes("敌下回合(4费)未交"),"dispatch 透传");
 }
 for(const bad of [null,"x",0,[],{}, {remainingKeyCards:[null,1,"x",{}]}]){
  let p; assert.doesNotThrow(()=>{p=buildCoachPrompt({boardSnapshot:s0,tactical:TAC,oppInference:bad,oppThreats:bad});},String(bad));
  ok(typeof p==="string"&&p.length>0);
 }
}

module.exports=async function(){
 sizes(); order(); budget(); emptyAndBad(); wiring();
 console.log("  [120] coach-signal-arbiter OK");
};
