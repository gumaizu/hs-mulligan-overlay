"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { evaluateBurnClock, applyBurnClockAdjustments } = require("../../../src/core/burnClockEvaluator");
const { buildTurnIntelligence, createTurnIntelligenceCache } = require("../../../src/core/turnIntelligence");
const { packEnrichedPromptBlocks } = require("../../../src/core/promptContextPacker");
const runner = require("../index");

// 85. 两回合抢脸时钟（Burn Clock）：伤害账本 / 存活回合 / FACE_RACE 激活 / 候选纠偏 / Prompt。
const ROOT = path.join(__dirname, "../../..");
const CORE_DIR = path.join(ROOT, "src/core");
const textIndex = new Map([
  ["CS2_029", ["火球术", 4, "造成6点伤害。"]],
  ["CS2_024", ["寒冰箭", 2, "造成3点伤害，并使其冻结。"]],
  ["EX1_012", ["血法师萨尔诺斯", 2, "法术伤害+1"]],
]);

function snap(over = {}) {
  const base = {
    active: true, isMyTurn: true, turn: 6, displayTurn: 6,
    mana: { avail: 5, max: 5, oppMax: 5 },
    me: {
      hp: 20, armor: 5, atk: 0, rem: 0, spellPower: 0,
      hand: [
        { name: "火球术", cardId: "CORE_CS2_029", type: "SPELL", cost: 4 },
        { name: "寒冰箭", cardId: "CS2_024", type: "SPELL", cost: 2 },
        { name: "血法师萨尔诺斯", cardId: "CORE_EX1_012", type: "MINION", cost: 2 },
      ],
      minions: [{ name: "步兵", atk: 2, hp: 2, rem: 1 }, { name: "骑兵", atk: 2, hp: 2, rem: 1 }],
      weapon: null, heroPower: { cardId: "CS2_034", cost: 2, ready: true },
    },
    opp: {
      hp: 14, armor: 1,
      minions: [{ name: "敌方随从", atk: 6, hp: 5 }],
      weapon: { atk: 2, durability: 1 },
    },
  };
  return {
    ...base, ...over,
    mana: { ...base.mana, ...(over.mana || {}) },
    me: { ...base.me, ...(over.me || {}) },
    opp: { ...base.opp, ...(over.opp || {}) },
  };
}

function testSizesAndDiscovery() {
  const budget = [
    ["burnClockEvaluator.js", 10200], ["turnIntelligence.js", 7800],
    ["turnSimCandidates.js", 15500], ["promptContextPacker.js", 13600],
  ];
  for (const [file, max] of budget) {
    const p = path.join(CORE_DIR, file);
    const bytes = fs.statSync(p).size;
    assert(bytes <= max, `${file} 应 <= ${max} B，实际 ${bytes}`);
    const src = fs.readFileSync(p, "utf8");
    assert(!/require\(\s*["']electron["']\s*\)/.test(src), `${file} 不应依赖 electron`);
  }
  assert(runner.listSections().some((f) => f.startsWith("85-")), "第 85 节未被自动发现");
  console.log("  [PASS] 相关模块体积 / 零 Electron / 自动发现");
}

function testLedgerAndActivation() {
  const bc = evaluateBurnClock(snap(), { cardTextIndex: textIndex });
  assert.strictEqual(bc.active, true, "满足全部条件应激活 FACE_RACE");
  assert.strictEqual(bc.mode, "FACE_RACE");
  assert.strictEqual(bc.enemyEffectiveHp, 15, "敌方生命+护甲");
  assert.strictEqual(bc.selfEffectiveHp, 25, "我方生命+护甲");
  assert.strictEqual(bc.oppBoardAttack, 8, "敌方场攻 6 + 武器 2");
  assert.strictEqual(bc.turnsToDie, 4, "ceil(25/8)=4");
  assert.strictEqual(bc.boardSpellPower, 0);
  assert.strictEqual(bc.handSpellPower, 1);
  assert.strictEqual(bc.heroPowerDamage, 1);
  assert.strictEqual(bc.burnHandCount, 2);
  assert.strictEqual(bc.burnHandBase, 9);
  assert.strictEqual(bc.thisTurnMaxFace, 10, "本回合 4 场攻 + 6 火球");
  assert.strictEqual(bc.twoTurnTotalDamage, 16, "两回合含血法师+火球/寒冰箭+两次火冲");
  assert(bc.twoTurnTotalDamage >= bc.enemyEffectiveHp);
  assert.strictEqual(bc.reason, "");
  assert.strictEqual(bc.summary, "两回合可打16/敌15，4回合后阵亡");

  const noWeapon = evaluateBurnClock(snap({ opp: { weapon: { atk: 5, durability: 0 }, minions: [] } }), { cardTextIndex: textIndex });
  assert.strictEqual(noWeapon.oppBoardAttack, 0, "0 耐久武器不计场攻");
  assert.strictEqual(noWeapon.turnsToDie, 99, "敌方无场攻时存活回合为 99");
  const oppWf = evaluateBurnClock(snap({ me: { hp: 8, armor: 0 }, opp: { weapon: null, minions: [{ atk: 4, hp: 4, windfury: true }, { atk: 5, hp: 5, frozen: true }] } }), { cardTextIndex: textIndex });
  assert.strictEqual(oppWf.oppBoardAttack, 8, "敌方风怒按2倍算且冻结不计场攻");
  assert.strictEqual(oppWf.turnsToDie, 1);
  assert.strictEqual(oppWf.active, false, "敌方风怒下回合叫杀时禁启抢脸时钟");

  const boardSp = evaluateBurnClock(snap({ me: { spellPower: 2, minions: [{ name: "血法师萨尔诺斯", cardId: "CORE_EX1_012", atk: 0, hp: 1 }] } }), { cardTextIndex: textIndex });
  assert.strictEqual(boardSp.boardSpellPower, 2, "场上法强与快照法强取最大值");

  const hpReady = evaluateBurnClock(snap({ mana: { avail: 10 }, me: { heroPower: { cardId: "CS2_034", cost: 2, ready: true } } }), { cardTextIndex: textIndex });
  const hpNotReady = evaluateBurnClock(snap({ mana: { avail: 10 }, me: { heroPower: { cardId: "CS2_034", cost: 2, ready: false } } }), { cardTextIndex: textIndex });
  assert.strictEqual(hpReady.heroPowerDamage, 1);
  assert.strictEqual(hpReady.thisTurnMaxFace, 16, "就绪英雄技能本回合可补 1 点");
  assert.strictEqual(hpNotReady.thisTurnMaxFace, 15, "英雄技能未就绪时本回合不计火冲");
  console.log("  [PASS] 伤害账本 / 存活回合 / 武器耐久 / 法强与英雄技能");
}

function testInactiveBranches() {
  const lethal = evaluateBurnClock(snap(), { cardTextIndex: textIndex, lethal: { canLethal: true } });
  assert.strictEqual(lethal.active, false, "本回合已可斩杀时不进入抢脸模式");
  assert.strictEqual(lethal.mode, "NONE");
  assert.strictEqual(lethal.reason, "本回合已可斩杀");

  const dying = evaluateBurnClock(snap({ me: { hp: 5, armor: 0 } }), { cardTextIndex: textIndex });
  assert.strictEqual(dying.selfEffectiveHp, 5);
  assert.strictEqual(dying.turnsToDie, 1);
  assert.strictEqual(dying.active, false, "下回合会死时不得放弃护脸");
  assert.strictEqual(dying.reason, "下回合会被场攻击杀");

  const noBurn = evaluateBurnClock(snap({
    me: { hand: [{ name: "血法师萨尔诺斯", cardId: "CORE_EX1_012", type: "MINION", cost: 2 }] },
  }), { cardTextIndex: textIndex });
  assert.strictEqual(noBurn.burnHandCount, 0);
  assert.strictEqual(noBurn.active, false);
  assert.strictEqual(noBurn.reason, "手牌直伤不足");

  const lowDamage = evaluateBurnClock(snap({ opp: { hp: 40, armor: 0 } }), { cardTextIndex: textIndex });
  assert.strictEqual(lowDamage.enemyEffectiveHp, 40);
  assert(lowDamage.twoTurnTotalDamage < 40);
  assert.strictEqual(lowDamage.active, false, "两回合伤害不够时不激活");
  assert.strictEqual(lowDamage.reason, "两回合伤害不够");

  const notMyTurn = evaluateBurnClock(snap({ isMyTurn: false }), { cardTextIndex: textIndex });
  assert.strictEqual(notMyTurn.active, false, "非我方回合不激活");
  const inactive = evaluateBurnClock(snap({ active: false }), { cardTextIndex: textIndex });
  assert.strictEqual(inactive.active, false, "非对局中不激活");

  // 单张直伤 <6 但 >=2 张直伤也满足手牌直伤条件（寒冰箭×2 = 6 基础伤害）
  const twoBolts = evaluateBurnClock(snap({
    me: { hand: [{ name: "寒冰箭", cardId: "CS2_024", type: "SPELL", cost: 2 }, { name: "寒冰箭", cardId: "CS2_024", type: "SPELL", cost: 2 }] },
    opp: { hp: 6, armor: 0, minions: [], weapon: null },
  }), { cardTextIndex: textIndex });
  assert.strictEqual(twoBolts.burnHandCount, 2);
  assert.strictEqual(twoBolts.burnHandBase, 6);
  console.log("  [PASS] FACE_RACE 四条件未满足分支与 reason 提示");
}

function testBoardFaceAndTaunt() {
  const taunt = snap({
    opp: { hp: 14, armor: 1, minions: [{ name: "嘲讽墙", atk: 6, hp: 5, taunt: true }], weapon: { atk: 2, durability: 1 } },
  });
  const bc = evaluateBurnClock(taunt, { cardTextIndex: textIndex });
  assert.strictEqual(bc.thisTurnMaxFace, 6, "2/2 无法过 5 血嘲讽墙，仅直伤可打脸");
  assert(bc.twoTurnTotalDamage < 16, "嘲讽墙应降低两回合打脸总量");

  const clearTaunt = snap({
    me: { minions: [{ name: "步兵", atk: 3, hp: 3, rem: 1 }, { name: "骑兵", atk: 2, hp: 2, rem: 1 }] },
    opp: { hp: 10, armor: 0, minions: [{ name: "小嘲讽", atk: 2, hp: 3, taunt: true }], weapon: null },
  });
  const cleared = evaluateBurnClock(clearTaunt, { cardTextIndex: textIndex });
  assert.strictEqual(cleared.active, true, "可过墙时仍按剩余场攻计打脸");
  assert.strictEqual(cleared.twoTurnTotalDamage, 14, "过墙后 2 点剩余场攻计入打脸总量");
  assert(cleared.twoTurnTotalDamage > bc.twoTurnTotalDamage, "过墙后场攻应计入打脸总量");
  console.log("  [PASS] 嘲讽墙扣减场攻 / 可过墙时保留剩余场攻");
}

function testAdjustments() {
  const s = snap();
  const bc = evaluateBurnClock(s, { cardTextIndex: textIndex });
  const input = [
    { id: "trade", score: 70, metrics: { oppHp: 15 } },
    { id: "face", score: 60, metrics: { oppHp: 6 } },
    { id: "lethal", score: 30, metrics: { oppHp: 0, lethal: true } },
  ];
  const out = applyBurnClockAdjustments(input, s, bc);
  assert.strictEqual(out[0].id, "face", "打脸候选应加分并排到最前");
  assert.strictEqual(out[0].burnDelta, 27, "9 点打脸 * 3 = +27");
  assert.strictEqual(out[0].burnTag, "抢脸时钟");
  assert.strictEqual(out[0].score, 87);
  const trade = out.find((c) => c.id === "trade");
  assert.strictEqual(trade.burnDelta, -18, "无打脸候选应扣分");
  assert.strictEqual(trade.burnTag, "拖节奏");
  assert.strictEqual(trade.score, 52);
  const lethal = out.find((c) => c.id === "lethal");
  assert.strictEqual(lethal.burnDelta, 40, "带 lethal 标记候选应获得斩杀加分");
  assert.strictEqual(lethal.score, 70);
  assert.strictEqual(input[0].score, 70, "不得修改原候选对象");

  const playsFace = applyBurnClockAdjustments(
    [{ id: "spell", score: 50, plays: [{ name: "火球术", cardId: "CS2_029", type: "S", cost: 4 }] }],
    s, bc
  )[0];
  assert.strictEqual(playsFace.burnDelta, 21, "按 plays 直伤 + 法强估算打脸 7 点 * 3");

  const inactive = evaluateBurnClock(snap({ opp: { hp: 40, armor: 0 } }), { cardTextIndex: textIndex });
  const untouched = applyBurnClockAdjustments([{ id: "a", score: 66 }, { id: "b", score: 55 }], s, inactive);
  assert.deepStrictEqual(untouched.map((c) => c.score), [66, 55], "未激活时不得改分");
  assert(untouched.every((c) => c.burnDelta === 0 && c.burnTag === ""), "未激活时补零字段");
  console.log("  [PASS] 候选评分纠偏 / 斩杀加分 / 未激活原样返回");
}

function testBusAndPrompt() {
  const rawCandidates = [
    {
      id: "trade", label: "解场", score: 70, plays: [],
      metrics: { oppHp: 15, meHp: 25, oppBoardAtk: 8, meBoardAtk: 4, oppMinions: 1, meMinions: 2, lethal: false },
    },
    {
      id: "face", label: "打脸", score: 60,
      plays: [{ name: "火球术", cardId: "CS2_029", cost: 4, type: "S" }],
      metrics: { oppHp: 6, meHp: 25, oppBoardAtk: 8, meBoardAtk: 4, oppMinions: 1, meMinions: 2, lethal: false },
    },
  ];
  const cache = createTurnIntelligenceCache();
  const s = snap();
  const intel = cache.build(s, { cardTextIndex: textIndex, rawCandidates });
  assert(intel.burnClock && intel.burnClock.active === true, "总线应输出激活的 burnClock");
  assert.strictEqual(intel.burnClock.mode, "FACE_RACE");
  assert.strictEqual(intel.candidates[0].id, "face", "抢脸路线应反超解场路线");
  assert.strictEqual(intel.candidates[0].burnTag, "抢脸时钟");
  assert.strictEqual(intel.candidates[1].burnTag, "拖节奏");
  assert.strictEqual(intel.candidates[0].scoreDelta, 0);
  assert.strictEqual(intel.candidates[1].scoreDelta, -35);
  assert.strictEqual(intel.candidates[0].burnDelta, 27);
  assert.strictEqual(intel.candidates[1].burnDelta, -18);

  const hit = cache.build(s, { cardTextIndex: textIndex, rawCandidates });
  assert.strictEqual(hit.meta.cacheHit, true, "同帧缓存应命中");
  assert.deepStrictEqual(hit.burnClock, intel.burnClock);

  const blocks = packEnrichedPromptBlocks(s, null, { turnIntelligence: intel, cardTextIndex: textIndex });
  assert(blocks.burnClock.startsWith("【抢脸时钟】"), `Prompt 缺抢脸时钟块：${blocks.burnClock}`);
  assert(blocks.burnClock.includes("两回合16/敌15"), `Prompt 抢脸时钟数值异常：${blocks.burnClock}`);
  assert(blocks.burnClock.includes("本回合可打10"));
  assert(blocks.lines.includes(blocks.burnClock), "lines 应包含抢脸时钟行");
  assert(blocks.text.includes(blocks.burnClock));

  const low = snap({ opp: { hp: 40, armor: 0 } });
  const intel2 = buildTurnIntelligence(low, { cardTextIndex: textIndex, rawCandidates });
  assert.strictEqual(intel2.burnClock.active, false);
  assert.strictEqual(intel2.candidates[0].id, "trade", "未激活时保持原评分顺序");
  assert(intel2.candidates.every((c) => c.burnDelta === 0 && c.burnTag === ""), "未激活候选不加 burn 标签");
  const blocks2 = packEnrichedPromptBlocks(low, null, { turnIntelligence: intel2, cardTextIndex: textIndex });
  assert.strictEqual(blocks2.burnClock, "", "未激活时不输出抢脸时钟行");
  assert(!blocks2.text.includes("【抢脸时钟】"));
  console.log("  [PASS] 情报总线接入 / 候选纠偏 / Prompt 注入与省略");
}

module.exports = async function testBurnClock() {
  console.log("\n=== 85. 两回合抢脸时钟（Burn Clock）断言 ===");
  testSizesAndDiscovery();
  testLedgerAndActivation();
  testInactiveBranches();
  testBoardFaceAndTaunt();
  testAdjustments();
  testBusAndPrompt();
  console.log("  [PASS] Burn Clock 全部通过");
};
