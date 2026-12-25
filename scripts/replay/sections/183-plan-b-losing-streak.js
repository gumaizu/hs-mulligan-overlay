"use strict";

const fs = require("fs");
const path = require("path");
const { assert } = require("../helpers");
const {
  POSTURE_TWO_TURN_LETHAL,
  POSTURE_TEMPO,
  buildPostureLine,
  attachPosture,
  detectPlanBAlert,
} = require("../../../src/core/tacticalPosture");

const eq = assert.strictEqual;

function testTriggers() {
  const alert = detectPlanBAlert({ winRateHistory: [0.65, { winRate: 0.55 }, 0.4] });
  assert(alert && alert.active === true, "3 连跌应触发 active:true");
  eq(alert.from, 0.65);
  eq(alert.to, 0.4);
  assert(Math.abs(alert.drop - 0.25) < 1e-9, "drop 应为 w0-w2");
  eq(alert.text, "胜率连跌(65%→40%)，稳打易输，考虑止损切 Plan B");

  // 超过 3 点时只取最近 3 个有效胜率点；无效点（null/NaN/越界/非数值）跳过，0 是有效值。
  const mixed = detectPlanBAlert({
    winRateHistory: [0.9, 0.8, null, 0.7, "bad", 0.58, { winRate: 0.49 }, { winRate: NaN }, -0.2, 1.5, 0.4],
  });
  assert(mixed && mixed.from === 0.58 && mixed.to === 0.4, `应只取末 3 个有效点，实际 ${JSON.stringify(mixed)}`);

  // 恰好 0.15 累计跌幅（0.61-0.46 有浮点误差，改用 0.59→0.44）应触发；14 个百分点不触发。
  const edge = detectPlanBAlert({ winRateHistory: [{ winRate: 0.59 }, { winRate: 0.52 }, { winRate: 0.44 }] });
  assert(edge && Math.abs(edge.drop - 0.15) < 1e-9, "0.59→0.44 整边界应触发");
  eq(detectPlanBAlert({ winRateHistory: [0.50, 0.47, 0.44] }), null);
}

function testShortCircuitAndNoFalsePositive() {
  const hist = [0.65, 0.55, 0.4];
  eq(detectPlanBAlert({ winRateHistory: hist, tactical: { hasLethal: true } }), null);
  eq(detectPlanBAlert({ winRateHistory: hist, posture: { code: POSTURE_TWO_TURN_LETHAL } }), null);

  // 高位回调末点 >=0.45 不触发（含恰好 0.45）。
  eq(detectPlanBAlert({ winRateHistory: [0.8, 0.7, 0.45] }), null);
  eq(detectPlanBAlert({ winRateHistory: [0.85, 0.65, 0.5] }), null);
  // 非严格连跌（持平/回升）或跌幅不足不触发。
  eq(detectPlanBAlert({ winRateHistory: [0.6, 0.6, 0.3] }), null);
  eq(detectPlanBAlert({ winRateHistory: [0.6, 0.35, 0.4] }), null);
}

function testEmptyOrInsufficient() {
  for (const input of [undefined, null, {}, { winRateHistory: null }, { winRateHistory: "0.6,0.5,0.3" }]) {
    eq(detectPlanBAlert(input), null);
  }
  for (const h of [[], [0.6], [0.6, 0.45], [0.6, null, NaN, 1.2, { winRate: "0.5" }]]) {
    eq(detectPlanBAlert({ winRateHistory: h }), null);
  }
}

function testLegacyCompatibility() {
  const posture = { code: POSTURE_TEMPO, label: "运营" };
  const legacyHead = "【战术 · 运营】按节奏运营：该换的换、该站场的站场。";
  eq(buildPostureLine(posture), legacyHead);
  eq(buildPostureLine(posture, ""), legacyHead);
  eq(buildPostureLine(posture, "防AOE"), `${legacyHead} 防关键回合：防AOE`);
  eq(buildPostureLine(null, "防AOE", { text: "X" }), "");

  const alert = detectPlanBAlert({ winRateHistory: [0.65, 0.55, 0.4] });
  eq(buildPostureLine(posture, "", alert), `${legacyHead} ${alert.text}`);
  eq(
    buildPostureLine(posture, "防AOE", alert),
    `${legacyHead} 防关键回合：防AOE ${alert.text}`
  );
  eq(buildPostureLine(posture, "防AOE", {}), `${legacyHead} 防关键回合：防AOE`);

  const t1 = { hasLethal: false };
  eq(attachPosture(t1, posture), t1);
  assert(!("planBAlert" in t1), "未传 planBAlert 时不得新增 tactical.planBAlert 字段");
  attachPosture(t1, posture, null);
  assert(!("planBAlert" in t1), "planBAlert 为 null 时不得挂字段");
  eq(attachPosture(t1, posture, alert), t1);
  eq(t1.planBAlert, alert);
  eq(t1.posture.code, POSTURE_TEMPO);
  eq(attachPosture(null, posture, alert), null);

  const root = path.join(__dirname, "../../..");
  const coreBytes = fs.statSync(path.join(root, "src/core/tacticalPosture.js")).size;
  const selfBytes = fs.statSync(__filename).size;
  assert(coreBytes <= 20000 && selfBytes <= 20000, `单文件须 <=20KB，实际 core=${coreBytes} self=${selfBytes}`);
}

function testRendererStateWiring() {
  const { createRendererState } = require("../../../src/main/rendererState");
  const { derivePosture, buildKeyTurnWarning } = require("../../../src/core/tacticalPosture");
  let gameId = "g1";
  const preds = [0.65, 0.55, 0.4, 0.7];
  let idx = 0;
  let calls = 0;
  const rs = createRendererState({
    state: { parser: { getState: () => ({ gameId }), getBoardState: () => ({}) } },
    CLASS_COLORS: {},
    evaluateBoard: () => ({}),
    derivePosture,
    buildKeyTurnWarning,
    attachPosture,
    predictWinRate: () => { calls += 1; return preds[idx++] ?? 0.7; },
  });
  const mkSnap = (turn) => ({ active: true, isMyTurn: true, turn, mana: { avail: turn, max: turn }, me: { hp: 25, armor: 0, hand: [], minions: [] }, opp: { hp: 25, armor: 0, minions: [] } });
  const t1 = { active: true, isMyTurn: true };
  rs.withPosture(t1, { boardSnapshot: mkSnap(1) });
  rs.withPosture(t1, { boardSnapshot: mkSnap(1) }); // 同回合去重
  eq(calls, 1);
  assert(!t1.planBAlert, "不足 3 回合不应触发");

  const t2 = { active: true, isMyTurn: true };
  rs.withPosture(t2, { boardSnapshot: mkSnap(2) });
  const t3 = { active: true, isMyTurn: true };
  rs.withPosture(t3, { boardSnapshot: mkSnap(3) });
  eq(calls, 3);
  assert(t3.planBAlert && t3.planBAlert.active === true, "连跌 3 回合应挂 tactical.planBAlert");
  assert(buildPostureLine(t3.posture, "", t3.planBAlert).includes("Plan B"), "buildPostureLine 应带 Plan B");

  const tLethal = { active: true, isMyTurn: true, hasLethal: true };
  rs.withPosture(tLethal, { boardSnapshot: mkSnap(3) });
  assert(!tLethal.planBAlert, "有斩杀必须压住 Plan B 提示");

  gameId = "g2"; // 新对局重置历史
  const tNew = { active: true, isMyTurn: true };
  rs.withPosture(tNew, { boardSnapshot: mkSnap(1) });
  eq(calls, 4);
  assert(!tNew.planBAlert, "新对局应重置胜率历史");
}

module.exports = async function section183() {
  console.log("\n=== 183. Plan B 胜率连跌提醒（触发/短路/不误报/空入参/旧兼容/主流程接线）断言 ===");
  testTriggers();
  testShortCircuitAndNoFalsePositive();
  testEmptyOrInsufficient();
  testLegacyCompatibility();
  testRendererStateWiring();
  console.log("  [PASS] detectPlanBAlert 阈值与短路 + buildPostureLine/attachPosture 向后兼容 + rendererState 接线 + 体积红线");
};
