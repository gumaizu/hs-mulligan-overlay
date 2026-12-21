"use strict";

const { assert } = require("../helpers");
const {
  MAX_WATCH_OUT_CHARS,
  buildFreePlanPrompt,
  parseFreePlanResponse,
} = require("../../../src/core/freePlan");
const { maybeRunFreePlan } = require("../../../src/main/freePlanCoach");

/** 147. 云端专属预警 watch_out：Prompt 含协议、解析截断/缺省空串、状态透传。 */

const CFG = {
  model: "gemini-4-hydrogen",
  provider: { provider: "gemini", configured: true },
};

function snap() {
  return {
    active: true,
    isMyTurn: true,
    turn: 7,
    displayTurn: 7,
    mana: { avail: 5, max: 10, oppMax: 4 },
    me: {
      hp: 10,
      armor: 0,
      hand: [{ id: 1, cardId: "CARD_1", name: "奥术智慧", cost: 2, type: "S" }],
      handCount: 1,
      minions: [],
      heroPower: { cost: 2, ready: true },
    },
    opp: { hp: 30, armor: 0, minions: [], max: 4, classZh: "法师" },
  };
}

const playStep = () => ({ kind: "play", name: "奥术智慧", entityId: 1 });
const legal = [playStep()];

function stubCtrl(responses) {
  const states = [];
  let cursor = 0;
  const ctrl = {
    _runToken: 1,
    _state: { status: "idle" },
    _cache: new Map(),
    cloudClient: {
      configure() {},
      cancelInFlight() {},
      async generateFreePlan() {
        return responses[cursor++];
      },
    },
    gamePlan: {
      snapshot: () => ({ anchor: "铺场抢血", triggers: ["对手到5费"], nextTurnPlan: "下回合解场" }),
      promptText: () => "【锚点】铺场抢血\n【前瞻】下回合解场",
    },
    _emitState(next) {
      states.push(next);
      this._state = next;
    },
  };
  return { ctrl, states };
}

function run(args) {
  return maybeRunFreePlan({
    cfg: CFG,
    signature: "sig-1",
    runToken: 1,
    plan: { mode: "full" },
    anchorLines: "【锚点】铺场抢血\n【前瞻】下回合解场",
    silent: true,
    ...args,
  });
}

module.exports = async function testWatchOut() {
  const p = buildFreePlanPrompt({ boardSnapshot: snap() });
  assert(p.includes('"watch_out"'), "自由规划 Prompt 应包含可选 watch_out 字段");
  const w = parseFreePlanResponse(
    JSON.stringify({ steps: [playStep()], reason: "先过牌", watch_out: "  防下回合6费\n暴风雪，别铺满  " })
  );
  assert(w && w.watchOut === "防下回合6费 暴风雪，别铺满", "watch_out 应清洗空白并透传");
  const wLong = parseFreePlanResponse(
    JSON.stringify({ steps: [playStep()], reason: "", watch_out: "警".repeat(60) })
  );
  assert(wLong && wLong.watchOut.length === MAX_WATCH_OUT_CHARS, "watch_out 超长应截断");
  const wMiss = parseFreePlanResponse(JSON.stringify({ steps: [playStep()], reason: "" }));
  assert(wMiss && wMiss.watchOut === "", "缺 watch_out 不得判废");

  const { ctrl, states } = stubCtrl([
    { ok: true, status: "ready", advice: { steps: legal, reason: "ok", watchOut: "防烈焰风暴" }, latencyMs: 90, model: "gemini-4-hydrogen" },
  ]);
  await run({ ctrl, ctx: { boardSnapshot: snap() } });
  const ready = states.find((s) => s.status === "ready");
  assert(ready && ready.watchOut === "防烈焰风暴", "freePlanCoach 应透传 watchOut 到状态");
  console.log("  [PASS] 云端专属预警 watch_out：Prompt 协议 / 解析截断 / 状态透传");
};
