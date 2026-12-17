"use strict";
// 100. 动作等价剪枝引擎 + 地标/武器时机护栏。
const fs=require("fs"),path=require("path"),assert=require("assert");
const P=require("../../../src/core/actionPruner"),G=require("../../../src/core/locationWeaponGuards"),openDb=require("../../../src/core/openCardDb"),runner=require("../index");
const ROOT=path.join(__dirname,"../../..");
const eq=assert.strictEqual,ok=assert.ok,de=assert.deepStrictEqual;
const base=()=>({mana:{avail:5,max:5},me:{hp:30,armor:0,hand:[],minions:[],weapon:null,heroPower:null},opp:{hp:30,armor:0,handCount:0,minions:[]}});
const st=({me={},opp={},...r}={})=>{const b=base();return{...b,...r,me:{...b.me,...me},opp:{...b.opp,...opp}};};
const face=(entityId,extra={})=>({type:"ATTACK",entityId,targetId:"hero",attack:entityId,...extra});
const fullHand=()=>st({me:{hand:Array.from({length:9},(_,i)=>({cardId:"H"+i,cost:1}))}});
const fullBoard=()=>st({me:{minions:Array.from({length:6},(_,i)=>({entityId:i,attack:1,health:1}))}});

function sizes(){
  for(const [rel,max] of [["src/core/actionPruner.js",6000],["src/core/locationWeaponGuards.js",6000],["scripts/replay/sections/100-pruner-and-guards.js",8500]]){
    const p=path.join(ROOT,rel),b=fs.statSync(p).size;
    ok(b<=max,`${rel} ${b}>${max}`);
    if(rel.startsWith("src/"))ok(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(p,"utf8")),"electron");
  }
  ok(runner.listSections().some((f)=>f.startsWith("100-")),"100 not discovered");
}

function dedupOrder(){
  const dup=[
    {type:"PLAY",entityId:7,cardId:"X",cost:2,attack:2,health:2,buffKey:"b",targetId:""},
    {type:"PLAY",entityId:3,cardId:"X",cost:2,attack:2,health:2,buffKey:"b",targetId:""},
  ];
  const kept=P.pruneCandidateActions(dup,base());
  eq(kept.length,1);eq(kept[0].entityId,3,"dedup");
  eq(P.pruneCandidateActions([...dup,{...dup[1],entityId:2,buffKey:"c"}],base()).length,2);
  const s=base();
  de(P.pruneCandidateActions([face(3),face(5)],s,{prevAction:face(4)}).map((a)=>a.entityId),[5],"reverse");
  eq(P.pruneCandidateActions([face(5),face(6)],s,{prevAction:face(4)}).length,2);
  eq(P.pruneCandidateActions([face(3),face(5)],s,{prevAction:face(4,{isRandom:true})}).length,2,"sensitive prev");
}

function sensitivity(){
  const v=face(3);
  eq(P.isOrderSensitiveAction(v,base()),false);
  eq(P.isOrderSensitiveAction(v,st({oppSecretsCount:1})),true,"secret");
  eq(P.isOrderSensitiveAction(v,st({hasOppSecret:true})),true,"hasOppSecret");
  eq(P.isOrderSensitiveAction(v,fullHand()),true,"full hand");
  eq(P.isOrderSensitiveAction(v,fullBoard()),true,"full board");
  for(const k of ["isRandom","drawsCard","discovers","hasSpellDamage","hasCombo","isOutcast","isFinale","hasAdjacentBuff","triggersSecret"])eq(P.isOrderSensitiveAction({...v,[k]:true},base()),true,k);
  const db={getCardMeta:(id)=>({COMBO:{mechanics:["COMBO"]},SP:{spellDamage:1},DISC:{mechanics:["DISCOVER"]}}[id]||null)};
  eq(P.isOrderSensitiveAction({...v,cardId:"COMBO"},base(),{db}),true,"COMBO");
  eq(P.isOrderSensitiveAction({...v,cardId:"SP"},base(),{db}),true,"spellDamage");
  eq(P.isOrderSensitiveAction({...v,cardId:"DISC"},base(),{db}),true,"DISCOVER");
  eq(P.pruneCandidateActions([face(3),face(5)],st({oppSecretsCount:1}),{prevAction:face(4)}).length,2);
  eq(P.pruneCandidateActions([face(3),face(5)],fullHand(),{prevAction:face(4)}).length,2);
}

function fingerprint(){
  const mk=(hand,minions)=>st({me:{hand,minions}});
  const a=mk([{cardId:"A",cost:1},{cardId:"B",cost:2}],[{cardId:"M",attack:2,health:2},{cardId:"N",attack:3,health:3}]);
  const b=mk([{cardId:"B",cost:2},{cardId:"A",cost:1}],[{cardId:"N",attack:3,health:3},{cardId:"M",attack:2,health:2}]);
  const fa=P.computeStateFingerprint(a);
  eq(fa,P.computeStateFingerprint(b),"normalized");
  ok(P.computeStateFingerprint(a,{positionSensitive:true})!==P.computeStateFingerprint(b,{positionSensitive:true}),"position kept");
  ok(fa!==P.computeStateFingerprint(st({me:{weapon:{attack:3,durability:2}}})),"weapon fp");
  ok(fa!==P.computeStateFingerprint(st({opp:{hp:29}})),"hp fp");
}

function location(){
  const draw={type:"PLAY_LOCATION",cardId:"LOC",drawsCard:true};
  const r1=G.evaluateLocationAction(draw,fullHand());
  ok(r1.delta<0&&r1.penaltyReasons.includes("location-overflow"),"hand overflow");
  eq(G.evaluateLocationAction({...draw,lethal:true},fullHand()).delta,0);
  const summon={type:"PLAY_LOCATION",cardId:"LOC",summons:true};
  const r2=G.evaluateLocationAction(summon,fullBoard());
  ok(r2.delta<0&&r2.penaltyReasons.includes("location-overflow"),"board overflow");
  const plain={type:"PLAY_LOCATION",cardId:"LOC"};
  const r3=G.evaluateLocationAction(plain,fullBoard());
  eq(r3.delta,-25);ok(r3.penaltyReasons.includes("location-full-board"),"full board tax");
  eq(G.evaluateLocationAction({...plain,lethal:true},fullBoard()).delta,0);
  const last={type:"PLAY_LOCATION",cardId:"LOC",durability:1};
  const r4=G.evaluateLocationAction(last,base());
  ok(r4.delta<0&&r4.penaltyReasons.includes("location-last-durability"),"last dur");
  eq(G.evaluateLocationAction({...last,lethal:true},base()).delta,0);
  eq(G.evaluateLocationAction({...last,criticalClear:true},base()).delta,0);
  eq(G.evaluateLocationAction({...last,needSpace:true},base()).delta,0);
  eq(G.evaluateLocationAction({...last,durability:2},base()).delta,0);
  eq(G.evaluateLocationAction({type:"PLAY",cardId:"NOPE"},base()).delta,0);
}

function weapon(){
  const armed=(extra={})=>st({me:{weapon:{attack:3,durability:2},...extra}});
  const equip={type:"EQUIP_WEAPON",cardId:"W"};
  const r1=G.evaluateWeaponAction(equip,armed());
  ok(r1.delta<=-30&&r1.penaltyReasons.includes("weapon-overwrite-unswung"),"overwrite");
  ok(r1.penaltyReasons.includes("weapon-residual-durability"),"residual");
  const r2=G.evaluateWeaponAction(equip,armed({attackedThisTurn:true}));
  ok(!r2.penaltyReasons.includes("weapon-overwrite-unswung")&&r2.penaltyReasons.includes("weapon-residual-durability"));
  eq(r2.delta,-12,"3x2 residual");
  ok(!G.evaluateWeaponAction(equip,st({me:{weapon:{attack:3,durability:2}},forcedTauntDeadlock:true})).penaltyReasons.includes("weapon-overwrite-unswung"));
  eq(G.evaluateWeaponAction(equip,st({me:{weapon:{attack:4,durability:1},attackedThisTurn:true}})).delta,0);
  const low=st({me:{weapon:{attack:2,durability:1}}});
  const swing={type:"HERO_ATTACK",entityId:1,targetId:"hero"};
  const r3=G.evaluateWeaponAction(swing,low);
  ok(r3.delta<0&&r3.penaltyReasons.includes("weapon-last-durability-face"),"last dur face");
  eq(G.evaluateWeaponAction({...swing,lethal:true},low).delta,0);
  eq(G.evaluateWeaponAction({...swing,willEquip:true},low).delta,0);
  eq(G.evaluateWeaponAction(swing,st({me:{weapon:{attack:2,durability:2}}})).delta,0);
  const clear=(hp,extra={})=>G.evaluateWeaponAction({type:"HERO_ATTACK",targetId:9},st({me:{hp},opp:{minions:[{entityId:9,attack:5,health:5}]},...extra}));
  eq(clear(25).delta,-10,"hp>20 1x");
  eq(clear(20).delta,-16,"hp 13-20 1.6x");
  eq(clear(13).delta,-16,"hp 13 edge");
  eq(clear(12).delta,-25,"hp<=12 2.5x");
  eq(clear(1).delta,-25,"hp 1");
  eq(clear(12,{oppArchetype:"aggro"}).delta,-28,"aggro up");
  ok(clear(12,{oppStyle:"直伤"}).delta<-25,"burn up");
  eq(G.evaluateWeaponAction({type:"HERO_ATTACK",targetId:9},st({me:{hp:5},opp:{minions:[{entityId:9,attack:3,health:3}]}})).delta,0,"low atk skip");
}

function realDb(){
  if(!fs.existsSync(path.join(ROOT,"data/cards-open.json")))return;
  openDb.setOpenDbFile(null);openDb.setOpenDbIndex(null);
  try{
    const combo=openDb.listOpenCards((c)=>Array.isArray(c.mechanics)&&c.mechanics.includes("COMBO"))[0];
    ok(combo&&P.isOrderSensitiveAction({type:"PLAY",cardId:combo.id},base(),{}),"real COMBO");
    const sp=openDb.listOpenCards((c)=>Number(c.spellDamage)>0)[0];
    ok(sp&&P.isOrderSensitiveAction({type:"PLAY",cardId:sp.id},base(),{}),"real spellDamage");
    const disc=openDb.listOpenCards((c)=>Array.isArray(c.mechanics)&&c.mechanics.includes("DISCOVER"))[0];
    ok(disc&&P.isOrderSensitiveAction({type:"PLAY",cardId:disc.id},base(),{}),"real DISCOVER");
    eq(P.isOrderSensitiveAction({type:"PLAY",cardId:"CS2_029",cost:4},base(),{}),false,"vanilla");
  }finally{openDb.setOpenDbIndex(null);}
}

module.exports=async function section100(){
  console.log("\n=== 100. 动作等价剪枝引擎 + 地标/武器时机护栏 ===");
  sizes();dedupOrder();sensitivity();fingerprint();location();weapon();realDb();
  console.log("  [PASS] 100 OK");
};
