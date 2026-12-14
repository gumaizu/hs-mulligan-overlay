"use strict";

const { assert } = require("../helpers");
const { oppIncomingThreat } = require("../../../src/core/oppCounterSim");
const { oppSecretBrief } = require("../../../src/core/oppEffect");
const { buildFreePlanPrompt, MAX_FREE_PROMPT_CHARS } = require("../../../src/core/freePlan");
const {
  MAX_LOOKAHEAD_PROMPT_CHARS,
  buildLookaheadPrompt,
} = require("../../../src/core/planCoach");
const { MULLIGAN_TIMEOUT_MS } = require("../../../src/main/geminiClient");
const {
  BIG_TURN_MANA,
  BIG_TURN_PLAYABLE,
  criticalReasons,
} = require("../../../src/core/criticalTrigger");

/**
 * 61. D93 敌方奥秘透出 + 防过墙双向算术 + mulligan 超时放宽；D94 决胜档门槛下调。
 *
 *   ① `oppSecretBrief`：有候选 / 无候选 / 0 个三种口径；
 *   ② 奥秘进 `freePlan` 的【敌方场】与 `lookahead` 的【局面】行；
 *   ③ `oppIncomingThreat`：明面场攻、攻击频率、墙数、致死与墙能否挡住；
 *   ④ 频率模型而非血量池：0/2 墙挡不住 3 只怪；
 *   ⑤ 两条 Prompt 的长度上限；
 *   ⑥ mulligan 超时 10000ms、推理档 low；
 *   ⑦ D94 门槛：5 费 + 2 张可打 + 有分歧才进决胜档。
 */

const unit = (id, name, atk, hp, extra = {}) => ({
  id,
  name,
  atk,
  hp,
  rem: 1,
  canHitFace: true,
  ...extra,
});

function mkSnap({ myHp = 20, myArmor = 0, myMinions = [], oppMinions = [], weapon = null, secrets = 0, hints = [] } = {}) {
  return {
    active: true,
    isMyTurn: true,
    turn: 11,
    displayTurn: 6,
    mana: { avail: 6, max: 6, oppMax: 5 },
    me: {
      hp: myHp,
      armor: myArmor,
      handCount: 4,
      hand: [],
      minions: myMinions,
      heroPower: { name: "兹伊的力量", cost: 0, ready: true },
    },
    opp: {
      hp: 20,
      armor: 0,
      handCount: 5,
      classZh: "德鲁伊",
      minions: oppMinions,
      weapon,
      secretCount: secrets,
      secretHints: hints,
    },
  };
}

function testSecretBrief() {
  assert(oppSecretBrief({ secretCount: 0 }) === "", "0 个奥秘必须返回空串，不能留空标题");
  assert(oppSecretBrief({}) === "", "缺字段按 0 处理");

  const withHints = oppSecretBrief({ secretCount: 2, secretHints: ["法术反制", "爆炸符文"] });
  assert(withHints.includes("奥秘2个未鉴定"), `应带数量，实际：${withHints}`);
  assert(withHints.includes("法术反制"), `应带候选名，实际：${withHints}`);

  const noHints = oppSecretBrief({ secretCount: 1, secretHints: [] });
  assert(noHints.includes("别当没有"), `无候选不能沉默，实际：${noHints}`);

  const capped = oppSecretBrief({ secretCount: 5, secretHints: ["A", "B", "C", "D"] });
  assert(!capped.includes("D"), "候选名最多 3 个");
}

function testSecretInPrompts() {
  const snap = mkSnap({
    myMinions: [unit(60, "小墙", 0, 2, { taunt: true, cardId: "CATA_565" })],
    oppMinions: [unit(70, "怪A", 4, 4)],
    secrets: 2,
    hints: ["法术反制", "爆炸符文"],
  });
  const fp = buildFreePlanPrompt({
    boardSnapshot: snap,
    deckName: "Zee萨",
    oppArchetype: "克苏恩德",
    tactical: { oppHp: 20, boardFaceDamage: 0, handAndPowerDamage: 0, maxTotalDamage: 0 },
  });
  const oppLine = fp.split(/\n/).find((l) => l.includes("【敌方场】")) || "";
  assert(oppLine.includes("奥秘2个未鉴定"), `freePlan【敌方场】应透出奥秘，实际：${oppLine}`);
  assert(oppLine.includes("法术反制"), "freePlan 应带候选名");
  assert(fp.includes("【防过墙】"), "freePlan 必须注入防过墙规则");
  assert(fp.includes("防法反或爆炸符文"), "防过墙规则必须含测奥秘牌序约束");

  const la = buildLookaheadPrompt({
    boardSnapshot: snap,
    deckName: "Zee萨",
    oppArchetype: "克苏恩德",
    plan: { anchor: "", triggers: [] },
  });
  const briefLine = la.split(/\n/).find((l) => l.includes("【局面】")) || "";
  assert(briefLine.includes("奥秘2个未鉴定"), `lookahead【局面】应透出奥秘，实际：${briefLine}`);

  // 无奥秘时两处都不能出现「奥秘」字样
  const clean = mkSnap({ oppMinions: [unit(70, "怪A", 4, 4)] });
  const fp2 = buildFreePlanPrompt({
    boardSnapshot: clean,
    tactical: { oppHp: 20, boardFaceDamage: 0, handAndPowerDamage: 0, maxTotalDamage: 0 },
  });
  const la2 = buildLookaheadPrompt({ boardSnapshot: clean, plan: { anchor: "", triggers: [] } });
  assert(!fp2.includes("奥秘2个"), "无奥秘时 freePlan 不应出现奥秘计数");
  assert(!la2.includes("奥秘2个"), "无奥秘时 lookahead 不应出现奥秘计数");
}

function testIncomingThreat() {
  const foes = [unit(70, "A", 4, 4), unit(71, "B", 3, 3), unit(72, "C", 2, 2)];
  const t = oppIncomingThreat({ myMinions: [], oppMinions: foes, myHp: 8, oppHandCount: 0 });
  assert(t.boardAtk === 9, `明面场攻应为 9，实际 ${t.boardAtk}`);
  assert(t.attackFreq === 3, `攻击频率应为 3，实际 ${t.attackFreq}`);
  assert(t.lethal === true, "9 ≥ 8 应判致死");
  assert(t.wallHolds === false, "无墙时挡不住");
  assert(t.incoming >= t.boardAtk, "潜在伤害不能低于明面");

  // 风怒按 2 次、超级风怒按 3 次
  const wind = oppIncomingThreat({
    oppMinions: [unit(70, "风怒怪", 2, 3, { windfury: true }), unit(71, "超级风怒", 1, 3, { megaWindfury: true })],
    myHp: 30,
  });
  assert(wind.attackFreq === 5, `风怒2+超风怒3=5，实际 ${wind.attackFreq}`);

  // 武器也占一次频率
  const withWpn = oppIncomingThreat({ oppMinions: [unit(70, "A", 3, 3)], oppWeaponAtk: 4, myHp: 30 });
  assert(withWpn.attackFreq === 2, `1 随从 + 武器 = 2 次，实际 ${withWpn.attackFreq}`);
  assert(withWpn.boardAtk === 7, `场攻应含武器，实际 ${withWpn.boardAtk}`);

  // 频率模型：1 面 0/2 墙挡不住 3 只怪（血量池模型会误判）
  const wall = oppIncomingThreat({
    myMinions: [unit(60, "小墙", 0, 2, { taunt: true })],
    oppMinions: foes,
    myHp: 8,
  });
  assert(wall.tauntCount === 1, "墙数应为 1");
  assert(wall.wallHolds === false, "1 面墙挡不住 3 次频率");
  assert(wall.lethal === true, "仍有致死风险");

  // 墙数够时才认为挡得住
  const walls = oppIncomingThreat({
    myMinions: [unit(60, "墙1", 0, 2, { taunt: true }), unit(61, "墙2", 0, 2, { taunt: true }), unit(62, "墙3", 0, 3, { taunt: true })],
    oppMinions: foes,
    myHp: 8,
  });
  assert(walls.wallHolds === true, "3 面墙 = 3 次频率，应判挡得住");

  // 敌方空场：无威胁、不致死
  const none = oppIncomingThreat({ myMinions: [], oppMinions: [], myHp: 5 });
  assert(none.boardAtk === 0 && none.lethal === false, "空场不应误报致死");
}

function testDefenseWording() {
  const lethalSnap = mkSnap({
    myHp: 8,
    myMinions: [unit(60, "小墙", 0, 2, { taunt: true })],
    oppMinions: [unit(70, "A", 4, 4), unit(71, "B", 3, 3), unit(72, "C", 2, 2)],
  });
  const fp = buildFreePlanPrompt({
    boardSnapshot: lethalSnap,
    tactical: { oppHp: 20, boardFaceDamage: 0, handAndPowerDamage: 0, maxTotalDamage: 0 },
  });
  const arith = fp.split(/\n/).find((l) => l.includes("【算术】")) || "";
  assert(arith.includes("敌方明面"), `算术行应含敌方侧，实际：${arith}`);
  assert(arith.includes("墙挡不住多频率"), `致死且墙不够时应警示，实际：${arith}`);

  const la = buildLookaheadPrompt({
    boardSnapshot: lethalSnap,
    plan: { anchor: "", triggers: [] },
  });
  const threat = la.split(/\n/).find((l) => l.includes("【敌方威胁】")) || "";
  assert(threat.includes("明面约"), `前瞻应含敌方威胁，实际：${threat}`);
  assert(threat.includes("敌攻频3次"), `前瞻应给攻击频率，实际：${threat}`);
  assert(threat.includes("勿盲目拍小墙"), `致死且墙不够时应给硬约束，实际：${threat}`);

  // 安全局不刷警示，避免噪音
  const safe = mkSnap({ myHp: 28, oppMinions: [unit(70, "A", 2, 2)] });
  const fpSafe = buildFreePlanPrompt({
    boardSnapshot: safe,
    tactical: { oppHp: 20, boardFaceDamage: 0, handAndPowerDamage: 0, maxTotalDamage: 0 },
  });
  assert(!fpSafe.includes("墙挡不住多频率"), "非致死局不应出现致死警示");
}

function testPromptBudget() {
  const heavy = mkSnap({
    myHp: 10,
    myMinions: [
      unit(60, "墙1", 0, 2, { taunt: true, cardId: "CATA_565" }),
      unit(61, "墙2", 1, 3, { taunt: true }),
    ],
    oppMinions: [unit(70, "A", 4, 4), unit(71, "B", 3, 3), unit(72, "C", 2, 2)],
    weapon: { atk: 3, durability: 1 },
    secrets: 3,
    hints: ["法术反制", "爆炸符文", "寒冰屏障"],
  });
  const fp = buildFreePlanPrompt({
    boardSnapshot: heavy,
    deckName: "Zee萨",
    oppArchetype: "克苏恩德",
    tactical: { oppHp: 20, boardFaceDamage: 4, handAndPowerDamage: 6, maxTotalDamage: 10 },
  });
  assert(fp.length <= MAX_FREE_PROMPT_CHARS, `freePlan ${fp.length} 超过 ${MAX_FREE_PROMPT_CHARS}`);

  const la = buildLookaheadPrompt({
    boardSnapshot: heavy,
    ledgerLines: "【台账】我方已出 5 张 / 对手已出 4 张",
    plan: { anchor: "靠低费元素铺场抢脸", triggers: ["对手到5费", "我方≤15血"] },
  });
  assert(la.length <= MAX_LOOKAHEAD_PROMPT_CHARS, `lookahead ${la.length} 超过 ${MAX_LOOKAHEAD_PROMPT_CHARS}`);
}

function testMulliganTimeout() {
  assert(MULLIGAN_TIMEOUT_MS === 10000, `mulligan 超时应为 10000，实际 ${MULLIGAN_TIMEOUT_MS}`);
  const { readFileSync } = require("fs");
  const path = require("path");
  const src = readFileSync(
    path.join(__dirname, "..", "..", "..", "src", "main", "geminiClient.js"),
    "utf8"
  );
  const mulliganBlock = src.slice(src.indexOf("generateMulliganAdvice"), src.indexOf("generateLookahead"));
  assert(mulliganBlock.includes('reasoningEffort: "low"'), "mulligan 推理档必须是 low");
}

/** 构造一个只可能命中「大回合分歧」的盘面：满血、无墙、无致死，排除其他触发器干扰。 */
function bigTurnSnap({ avail = 5, costs = [2, 5, 9] } = {}) {
  return {
    active: true,
    isMyTurn: true,
    turn: 8,
    displayTurn: 4,
    mana: { avail, max: avail, oppMax: 4 },
    me: {
      hp: 30,
      armor: 0,
      handCount: costs.length,
      hand: costs.map((cost, i) => ({ id: 90 + i, name: `手牌${i}`, cost, type: "M" })),
      minions: [],
    },
    opp: { hp: 30, armor: 0, minions: [] },
  };
}

function testFreePlanThreshold() {
  assert(BIG_TURN_MANA === 5, `BIG_TURN_MANA 应为 5，实际 ${BIG_TURN_MANA}`);
  assert(BIG_TURN_PLAYABLE === 2, `BIG_TURN_PLAYABLE 应为 2，实际 ${BIG_TURN_PLAYABLE}`);

  // 5 费 + 2 张可打（2/5 费可打，9 费打不出）+ 有分歧 → 命中
  const hit = criticalReasons({
    boardSnapshot: bigTurnSnap({ avail: 5, costs: [2, 5, 9] }),
    lineCompare: { alternative: "另一条线：先解场" },
  });
  assert(
    hit.includes("大回合分歧：5费2张可打"),
    `5费2张+有分歧应触发，实际：${JSON.stringify(hit)}`
  );

  // 4 费 + 2 张可打 + 有分歧 → 不命中（费数不够）
  const lowMana = criticalReasons({
    boardSnapshot: bigTurnSnap({ avail: 4, costs: [2, 4, 9] }),
    lineCompare: { alternative: "另一条线" },
  });
  assert(
    !lowMana.some((r) => r.includes("大回合分歧")),
    `4费不应触发大回合分歧，实际：${JSON.stringify(lowMana)}`
  );

  // 5 费 + 2 张可打 + 无分歧 → 不命中（hasRealChoice 仍是硬条件）
  const noChoice = criticalReasons({
    boardSnapshot: bigTurnSnap({ avail: 5, costs: [2, 5, 9] }),
    lineCompare: null,
  });
  assert(
    !noChoice.some((r) => r.includes("大回合分歧")),
    `无分歧不应触发大回合分歧，实际：${JSON.stringify(noChoice)}`
  );

  // 5 费但只有 1 张可打 → 不命中（张数不够）
  const onePlayable = criticalReasons({
    boardSnapshot: bigTurnSnap({ avail: 5, costs: [5, 8, 9] }),
    lineCompare: { alternative: "另一条线" },
  });
  assert(
    !onePlayable.some((r) => r.includes("大回合分歧")),
    `仅1张可打不应触发，实际：${JSON.stringify(onePlayable)}`
  );

  // 旧门槛（7费3张）已不再要求：6 费 2 张也应命中，证明门槛确实降了
  const sixMana = criticalReasons({
    boardSnapshot: bigTurnSnap({ avail: 6, costs: [2, 6, 9] }),
    lineCompare: { alternative: "另一条线" },
  });
  assert(
    sixMana.includes("大回合分歧：6费2张可打"),
    `6费2张应触发（旧门槛 7 费不会），实际：${JSON.stringify(sixMana)}`
  );
}

module.exports = async function testSecretDefenseMulligan() {
  testSecretBrief();
  testSecretInPrompts();
  testIncomingThreat();
  testDefenseWording();
  testPromptBudget();
  testMulliganTimeout();
  testFreePlanThreshold();
  console.log("[61] D93 奥秘/防过墙/mulligan + D94 门槛：PASS");
};
