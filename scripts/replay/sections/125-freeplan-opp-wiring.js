"use strict";
const assert=require("assert");
const {buildFreePlanPrompt}=require("../../../src/core/freePlan");
const ok=assert.ok,eq=assert.strictEqual;

const snap={
 active:true,isMyTurn:true,turn:7,displayTurn:7,
 mana:{avail:5,max:10,oppMax:4},
 me:{hp:25,armor:0,hand:[{id:1,cardId:"CS2_023",name:"奥术智慧",cost:3,type:"S"}],handCount:1,minions:[],heroPower:{cost:2,ready:true}},
 opp:{hp:30,armor:0,minions:[],max:4,classZh:"法师"},
};
const burn={remainingKeyCards:[{cardId:"CS2_029",name:"火球术",cost:4,remain:1,text:"造成6点伤害"}]};
const aoe={remainingKeyCards:[{cardId:"EX1_032",name:"奉献",cost:4,remain:1,text:"对所有敌人造成2点伤害"}]};
const expensive={remainingKeyCards:[{cardId:"CS2_032",name:"烈焰风暴",cost:9,remain:1,text:"对所有敌方随从造成4点伤害"}]};
const build=(extraContext)=>buildFreePlanPrompt({boardSnapshot:snap,extraContext});

function wired(){
 const direct=build({oppDeckInference:burn});
 ok(direct.includes("敌下回合(5费)未交：直伤/斩杀(留意血线)"),"oppDeckInference 直传应触发对手未交反制提示");
 const viaTurn=build({turnIntelligence:{oppDeck:aoe}});
 ok(viaTurn.includes("敌下回合(5费)未交：清场(慎铺杂毛)"),"turnIntelligence.oppDeck 应透传触发未交提示");
 const both=build({oppDeckInference:burn,turnIntelligence:{oppDeck:aoe}});
 ok(both.includes("直伤/斩杀(留意血线)")&&!both.includes("清场(慎铺杂毛)"),"oppDeckInference 应优先于 turnIntelligence.oppDeck");
 const viaOverlay=build({overlayIntel:{oppDeckInference:aoe}});
 ok(viaOverlay.includes("清场(慎铺杂毛)"),"overlayIntel 既有通道不应被破坏");
}

function quiet(){
 const base=build(null);
 for(const ctx of [undefined,{}, {turnIntelligence:null},{turnIntelligence:{}},{overlayIntel:null},{oppDeckInference:null},{oppDeckInference:expensive},{turnIntelligence:{oppDeck:expensive}}]){
  let p; assert.doesNotThrow(()=>{p=build(ctx);},String(ctx));
  ok(!p.includes("未交")&&!p.includes("清场(慎铺杂毛)")&&!p.includes("直伤/斩杀(留意血线)"),"无有效推断应零噪声");
  eq(p,base,"无推断时 Prompt 应与基线一致");
 }
}

function malformed(){
 for(const bad of ["x",123,[],{oppDeckInference:"bad"},{oppDeckInference:{}},{turnIntelligence:{oppDeck:"bad"}},{turnIntelligence:{oppDeck:{remainingKeyCards:"bad"}}},{turnIntelligence:{oppDeck:{remainingKeyCards:[null,1,{remain:1,cost:1}]}}}]){
  let p; assert.doesNotThrow(()=>{p=build(bad);},JSON.stringify(bad));
  ok(typeof p==="string"&&p.length>0,"畸形上下文仍应产出 Prompt");
 }
}

function arenaIsolation() {
  const boardSnapshot = {
    ...snap, mana: { ...snap.mana, oppMax: 5 },
    me: {
      ...snap.me, handCount: 9, hand: [{ ...snap.me.hand[0], base: { cost: 4 } }],
      minions: [{ id: 2, name: "大兵", atk: 4, hp: 5, rem: 1 }],
    },
    opp: {
      ...snap.opp, archetype: "快照原型",
      minions: [{ id: 3, name: "小兵", atk: 2, hp: 3, health: 3 }],
    },
  };
  const common = {
    boardSnapshot, tactical: { boardFaceDamage: 4 },
    reviewEntries: [{ result: "loss", review: {
      result: "loss", oppClassZh: "法师",
      oppLethalTrace: [{ turn: 6, myHpBefore: 12, myHpAfter: 0, oppVisibleAtk: 0, oppPlays: [] }],
    } }],
  };
  const myDeck = { remainingTotal: 8, cards: [{ text: "造成4点伤害", remainCopies: 1 }] };
  const oppSecrets = [{ candidates: [{ name: "实战奥秘" }] }];
  const inf = { ...burn, confidence: 0.9, summary: "标准推断" };
  const args = {
    ...common, oppArchetype: "任务法",
    metaMatch: { name: "标准样本", winRate: 60, favored: [{ hero: "法师", winRate: 66 }] },
    extraContext: {
      oppDeckInference: inf, oppKeyCards: [{ name: "构筑关键牌", cost: 5 }],
      turnIntelligence: { oppDeck: inf, myDeck },
      overlayIntel: { oppSecrets, oppDeckInference: inf, oppInference: aoe, oppThreats: "标准威胁" },
    },
  };
  const arena = buildFreePlanPrompt({ ...args, isArena: true });
  const clean = buildFreePlanPrompt({
    ...common, isArena: true, extraContext: { turnIntelligence: { myDeck }, overlayIntel: { oppSecrets } },
  });
  eq(arena, clean, "竞技场提示应与未传入构筑数据时一致");
  ok(!arena.includes("快照原型"));
  for (const s of ["【地下竞技场】", "【战术 · 运营】", "法师 6 费起有烈焰风暴", "实战奥秘",
    "【防意外斩杀】对法师", "【算术】", "明面总伤4", "【交换参考】本地白吃参考",
    "【牌库与疲劳】抽牌Outs(剩8张)", "【防爆牌】", "【减费联动】"]) {
    ok(arena.includes(s), "竞技场应保留 " + s);
  }
  const standard = buildFreePlanPrompt(args);
  for (const s of ["法师-任务法", "【战术 · 抢血】", "【防意外斩杀】对任务法", "对法师优势(66.0%)",
    "构筑关键牌", "【敌方构筑】标准推断", "直伤/斩杀(留意血线)"]) {
    ok(standard.includes(s), "标准模式应保留 " + s);
  }
  ok(buildFreePlanPrompt(common).includes("法师-快照原型"));
  eq(args.extraContext.turnIntelligence.oppDeck, inf);
  eq(args.extraContext.overlayIntel.oppDeckInference, inf);
}

module.exports=async function section125(){
 console.log("\n=== 125. freePlan 透传对手推断接线 ===");
 wired();quiet();malformed();
 arenaIsolation();
 console.log("  [125] freeplan-opp-wiring OK");
};
