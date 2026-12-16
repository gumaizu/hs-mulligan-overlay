"use strict";

const { assert } = require("../helpers");
const {
  simulateTurnLines,
  simulateFromTactical,
  cloneState,
} = require("../../../src/core/turnSimulator");
const {
  COIN_HOLD_BONUS,
  HAND_CARD_BASE,
  HAND_CARD_COST_RATE,
  coinHoldWeight,
  cardHoldValue,
  handAssetValue,
  raceOf,
  synergySpecOf,
  applyPlay,
} = require("../../../src/core/turnSettle");
const {
  orderRaceSynergyPlays,
  buildExtraSimCandidates,
} = require("../../../src/core/turnSimCandidates");

/** 74. 借鉴 HearthPilot 启发式：手牌/幸运币留存资产估值 + 真实 CARDRACE 种族联动牌序。 */

const COIN = {
  id: 301,
  cardId: "GAME_005",
  name: "幸运币",
  entityName: "幸运币",
  cost: 0,
  type: "S",
  isCoinCard: true,
};
const APPRENTICE = {
  id: 46,
  cardId: "CORE_GIL_531",
  name: "女巫的学徒",
  cost: 1,
  type: "M",
  atk: 0,
  hp: 1,
  taunt: true,
  race: "BEAST",
};
const STEAM = {
  id: 57,
  cardId: "CORE_WC_042",
  name: "哀嚎蒸汽",
  cost: 1,
  type: "M",
  atk: 1,
  hp: 3,
  race: "ELEMENTAL",
  text: "在你使用一张元素牌后，获得+1攻击力。",
};
const FIREFLY = {
  id: 58,
  cardId: "CORE_UNG_809",
  name: "火羽精灵",
  cost: 1,
  type: "M",
  atk: 1,
  hp: 2,
  race: "ELEMENTAL",
  text: "战吼：将一张1/2的元素牌置入你的手牌。",
};
const BIG3 = {
  id: 70,
  cardId: "CS2_121",
  name: "强力三费",
  cost: 3,
  type: "M",
  atk: 4,
  hp: 3,
};

function snapOf({ turn = 1, displayTurn = turn, mana = 1, hand = [], minions = [], opp = [] } = {}) {
  return {
    active: true,
    isMyTurn: true,
    turn,
    displayTurn,
    mana: { avail: mana, max: Math.max(mana, 10) },
    me: { hp: 30, armor: 0, spellPower: 0, hand, minions },
    opp: { hp: 30, armor: 0, minions: opp, handCount: 4 },
  };
}

// ① 估值公式：普通手牌 2 + min(8,cost)*1.8；幸运币高一档且 T1–T3 高、随回合平滑衰减。
function testHandAssetFormula() {
  assert.strictEqual(cardHoldValue({ cost: 0 }, 1), HAND_CARD_BASE, "0 费牌 = 基础 2");
  assert.strictEqual(cardHoldValue({ cost: 2 }, 1), HAND_CARD_BASE + 2 * HAND_CARD_COST_RATE, "2 费牌 = 2+2*1.8");
  assert.strictEqual(
    cardHoldValue({ cost: 12 }, 1),
    HAND_CARD_BASE + 8 * HAND_CARD_COST_RATE,
    "费用上限 8 费，避免高费牌估值无限膨胀"
  );
  const w1 = coinHoldWeight(1);
  const w2 = coinHoldWeight(2);
  const w3 = coinHoldWeight(3);
  const w6 = coinHoldWeight(6);
  assert(w1 === 1 && w1 > w2 && w2 > w3 && w3 > w6, `权重应随回合平滑衰减：${w1}/${w2}/${w3}/${w6}`);
  assert(w6 > 0 && w6 <= 0.4, "后期仍保留少量留币价值，但明显低于前期");
  assert.strictEqual(
    cardHoldValue(COIN, 1),
    cardHoldValue({ cost: 0 }, 1) + COIN_HOLD_BONUS,
    "T1 幸运币 = 普通 0 费牌 + 满额跳费溢价"
  );
  assert(
    cardHoldValue(COIN, 1) > cardHoldValue(COIN, 4),
    "幸运币留存价值前期高于中期"
  );
  const state = {
    turn: 1,
    hand: [STEAM],
    _initialHand: [COIN, APPRENTICE, STEAM],
  };
  assert(handAssetValue(state) < 0, "打掉幸运币与女巫的学徒应记为负资产变化");
  assert.strictEqual(handAssetValue({ turn: 1, hand: [], _initialHand: [] }), 0, "无手牌变化为 0");
}

// ② 截图场景复现：T1 后手 1 费，手牌 幸运币 + 女巫的学徒(1费 0/1 BEAST) + 哀嚎蒸汽(1费 1/3 ELEMENTAL)。
//    交币双下换来的 0/1 杂毛场面增量低于「留币 + 留牌」资产价值 → 最优必须是保留幸运币单下随从。
function testT1RetainCoinScenario() {
  const snap = snapOf({ turn: 1, displayTurn: 1, mana: 1, hand: [COIN, APPRENTICE, STEAM] });
  const res = simulateTurnLines(
    snap,
    [
      { id: "coin-both", label: "交币双下", plays: [COIN, APPRENTICE, STEAM], attack: "trade" },
      { id: "steam-only", label: "单下哀嚎蒸汽", plays: [STEAM], attack: "trade" },
      { id: "apprentice-only", label: "单下女巫的学徒", plays: [APPRENTICE], attack: "trade" },
    ],
    {}
  );
  assert(res && res.bestLine, "T1 场景应有推演结果");
  const names = res.bestLine.plays.map((p) => p.name);
  assert(
    !names.includes("幸运币"),
    `T1 最优推荐必须保留幸运币，实际 ${names.join("→")}`
  );
  assert(
    names.length === 1 && (names[0] === "哀嚎蒸汽" || names[0] === "女巫的学徒"),
    `T1 最优应单出一张随从，实际 ${names.join("→")}`
  );
  assert.strictEqual(names[0], "哀嚎蒸汽", "同费时 1/3 哀嚎蒸汽场面优于 0/1 女巫的学徒");
  const coinLine = res.lines.find((l) => l.id === "coin-both");
  assert(coinLine && coinLine.score < res.score, `交币双下(${coinLine && coinLine.score})必须低于保留单下(${res.score})`);

  // 端到端：tactical 主方案要交币双下，模拟器自动补出「保留幸运币单下」候选并选中它。
  const tac = {
    hasLethal: false,
    playSuggestion: {
      summary: "跳币双下",
      plan: { plays: [COIN, APPRENTICE, STEAM] },
      alternatives: [],
    },
  };
  const sim = simulateFromTactical(snap, tac, {});
  assert(sim && sim.bestLine, "端到端应能推演");
  assert(
    !sim.bestLine.plays.some((p) => p.name === "幸运币"),
    `端到端也不得推荐交幸运币，实际 ${sim.bestLine.plays.map((p) => p.name).join("→")}`
  );
  assert(
    sim.bestLine.plays.length === 1 && sim.bestLine.plays[0].name === "哀嚎蒸汽",
    `端到端应推荐单下哀嚎蒸汽，实际 ${sim.bestLine.plays.map((p) => p.name).join("→")}`
  );
  const extras = buildExtraSimCandidates(snap, [COIN, APPRENTICE, STEAM], {});
  assert(
    extras.some((e) => e.id === "hold-coin" && !e.plays.some((p) => p.name === "幸运币")),
    "手牌有币且路线交币时应补出保留幸运币单下候选"
  );
}

// ③ 正常跳费不误伤：T2 后手 2 费，手牌 幸运币 + 强力 3 费随从（无 2 费牌）→ 仍应推荐跳币上 3 费。
function testT2RampStillWorks() {
  const snap = snapOf({ turn: 3, displayTurn: 2, mana: 2, hand: [COIN, BIG3] });
  const res = simulateTurnLines(
    snap,
    [
      { id: "coin-ramp", label: "跳币上3费", plays: [COIN, BIG3], attack: "trade" },
      { id: "hold", label: "保留手牌", hold: true, plays: [], attack: "trade" },
    ],
    {}
  );
  assert(res && res.bestLine.id === "coin-ramp", `T2 强力 3 费应正常跳币，实际 ${res && res.bestLine.id}`);
  assert.strictEqual(res.bestLine.plays[0].name, "幸运币", "跳费路线应币先行");
  assert.strictEqual(res.bestLine.plays[1].name, "强力三费", "跳费后应打出 3 费核心");
  assert(res.score > 0, `正常跳费路线应显著为正分，实际 ${res.score}`);

  // 解场场景：敌方有高威胁 2/3，2 费寒冰箭直接解掉，不应被留币估值拦住。
  const bolt = { id: 80, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S", damage: 3 };
  const snapClear = snapOf({
    turn: 5,
    displayTurn: 3,
    mana: 2,
    hand: [COIN, bolt],
    opp: [{ id: 9, name: "高威胁", atk: 6, hp: 3, rem: 0 }],
  });
  const clear = simulateTurnLines(
    snapClear,
    [
      { id: "clear", label: "寒冰箭解场", plays: [bolt], attack: "trade" },
      { id: "hold", label: "保留手牌", hold: true, plays: [], attack: "trade" },
    ],
    {}
  );
  assert(clear && clear.bestLine.id === "clear", "关键解场收益应高于留牌资产价值");
}

// ④ 真实元素联动：同回合同时打出哀嚎蒸汽与火羽精灵 → 顺序必须是哀嚎蒸汽 → 火羽精灵，且结算后哀嚎蒸汽 +1 攻。
function testElementalSynergyOrder() {
  assert.strictEqual(raceOf(STEAM), "ELEMENTAL", "哀嚎蒸汽真实种族应为 ELEMENTAL");
  assert.strictEqual(raceOf(APPRENTICE), "BEAST", "女巫的学徒真实种族应为 BEAST");
  assert.strictEqual(raceOf(FIREFLY), "ELEMENTAL", "火羽精灵真实种族应为 ELEMENTAL");
  assert.deepStrictEqual(
    synergySpecOf(STEAM, null),
    { race: "ELEMENTAL", atk: 1, hp: 0 },
    "哀嚎蒸汽触发条件应解析为 ELEMENTAL +1攻"
  );
  assert.strictEqual(synergySpecOf(APPRENTICE, null), null, "女巫的学徒不是种族触发随从");

  // 纯牌序：输入火羽精灵在前，也应把触发器哀嚎蒸汽移到触发源之前。
  const ordered = orderRaceSynergyPlays([FIREFLY, STEAM], null);
  assert.deepStrictEqual(
    ordered.map((p) => p.name),
    ["哀嚎蒸汽", "火羽精灵"],
    `元素联动应先下触发器再下触发源，实际 ${ordered.map((p) => p.name).join("→")}`
  );

  // 跨种族不误判：BEAST 女巫的学徒不是元素触发源，不得因「哀嚎蒸汽」而改写顺序或加攻。
  const cross = orderRaceSynergyPlays([APPRENTICE, STEAM], null);
  assert.deepStrictEqual(
    cross.map((p) => p.name),
    ["女巫的学徒", "哀嚎蒸汽"],
    "无真实 ELEMENTAL 触发源时不得改写牌序"
  );
  const snapCross = snapOf({ turn: 1, displayTurn: 1, mana: 2, hand: [APPRENTICE, STEAM] });
  const stCross = cloneState(snapCross);
  applyPlay(stCross, STEAM);
  applyPlay(stCross, APPRENTICE);
  const crossSteam = stCross.me.minions.find((m) => m.name === "哀嚎蒸汽");
  assert(crossSteam && crossSteam.atk === 1, `BEAST 不得触发元素联动，实际攻击力 ${crossSteam && crossSteam.atk}`);

  // 端到端模拟器：手牌顺序 [火羽精灵, 哀嚎蒸汽]，输出顺序应被纠正。
  const snap = snapOf({ turn: 1, displayTurn: 1, mana: 2, hand: [FIREFLY, STEAM] });
  const sim = simulateTurnLines(
    snap,
    [{ id: "synergy", label: "元素联动", plays: [FIREFLY, STEAM], attack: "trade" }],
    {}
  );
  assert(sim && sim.bestLine, "元素联动路线应可推演");
  assert.deepStrictEqual(
    sim.bestLine.plays.map((p) => p.name),
    ["哀嚎蒸汽", "火羽精灵"],
    `推演输出顺序应为 哀嚎蒸汽→火羽精灵，实际 ${sim.bestLine.plays.map((p) => p.name).join("→")}`
  );

  // 结算验证：先下哀嚎蒸汽，再下 ELEMENTAL 火羽精灵 → 哀嚎蒸汽攻击力 1 → 2。
  const st = cloneState(snap);
  applyPlay(st, STEAM);
  const before = st.me.minions.find((m) => m.name === "哀嚎蒸汽");
  assert(before && before.atk === 1, "哀嚎蒸汽初始攻击力应为 1");
  applyPlay(st, FIREFLY);
  const after = st.me.minions.find((m) => m.name === "哀嚎蒸汽");
  assert(after && after.atk === 2, `火羽精灵入场后哀嚎蒸汽应 +1 攻到 2，实际 ${after && after.atk}`);
  assert.strictEqual(
    st.me.minions.filter((m) => m.name === "哀嚎蒸汽").length,
    1,
    "联动加攻不得复制随从"
  );

  // 反向顺序对照：先火羽精灵后哀嚎蒸汽（不按联动牌序）不会让哀嚎蒸汽吃到自己的战吼。
  const stRev = cloneState(snap);
  applyPlay(stRev, FIREFLY);
  applyPlay(stRev, STEAM);
  const revSteam = stRev.me.minions.find((m) => m.name === "哀嚎蒸汽");
  assert(revSteam && revSteam.atk === 1, `哀嚎蒸汽不得触发自身，实际 ${revSteam && revSteam.atk}`);
}

module.exports = async function testCoinRetentionAndSynergyOrder() {
  console.log("\n[74] 手牌/幸运币留存资产估值 + 真实 CARDRACE 种族联动牌序");
  testHandAssetFormula();
  console.log("  [PASS] 手牌估值公式 + 幸运币 T1–T3 溢价与平滑衰减");
  testT1RetainCoinScenario();
  console.log("  [PASS] 截图场景：T1 交币双下输给保留幸运币单下哀嚎蒸汽（含端到端补候选）");
  testT2RampStillWorks();
  console.log("  [PASS] 正常跳费不误伤：T2 幸运币上 3 费强力随从 / 关键解场仍优先");
  testElementalSynergyOrder();
  console.log("  [PASS] 元素联动：哀嚎蒸汽→火羽精灵 牌序 + 结算 +1 攻；BEAST 跨种族零误判");
};
