"use strict";

const { assert } = require("../helpers");
const { scoreEndOfTurn } = require("../../../src/core/turnScoring");
const { validatePlan } = require("../../../src/core/planValidator");
const { featuresFromActions } = require("../../../src/core/preferenceCollector");
const { buildPositioningHint } = require("../../../src/core/positioningHint");
const { CoachController } = require("../../../src/main/coachController");
const { planCoachRequest } = require("../../../src/main/coachDispatch");
const { maybeRunFreePlan } = require("../../../src/main/freePlanCoach");

/** 171. 圣光罗盘体检 5 条最小修法回归（prefMana / reset / recordTurn / planValidator / positioningHint）。 */

const makeCfg = () => {
  const cfg = { aiCoachEnabled: true, aiCoachAutoTrigger: false, aiCoachModel: "qwen2.5:3b" };
  return { getAll: () => cfg, get: (k) => cfg[k] };
};

const makeLocal = () => ({
  baseUrl: "",
  model: "qwen2.5:3b",
  configure() {},
  cancelInFlight() {},
  async generateCoachAdvice() {
    return { ok: false, status: "offline", latencyMs: 0, model: "qwen2.5:3b" };
  },
});

function criticalSnap(turn) {
  return {
    active: true,
    isMyTurn: true,
    turn,
    displayTurn: turn,
    mana: { avail: 4, max: 7, oppMax: 6 },
    me: {
      hp: 10,
      armor: 0,
      spellPower: 0,
      handCount: 4,
      hand: [
        { id: 1, cardId: "CS2_029", name: "火球术", cost: 4, type: "S", damage: 6 },
        { id: 2, cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S", damage: 3, text: "对一个角色造成3点伤害，并使其冻结。" },
        { id: 3, cardId: "CS2_023", name: "奥术智慧", cost: 3, type: "S" },
        { id: 4, cardId: "EX1_289", name: "寒冰屏障", cost: 3, type: "S" },
      ],
      minions: [{ id: 11, name: "水元素", atk: 3, hp: 6, rem: 1, canHitFace: true }],
      heroPower: { cost: 2, ready: true },
    },
    opp: { hp: 14, armor: 0, classZh: "猎人", minions: [{ id: 21, name: "苔原犀牛", atk: 5, hp: 2 }] },
  };
}

module.exports = async function testHealthFixRegressions() {
  console.log("\n=== 171. 体检 5 条最小修法回归 ===");

  // 1a) prefMana 符号：特征 mana=余费，偏好系数越高越应压低「打满法力」得分
  {
    const state = {
      opp: { hp: 30, armor: 0, minions: [] },
      me: { hp: 30, armor: 0, minions: [] },
      hand: [],
      mana: 0,
      _manaStart: 10,
    };
    const low = scoreEndOfTurn(state, { prefMana: 0.7 });
    const mid = scoreEndOfTurn(state, { prefMana: 1 });
    const high = scoreEndOfTurn(state, { prefMana: 1.3 });
    assert(low > mid && mid > high, `prefMana 应反向施加：${low}/${mid}/${high}`);
    console.log("  [PASS] prefMana：偏好省费时降低打满法力得分");
  }

  // 1b) 新怪 name 匹配：只给 entityId 的出牌/攻击动作也能在特征结算里命中新随从
  {
    const snap = {
      active: true,
      isMyTurn: true,
      turn: 8,
      displayTurn: 4,
      mana: { avail: 5, max: 5 },
      me: {
        hp: 25,
        armor: 0,
        spellPower: 0,
        hand: [{ id: 90, cardId: "CARD_90", name: "小野猪", cost: 1, type: "M", atk: 2, hp: 1, charge: true }],
        minions: [],
      },
      opp: { hp: 20, armor: 0, minions: [] },
    };
    const check = validatePlan({
      boardSnapshot: snap,
      actions: [
        { kind: "play", entityId: 90 },
        { kind: "attack", entityId: 90, target: "face" },
      ],
    });
    assert(check.ok && check.actions[1].resolvedName === "小野猪", `新怪攻击应带 resolvedName：${JSON.stringify(check.actions[1])}`);
    const feat = featuresFromActions(snap, check.actions);
    assert(feat.face === 0.133 && feat.presence === 0.1, `新怪按 name 匹配后应计入打脸与场攻：${JSON.stringify(feat)}`);
    console.log("  [PASS] preferenceCollector：新怪按 name 匹配可正确结算攻击特征");
  }

  // 2a) reset：递增 _runToken + 清空 _turnPlays
  {
    const ctrl = new CoachController({ configStore: makeCfg(), ollamaClient: makeLocal() });
    const before = ctrl._runToken;
    ctrl.recordPlay(5, { name: "愤怒" });
    assert(ctrl._turnPlays.length === 1, "recordPlay 应先记下出牌");
    ctrl.reset();
    assert(ctrl._runToken === before + 1, `reset 必须递增 _runToken：${before} -> ${ctrl._runToken}`);
    assert(ctrl._turnPlays.length === 0, "reset 必须清空 _turnPlays");
    ctrl.dispose();
    console.log("  [PASS] reset：递增 _runToken 且清空 _turnPlays");
  }

  // 2b) free_plan cancelled 返回 true，不再回落到 D83
  {
    const ctrl = {
      cloudClient: { generateFreePlan: async () => ({ ok: false, status: "cancelled", latencyMs: 5 }) },
      _state: {},
      _runToken: 1,
      _cache: new Map(),
      telemetry: null,
      _emitState(s) {
        this._state = s;
      },
      getState() {
        return this._state;
      },
    };
    const handled = await maybeRunFreePlan({
      ctrl,
      ctx: { boardSnapshot: criticalSnap(5), gameId: "g1" },
      cfg: { model: "m", provider: { provider: "gemini", configured: true } },
      signature: "sig",
      runToken: 1,
      plan: { mode: "full" },
      localSteps: ["打出 火球术"],
      silent: true,
    });
    assert(handled === true, "cancelled 应返回 true 交回终止，不得再落 D83");
    console.log("  [PASS] freePlanCoach：cancelled 返回 true 不回落 D83");
  }

  // 3a) recordTurn：用 displayTurn 且透传 boardSnapshot
  {
    let got = null;
    const boardSnapshot = criticalSnap(5);
    boardSnapshot.turn = 9;
    planCoachRequest({
      ctx: { boardSnapshot, gameId: "g1", oppArchetype: "快攻猎", deckProfile: { speed: "tempo" } },
      turnSim: { lines: [{ id: "A", plays: [{ name: "火球术" }] }] },
      lineCompare: null,
      prefs: {
        recordTurn: (a) => {
          got = a;
        },
      },
    });
    assert(got && got.turn === 5, `recordTurn 应使用 displayTurn：${got && got.turn}`);
    assert(got.boardSnapshot === boardSnapshot, "recordTurn 应透传 boardSnapshot 作基线");
    console.log("  [PASS] recordTurn：使用 displayTurn 并透传 boardSnapshot");
  }

  // 3b) 延后 observeTurn：同回合不提前结算，翻页才拿整回合出牌比对
  {
    const ctrl = new CoachController({ configStore: makeCfg(), ollamaClient: makeLocal() });
    const calls = [];
    const orig = ctrl._prefs.observeTurn.bind(ctrl._prefs);
    ctrl._prefs.observeTurn = (a) => {
      calls.push(a);
      return orig(a);
    };
    const idle = (displayTurn) => ({
      active: true,
      isMyTurn: false,
      turn: displayTurn * 2 - 1,
      displayTurn,
      mana: { avail: 0, max: 0 },
      me: { hp: 30, armor: 0, hand: [], minions: [] },
      opp: { hp: 30, armor: 0, minions: [] },
    });
    ctrl.recordPlay(5, { name: "愤怒" });
    ctrl.onBoardUpdate({ gameId: "g1", boardSnapshot: idle(5) });
    assert(calls.length === 0 && ctrl._turnPlays.length === 1, "同回合内不得提前 observeTurn");
    ctrl.onBoardUpdate({ gameId: "g1", boardSnapshot: idle(6) });
    assert(
      calls.length === 1 && calls[0].turn === 5 && calls[0].plays[0].name === "愤怒" && ctrl._turnPlays.length === 0,
      "翻页后才结算上一回合出牌"
    );
    ctrl.dispose();
    console.log("  [PASS] observeTurn：延后到回合翻页再比对");
  }

  // 4) planValidator：英雄按 heroAtk 结算嘲讽；0攻英雄出牌后仍禁止攻击
  {
    const snap = {
      active: true,
      isMyTurn: true,
      turn: 8,
      displayTurn: 4,
      mana: { avail: 2, max: 5 },
      me: {
        hp: 25,
        armor: 0,
        atk: 0,
        weapon: { name: "炽炎战斧", atk: 3 },
        hand: [],
        minions: [{ id: 11, name: "小兵", atk: 2, hp: 1, rem: 1 }],
      },
      opp: { hp: 20, armor: 0, minions: [{ id: 41, name: "嘲讽卫士", atk: 0, hp: 3, taunt: true }] },
    };
    const killed = validatePlan({
      boardSnapshot: snap,
      actions: [
        { kind: "attack", name: "我方英雄", target: "嘲讽卫士" },
        { kind: "attack", name: "小兵", target: "face" },
      ],
    });
    assert(killed.ok, `英雄用武器击杀嘲讽后应放行打脸：${killed.reason}`);
    const zero = {
      ...snap,
      me: { ...snap.me, atk: 0, weapon: null, hand: [{ id: 1, cardId: "X", name: "奥术智慧", cost: 1, type: "S" }] },
      opp: { hp: 20, armor: 0, minions: [] },
    };
    const bad = validatePlan({
      boardSnapshot: zero,
      actions: [
        { kind: "play", name: "奥术智慧" },
        { kind: "attack", name: "我方英雄", target: "face" },
      ],
    });
    assert(!bad.ok && bad.reason.includes("攻击力为0"), `0攻英雄出牌后仍不得攻击：${bad.reason}`);
    console.log("  [PASS] planValidator：英雄按 heroAtk 结算嘲讽，0攻英雄禁止攻击");
  }

  // 5) positioningHint：只扫随从与光环
  {
    const spell = {
      active: true,
      isMyTurn: true,
      me: {
        hp: 25,
        hand: [{ id: 1, name: "顺劈斩", type: "S", text: "对一个随从及其相邻的随从造成2点伤害。" }],
        minions: [{ id: 2, name: "雪人", atk: 4, hp: 5 }],
      },
      opp: { hp: 25, minions: [] },
    };
    assert(buildPositioningHint(spell) === "", "非随从牌提到相邻不应触发站位提示");
    const trigger = {
      active: true,
      isMyTurn: true,
      me: {
        hp: 25,
        hand: [],
        minions: [
          { id: 1, name: "小兵甲", atk: 2, hp: 2, text: "每当你使用一张随从牌，获得+1/+1。" },
          { id: 2, name: "小兵乙", atk: 1, hp: 1 },
          { id: 3, name: "小兵丙", atk: 1, hp: 1 },
        ],
      },
      opp: { hp: 25, minions: [] },
    };
    assert(buildPositioningHint(trigger) === "", "触发词随从不应被当核心怪");
    const aura = {
      ...trigger,
      me: {
        ...trigger.me,
        minions: [{ ...trigger.me.minions[0], text: "光环：你的其他随从获得+1/+1。" }, ...trigger.me.minions.slice(1)],
      },
    };
    assert(buildPositioningHint(aura).includes("核心怪"), "光环随从应触发核心怪提醒");
    console.log("  [PASS] positioningHint：只扫随从与光环，忽略法术相邻文本与触发词");
  }
};
