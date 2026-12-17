"use strict";
// 118. coach 接线对齐：aiCoach full 接奥秘排雷（有/无/畸形）+ coachDispatch oppSecrets 解包透传。
const fs=require("fs"),path=require("path"),assert=require("assert");
const {buildCoachPrompt}=require("../../../src/core/aiCoach");
const {planCoachRequest,MODE_FULL}=require("../../../src/main/coachDispatch");
const ROOT=path.join(__dirname,"../../.."),eq=assert.strictEqual,ok=assert.ok;
const TAC={hasLethal:false};
const safe=(over={})=>({active:true,isMyTurn:true,displayTurn:3,turn:3,mana:{avail:3,max:10},
 me:{hp:30,armor:0,hand:[{name:"一费杂牌",cost:1,type:"SPELL",cardId:"X1"},{name:"关键大法术",cost:6,type:"SPELL",cardId:"X2"}],handCount:2,minions:[],locations:[],deckCount:20},
 opp:{classZh:"法师",hp:30,armor:0,atk:0,secretCount:0,secretHints:[],handCount:0,minions:[],deckCount:20},...over});
const SECRETS=[{candidates:[{cardId:"CORE_EX1_287",name:"法术反制"}]}];

function sizes(){
 const own=path.relative(ROOT,__filename).replace(/\\/g,"/");
 for(const [r,m] of [["src/core/aiCoach.js",19500],[own,4500]]){
  const n=fs.statSync(path.join(ROOT,r)).size; ok(n<=m,`${r} ${n}>${m}`);
 }
}

function withSecrets(){
 const snap=safe({opp:{...safe().opp,secretCount:1,secretHints:[]}});
 const p=buildCoachPrompt({boardSnapshot:snap,tactical:TAC,oppSecrets:SECRETS});
 const line=p.split("\n").find(l=>l.includes("奥秘排雷"))||"";
 ok(line.includes("奥秘排雷(剩1个/法术触发)"),"有奥秘输出排雷: "+line);
 ok(line.includes("一费杂牌")&&!line.includes("关键大法术"),"最低费杂牌优先");
 const u=buildCoachPrompt({boardSnapshot:safe({opp:{...safe().opp,secretCount:1}}),tactical:TAC});
 ok(u.includes("奥秘排雷")&&u.includes("名单未知"),"只有数量也提示");
}

function noSecrets(){
 const base=buildCoachPrompt({boardSnapshot:safe(),tactical:TAC});
 const empty=buildCoachPrompt({boardSnapshot:safe(),tactical:TAC,oppSecrets:[]});
 const nul=buildCoachPrompt({boardSnapshot:safe(),tactical:TAC,oppSecrets:null});
 eq(base,empty,"空数组零变化"); eq(base,nul,"null 零变化");
 ok(!base.includes("奥秘排雷"),"无奥秘不出现排雷");
 const a=planCoachRequest({ctx:{boardSnapshot:safe(),tactical:TAC}}).prompt;
 const b=planCoachRequest({ctx:{boardSnapshot:safe(),tactical:TAC,overlayIntel:{oppSecrets:[]}}}).prompt;
 eq(a,b,"dispatch 无奥秘零变化");
 eq(planCoachRequest({ctx:{boardSnapshot:safe(),tactical:TAC}}).mode,MODE_FULL,"无分歧进 full");
}

function dispatchPaths(){
 const snap=safe({opp:{...safe().opp,secretCount:1}});
 for(const ctx of [
  {boardSnapshot:snap,tactical:TAC,oppSecrets:SECRETS},
  {boardSnapshot:snap,tactical:TAC,overlayIntel:{oppSecrets:SECRETS}},
  {boardSnapshot:snap,tactical:TAC,trackerSnapshot:{overlayIntel:{oppSecrets:SECRETS}}},
 ]){
  const plan=planCoachRequest({ctx});
  eq(plan.mode,MODE_FULL); ok(plan.prompt.includes("奥秘排雷"),"oppSecrets 路径透传");
  ok(plan.prompt.includes("一费杂牌"),"排雷步骤命中手牌");
 }
}

function malformed(){
 for(const bad of [null,undefined,"x",0,[],{oppSecrets:null}]){
  let p; assert.doesNotThrow(()=>{p=buildCoachPrompt({boardSnapshot:bad,tactical:null,oppSecrets:null});},String(bad));
  ok(typeof p==="string"&&p.length>0&&!p.includes("奥秘排雷"),"畸形盘面安全: "+String(bad));
 }
 let p; assert.doesNotThrow(()=>{p=buildCoachPrompt({boardSnapshot:safe(),tactical:TAC,oppSecrets:[null,1,"x",{}]});});
 ok(typeof p==="string"&&p.includes("奥秘排雷"),"畸形奥秘名单保底不抛错");
 let plan; assert.doesNotThrow(()=>{plan=planCoachRequest({ctx:{boardSnapshot:safe(),tactical:TAC,oppSecrets:"bad"}});});
 ok(typeof plan.prompt==="string"&&!plan.prompt.includes("奥秘排雷"),"字符串 oppSecrets 安全");
}

module.exports=async function(){
 console.log("\n=== 118. coach 接线对齐（奥秘排雷）===");
 sizes(); withSecrets(); noSecrets(); dispatchPaths(); malformed();
 console.log("  [118] coach-wiring-align OK");
};
