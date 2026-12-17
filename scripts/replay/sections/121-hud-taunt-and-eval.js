"use strict";
const fs=require("fs"),os=require("os"),path=require("path"),assert=require("assert");
const M=require("../../../src/core/hudMetrics");
const {evaluateBadCases,validateRecord}=require("../../eval-badcases");
const ROOT=path.join(__dirname,"../../.."),eq=assert.strictEqual,ok=assert.ok;

function sizes(){
 const own=path.relative(ROOT,__filename).replace(/\\/g,"/");
 for(const [r,m] of [["src/core/hudMetrics.js",4500],["scripts/eval-badcases.js",5000],[own,4500]]){
  const n=fs.statSync(path.join(ROOT,r)).size; ok(n<=m,`${r} ${n}>${m}`);
 }
}

function taunt(){
 const s={active:true,isMyTurn:true,turn:5,me:{hp:20,armor:4,atk:4,rem:1,weapon:{atk:3,durability:2},minions:[{atk:4,hp:3,rem:1},{atk:2,hp:2,rem:2}]},
  opp:{hp:10,armor:5,atk:0,weapon:{atk:2,durability:1},minions:[{atk:5,hp:4},{atk:3,hp:2}]}};
 const a=M.computeBoardAttackSummary(s);
 eq(a.text,"我攻12/敌甲血15 · 敌攻10/我甲血24");
 eq(a.oppHasTaunt,false); eq(a.meHasTaunt,false);
 const b=M.computeBoardAttackSummary({active:true,isMyTurn:true,turn:3,me:{hp:20,armor:0,minions:[{atk:10,hp:5,rem:1}]},
  opp:{hp:8,armor:0,minions:[{atk:1,hp:3,taunt:true}]}});
 eq(b.myLethal,true); eq(b.oppHasTaunt,true); eq(b.meHasTaunt,false);
 ok(b.text.includes("敌墙(未扣嘲讽)"),"我方 lethal 遇敌墙加标记");
 const c=M.computeBoardAttackSummary({active:true,isMyTurn:true,turn:3,me:{hp:8,armor:0,minions:[{atk:1,hp:3,taunt:true}]},
  opp:{hp:30,armor:0,minions:[{atk:10,hp:5,rem:1}]}});
 eq(c.oppLethal,true); eq(c.meHasTaunt,true); eq(c.oppHasTaunt,false);
 ok(c.text.includes("我墙(未扣嘲讽)"),"敌方 lethal 遇我墙加标记");
 const d=M.computeBoardAttackSummary({active:true,isMyTurn:true,me:{hp:30,armor:0,minions:[{atk:2,hp:2,taunt:true}]},
  opp:{hp:30,armor:0,minions:[{atk:2,hp:2,taunt:true}]}});
 ok(d.meHasTaunt&&d.oppHasTaunt&&!d.myLethal&&!d.oppLethal&&!d.text.includes("墙"),"非 lethal 不附墙标记");
 const e=M.computeBoardAttackSummary({active:true,isMyTurn:true,me:{hp:10,armor:0,minions:[{atk:9,hp:2,rem:1}]},
  opp:{hp:5,armor:0,minions:[{atk:0,hp:0,taunt:true}]}});
 ok(e.myLethal&&!e.oppHasTaunt&&!e.text.includes("墙"),"死亡嘲讽不计数");
}

function malformed(){
 for(const bad of [null,undefined,0,"x",[],{},{active:true},{active:true,me:{}}]){
  let r; assert.doesNotThrow(()=>{r=M.computeBoardAttackSummary(bad);},String(bad));
  eq(r.valid,false); eq(r.oppHasTaunt,false); eq(r.meHasTaunt,false); eq(r.text,"");
 }
 let j; assert.doesNotThrow(()=>{j=M.computeBoardAttackSummary({active:true,isMyTurn:true,
  me:{hp:10,armor:0,minions:[null,1,"x",{}, {taunt:true,hp:"bad"}]},opp:{hp:10,armor:0,minions:[null]}});});
 ok(j.valid&&typeof j.text==="string");
}

function evalTmp(){
 const missing=path.join(os.tmpdir(),"hs-eval-missing-"+process.pid);
 let r=evaluateBadCases(missing);
 eq(r.total,0); eq(r.pass,0); eq(r.skip,0); eq(r.fail,0);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"hs-eval-"));
 try{
  r=evaluateBadCases(dir); eq(r.total,0); eq(r.fail,0);
  fs.writeFileSync(path.join(dir,"ok.json"),JSON.stringify({blunderType:"missed_defense",severity:2,
   stateSnapshot:{active:true,isMyTurn:true,turn:3,me:{hp:20,armor:0,hand:[],minions:[]},
    opp:{hp:20,armor:0,secretCount:1,minions:[{atk:2,hp:2,taunt:true}]}},guardAudit:{warnings:["漏防"]}}));
  r=evaluateBadCases(dir); eq(r.total,1); eq(r.pass,1); eq(r.skip,0); eq(r.fail,0);
  fs.writeFileSync(path.join(dir,"skip.json"),JSON.stringify({stateSnapshot:{me:{hand:[]},opp:{classZh:"法师"}}}));
  r=evaluateBadCases(dir); eq(r.total,2); eq(r.pass,1); eq(r.skip,1); eq(r.fail,0);
  fs.writeFileSync(path.join(dir,"bad.json"),"{bad");
  r=evaluateBadCases(dir); eq(r.total,3); eq(r.fail,1); eq(r.errors.length,1);
 }finally{ fs.rmSync(dir,{recursive:true,force:true}); }
 ok(validateRecord(null)!==""&&validateRecord({})!=="");
 eq(validateRecord({stateSnapshot:{}}),"");
}

module.exports=async function(){
 sizes(); taunt(); malformed(); evalTmp();
 console.log("  [121] hud-taunt-and-eval OK");
};
