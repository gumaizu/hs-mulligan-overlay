"use strict";
const fs=require("fs"),path=require("path"),assert=require("assert");
const M=require("../../../src/core/hudMetrics");
const eq=assert.strictEqual,ok=assert.ok;

const snap=(opp,me=[],hp={})=>({active:true,isMyTurn:true,turn:4,
 me:{hp:hp.meHp!=null?hp.meHp:10,armor:0,minions:me},
 opp:{hp:hp.oppHp!=null?hp.oppHp:5,armor:0,minions:opp}});

function normal(){
 const r=M.computeBoardAttackSummary(snap([{atk:1,hp:3,taunt:true}],[{atk:10,hp:5,rem:1}]));
 eq(r.myLethal,true);eq(r.oppHasTaunt,true);
 ok(r.text.includes("敌墙(未扣嘲讽)"),"普通嘲讽仍亮敌墙标记");
 const m=M.computeBoardAttackSummary(snap([{atk:10,hp:5,rem:1}],[{atk:1,hp:3,taunt:true}],{meHp:5,oppHp:30}));
 eq(m.oppLethal,true);eq(m.meHasTaunt,true);
 ok(m.text.includes("我墙(未扣嘲讽)"),"普通嘲讽仍亮我墙标记");
 const noHp=M.computeBoardAttackSummary(snap([{atk:1,hp:3,taunt:true}],[{atk:10,hp:5,rem:1}]));
 eq(noHp.oppHasTaunt,true);
 const unknownHp=M.computeBoardAttackSummary(snap([{atk:1,taunt:true}],[{atk:10,hp:5,rem:1}]));
 eq(unknownHp.oppHasTaunt,true,"缺 hp 的嘲讽仍按存活处理");
}

function excluded(){
 const hidden=[
  ["潜行嘲讽",{atk:1,hp:3,taunt:true,stealth:true}],
  ["休眠嘲讽",{atk:1,hp:3,taunt:true,dormant:true}],
  ["已死嘲讽",{atk:1,hp:0,taunt:true}],
  ["负血嘲讽",{atk:1,hp:-2,taunt:true}],
 ];
 for(const [label,m] of hidden){
  const r=M.computeBoardAttackSummary(snap([m],[{atk:10,hp:5,rem:1}]));
  eq(r.oppHasTaunt,false,label);ok(!r.text.includes("墙"),label+"不得亮墙");
  const l=M.computeBoardAttackSummary(snap([{atk:10,hp:5,rem:1}],[m],{meHp:5,oppHp:30}));
  eq(l.meHasTaunt,false,label);ok(!l.text.includes("墙"),label+"不得亮我墙");
 }
 const mixed=M.computeBoardAttackSummary(snap(
  [{taunt:true,stealth:true},{taunt:true,dormant:true},{taunt:true,hp:0},{taunt:true,hp:2}],
  [{atk:10,hp:5,rem:1}]));
 eq(mixed.oppHasTaunt,true,"混编中仅正常嘲讽生效");
 ok(mixed.text.includes("敌墙(未扣嘲讽)"),"混编仍亮墙标记");
 const onlyHidden=M.computeBoardAttackSummary(snap(
  [{taunt:true,stealth:true},{taunt:true,dormant:true},{taunt:true,hp:0}],
  [{atk:10,hp:5,rem:1}]));
 eq(onlyHidden.oppHasTaunt,false);ok(!onlyHidden.text.includes("墙"),"全是无效嘲讽不得亮墙");
}

function malformed(){
 for(const bad of [null,undefined,0,"x",[],{},{active:true},{active:true,me:{},opp:null}]){
  let r;assert.doesNotThrow(()=>{r=M.computeBoardAttackSummary(bad);},String(bad));
  eq(r.valid,false);eq(r.oppHasTaunt,false);eq(r.meHasTaunt,false);eq(r.text,"");
 }
 let r;assert.doesNotThrow(()=>{r=M.computeBoardAttackSummary(snap(
  [null,1,"x",{}, {taunt:false,hp:"bad"}], [null,{taunt:true,stealth:"yes",hp:3}]));});
 ok(r.valid&&typeof r.text==="string");
 const boom={};Object.defineProperty(boom,"taunt",{get(){throw new Error("boom");}});
 let t;assert.doesNotThrow(()=>{t=M.computeBoardAttackSummary(snap([boom],[{atk:10,hp:5,rem:1}]));});
 eq(t.valid,false);eq(t.oppHasTaunt,false);
}

module.exports=async function section127(){
 console.log("\n=== 127. HUD 嘲讽排除潜行/休眠 ===");
 const root=path.join(__dirname,"../../..");
 ok(fs.statSync(path.join(root,"src/core/hudMetrics.js")).size<=4200,"hudMetrics <= 4200 B");
 normal();excluded();malformed();
 console.log("  [127] hud-taunt-stealth OK");
};
