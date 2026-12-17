"use strict";
// 117. HUD 场攻/血甲/lethal + 冻结/休眠/无法攻击排除 + 计时阈值 + 畸形兜底 + 角标挂载。
const fs=require("fs"),path=require("path"),assert=require("assert");
const M=require("../../../src/core/hudMetrics");
const {createHudMetricsBadge}=require("../../../src/renderer/hudBadge");
const ROOT=path.join(__dirname,"../../.."),eq=assert.strictEqual,ok=assert.ok;
const snap=()=>({active:true,isMyTurn:true,turn:5,displayTurn:5,
 me:{hp:20,armor:4,atk:4,rem:1,weapon:{atk:3,durability:2},minions:[{atk:4,hp:3,rem:1},{atk:2,hp:2,rem:2}]},
 opp:{hp:10,armor:5,atk:0,weapon:{atk:2,durability:1},minions:[{atk:5,hp:4},{atk:3,hp:2}]}});

function sizes(){
 const own=path.relative(ROOT,__filename).replace(/\\/g,"/");
 for(const [r,m] of [["src/core/hudMetrics.js",4000],[own,4500]]){
  const n=fs.statSync(path.join(ROOT,r)).size; ok(n<=m,`${r} ${n}>${m}`);
 }
}

function attackLethal(){
 const s=snap(),a=M.computeBoardAttackSummary(s);
 eq(a.text,"我攻12/敌甲血15 · 敌攻10/我甲血24");
 const b=M.computeBoardAttackSummary({...s,me:{...s.me,hp:6,armor:4},opp:{...s.opp,hp:8,armor:4}});
 eq(b.myLethal,true); eq(b.oppLethal,true);
 eq(M.computeBoardAttackSummary({...s,opp:{...s.opp,hp:8,armor:5}}).myLethal,false,"12<13 不误报");
}

function blocked(){
 const r=M.computeBoardAttackSummary({active:true,isMyTurn:true,
  me:{hp:10,armor:0,atk:3,rem:1,frozen:true,minions:[
   {atk:5,hp:5,rem:1,frozen:true},{atk:4,hp:4,rem:1,dormant:true},{atk:3,hp:3,rem:1,cantAttack:true},
   {atk:2,hp:2,rem:1,exhausted:true},{atk:1,hp:1,rem:1,canAttack:false},{atk:9,hp:2,rush:true},{atk:2,hp:2,rem:1}]},
  opp:{hp:5,armor:0,minions:[{atk:10,hp:5,frozen:true},{atk:9,hp:5,dormant:true},
   {atk:8,hp:5,cantAttack:true},{atk:7,hp:5,exhausted:true},{atk:3,hp:2}]}});
 eq(r.myAttack,2); eq(r.oppAttack,3); eq(r.myLethal,false); eq(r.oppLethal,false);
}

function timer(){
 for(const [ms,t,l] of [[0,"00:00","normal"],[54999,"00:54","normal"],[55000,"00:55","warn"],
  [69999,"01:09","warn"],[70000,"01:10","urgent"],[61000,"01:01","warn"]]){
  eq(JSON.stringify(M.formatTurnTimer(ms)),JSON.stringify({text:t,level:l}),String(ms));
 }
 for(const bad of [null,undefined,NaN,-5,"x",{},Infinity]){
  eq(JSON.stringify(M.formatTurnTimer(bad)),JSON.stringify({text:"00:00",level:"normal"}),String(bad));
 }
}

function malformed(){
 for(const bad of [null,undefined,0,"x",[],{},{active:true},{active:true,me:{}},{active:false,me:{},opp:{}}]){
  let r; assert.doesNotThrow(()=>{r=M.computeBoardAttackSummary(bad);},String(bad));
  eq(r.valid,false); eq(r.text,""); eq(r.myLethal,false); eq(r.oppLethal,false);
 }
 const j=M.computeBoardAttackSummary({active:true,me:{hp:"bad",armor:null,weapon:"x",minions:[null,1,"x",{}, {atk:"bad"}]},opp:{hp:10,minions:[null]}});
 ok(j.valid&&j.text.includes("敌甲血10"));
}

function badge(){
 const mk=t=>({id:"",className:"",hidden:false,textContent:"",title:"",style:{},dataset:{},children:[],parentNode:null,
  appendChild(c){c.parentNode=this;this.children.push(c);return c;},
  removeChild(c){this.children=this.children.filter(x=>x!==c);c.parentNode=null;}});
 const header=mk(),root={querySelector:s=>s===".tracker-header"?header:null};
 const doc={getElementById:id=>id==="trackerRoot"?root:null,createElement:mk};
 let n=0,now=1000; const timers=new Map(),cleared=[];
 const bd=createHudMetricsBadge({doc,metrics:M,now:()=>now,
  setIntervalFn:f=>{n++;timers.set(n,f);return n;},clearIntervalFn:id=>{cleared.push(id);timers.delete(id);}});
 const bar=bd.getBar(),s=snap(),st={boardSnapshot:s};
 eq(bar.hidden,true);
 eq(bd.render(st),true); eq(bar.hidden,false);
 ok(bar.children[0].textContent.includes("我攻12/敌甲血15"));
 eq(bd.getTimerId(),1);
 bd.render(st); eq(bd.getTimerId(),1,"重复推送不重建定时器");
 now+=55000; for(const f of timers.values())f();
 eq(bar.children[1].textContent,"⏱ 00:55");
 bd.render({boardSnapshot:{...s,isMyTurn:false}});
 eq(bd.getTimerId(),null); eq(cleared.length,1); eq(bar.children[1].textContent,"⏱ 00:00");
 bd.render(null); eq(bar.hidden,true); eq(bar.children[0].textContent,""); eq(bd.getTimerId(),null);
 bd.render(st); eq(bd.getTimerId(),2); bd.destroy(); eq(bd.getTimerId(),null); ok(!header.children.includes(bar));
}

module.exports=async function(){
 console.log("\n=== 117. HUD 场攻/血甲/参考计时 ===");
 sizes(); attackLethal(); blocked(); timer(); malformed(); badge();
 console.log("  [117] hud-metrics OK");
};
