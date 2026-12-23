"use strict";

// 146. 极简置顶计数器（复用 slotStrip 窗口）：数据提取、几何居中、优先级与零阴影守卫。
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const {
  COUNTER_STRIP_HEIGHT,
  COUNTER_TOP_GAP,
  buildCounterStripData,
  computeCounterFrame,
} = require("../../../src/core/counterStrip");
const { createWindowRestore } = require("../../../src/main/windowRestore");
const { layoutFor, computeStripFrame, clampFrameToBounds, COMPACT_STRIP_HEIGHT } = require("../../../src/core/choiceSlots");

const ROOT = path.join(__dirname, "../../..");
const eq = assert.strictEqual;

function testGuards() {
  const csPath = path.join(ROOT, "src/core/counterStrip.js");
  const cssPath = path.join(ROOT, "src/renderer/slotStrip.css");
  const jsPath = path.join(ROOT, "src/renderer/slotStrip.js");
  assert(fs.statSync(csPath).size <= 5500, "counterStrip.js 超过 5500B");
  assert(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(csPath, "utf8")));
  const css = fs.readFileSync(cssPath, "utf8");
  assert(!/box-shadow\s*:/i.test(css.replace(/box-shadow\s*:\s*none/gi, "")), "slotStrip.css 不得使用 box-shadow");
  assert(css.includes(".counter-bar") && css.includes(".counter-pill"), "缺少计数器样式");
  const js = fs.readFileSync(jsPath, "utf8");
  assert(js.includes("counterBarHtml") && js.includes("counter-mode"), "slotStrip.js 未接入 counter 渲染");
  assert(js.includes("coachBarHtml") && js.includes("coach-mode") && js.includes("改判") && js.includes("确认"), "slotStrip.js 未接入 coach 渲染");
  assert(js.includes("coachLoadingHtml") && js.includes("云端思考中") && js.includes("clearInterval"), "slotStrip.js 未接入 loading ETA 与定时器清理");
  assert(css.includes(".coach-bar") && css.includes(".coach-step") && css.includes(".coach-verdict.is-revised"), "缺少步骤条样式");
  assert(css.includes(".coach-loading-text") && css.includes(".coach-refreshing"), "缺少 loading/refreshing 样式");
}

function makeBoard(overrides = {}) {
  return {
    active: true,
    isMyTurn: true,
    turn: 6,
    me: {
      hp: 24,
      armor: 4,
      handCount: 8,
      minions: [{ atk: 5, hp: 5 }, { atk: 4, hp: 3 }],
      activeQuestDetails: [{ cardId: "Q1", name: "禁忌序列", progress: 3, total: 8, isSideQuest: false }],
    },
    opp: {
      hp: 9,
      armor: 0,
      handCount: 5,
      minions: [{ atk: 6, hp: 4 }],
    },
    ...overrides,
  };
}

function testDataAndGeometry() {
  eq(buildCounterStripData(null), null, "空快照应返回 null");
  eq(buildCounterStripData({ active: false }), null, "非对局中应返回 null");

  const snap = {
    boardSnapshot: makeBoard(),
    overlayIntel: {
      oppHand: { handCount: 5, hasCoin: true, staleHoldCount: 2 },
      oppSecrets: [{ entityId: 9, candidateCount: 2 }],
      graveyard: { opp: { minionCount: 4 } },
    },
  };
  const d = buildCounterStripData(snap);
  assert(d && d.kind === "counter", "应返回 kind=counter");
  const byId = new Map(d.items.map((x) => [x.id, x]));
  eq(byId.get("my-atk").tone, "good", "我攻=9 >= 敌血=9 应标斩杀 good");
  assert(byId.get("my-atk").value.includes("斩"), "斩杀文案应包含 斩");
  eq(byId.get("opp-atk").tone, "neutral", "敌攻=6 < 我甲血=28");
  eq(byId.get("opp-hand").value, "5·币·滞2");
  eq(byId.get("opp-hand").tone, "warn");
  eq(byId.get("my-hand").label, "爆牌");
  eq(byId.get("secret").value, "1");
  eq(byId.get("gy").value, "4");
  eq(byId.get("quest").value, "3/8");

  const frame = computeCounterFrame({
    gameRect: { x: 0, y: 0, width: 1920, height: 1080 },
    itemCount: d.items.length,
  });
  eq(frame.maxHeight, COUNTER_STRIP_HEIGHT);
  eq(frame.bottom - frame.maxHeight, COUNTER_TOP_GAP);
  eq(Math.round(frame.x + frame.width / 2), 960, "应在屏幕水平居中");
  eq(computeCounterFrame({ gameRect: null }), null);

  // 窄屏多项目标放宽（0.92）+ counter 忽略 offsetY
  const narrow = computeCounterFrame({ gameRect: { x: 0, y: 0, width: 800, height: 600 }, itemCount: 10 });
  eq(narrow.width, Math.round(800 * 0.92), "窄屏多项目标宽度应放宽到 0.92w");
  const mkOff = (dy) => {
    const calls = [];
    const state = {
      parser: { getState: () => ({ phase: "IN_GAME", discoverCards: [] }) },
      configStore: {
        get: (k) => {
          if (k === "slotStripEnabled" || k === "counterStripEnabled") return true;
          if (k === "slotStripOffset") return { dx: 40, dy };
          return [];
        },
      },
      dataClient: null, selectedDeckFull: null, mulliganAdvice: null,
      slotStripKey: null, slotStripKind: null,
      windowManager: { showSlotStrip: (f) => calls.push(f), hideSlotStrip: () => {} },
    };
    createWindowRestore({
      state,
      screen: { getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 800, height: 600 } }) },
      buildStripData: ({ kind }) => ({ kind, slots: [] }),
      getTrackerSnapshot: () => snap,
      layoutFor, computeStripFrame, clampFrameToBounds, COMPACT_STRIP_HEIGHT,
    });
    state._syncSlotStrip(snap);
    return calls[0];
  };
  const f0 = mkOff(0);
  const f120 = mkOff(120);
  eq(f0.x, f120.x, "counter 应忽略 slotStripOffset.dx");
  eq(f0.bottom, f120.bottom, "counter 应忽略 slotStripOffset.dy");
}

function testWindowRestorePriority() {
  const mk = ({ gameState, mulliganAdvice = null, slotStripEnabled = true, counterStripEnabled = true, snap = null }) => {
    const calls = { show: [], hide: 0 };
    const state = {
      parser: { getState: () => gameState },
      configStore: {
        get: (k) => {
          if (k === "slotStripEnabled") return slotStripEnabled;
          if (k === "counterStripEnabled") return counterStripEnabled;
          if (k === "slotStripOffset") return { dx: 0, dy: 0 };
          return [];
        },
      },
      dataClient: null,
      selectedDeckFull: null,
      mulliganAdvice,
      slotStripKey: null,
      slotStripKind: null,
      windowManager: {
        showSlotStrip: (frame, payload) => calls.show.push({ frame, payload }),
        hideSlotStrip: () => { calls.hide += 1; },
      },
    };
    const restore = createWindowRestore({
      state,
      screen: { getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }) },
      buildStripData: ({ kind }) => ({ kind, slots: [{ cardId: "A" }, { cardId: "B" }, { cardId: "C" }] }),
      getTrackerSnapshot: () => snap,
      layoutFor,
      computeStripFrame,
      clampFrameToBounds,
      COMPACT_STRIP_HEIGHT,
    });
    return { state, restore, calls };
  };

  const snap = { boardSnapshot: makeBoard({ me: { hp: 30, armor: 0, handCount: 3, minions: [] } }) };
  // 对局中无起手/发现 -> 显示计数器，且幂等
  const c1 = mk({ gameState: { phase: "IN_GAME", discoverCards: [] }, snap });
  assert(typeof c1.state._syncSlotStrip === "function", "应挂载 _syncSlotStrip 供 trackerPush 调用");
  c1.state._syncSlotStrip(snap);
  eq(c1.calls.show.length, 1);
  eq(c1.calls.show[0].payload.kind, "counter");
  eq(c1.state.slotStripKind, "counter");
  c1.state._syncSlotStrip(snap);
  eq(c1.calls.show.length, 1, "同帧签名未变不应重复 show");

  // 切到发现 -> 优先于计数器
  const c2 = mk({
    gameState: { phase: "IN_GAME", discoverCards: [{ cardId: "A" }, { cardId: "B" }, { cardId: "C" }] },
    snap,
  });
  eq(c2.restore.resolveSlotStripData(snap).kind, "discover", "发现应优先于计数器");

  // 关闭 counterStripEnabled -> 不显示计数器，但保留起手/发现
  const c3 = mk({ gameState: { phase: "IN_GAME", discoverCards: [] }, counterStripEnabled: false, snap });
  eq(c3.restore.resolveSlotStripData(snap), null, "关闭 counterStripEnabled 后应返回 null");
}

function testCoachStrip() {
  const mk = ({ gameState, snap, coach }) => {
    const calls = { show: [], hide: 0 };
    const state = {
      parser: { getState: () => gameState },
      configStore: {
        get: (k) => {
          if (k === "slotStripEnabled" || k === "counterStripEnabled") return true;
          if (k === "slotStripOffset") return { dx: 0, dy: 0 };
          return [];
        },
      },
      dataClient: null,
      selectedDeckFull: null,
      mulliganAdvice: null,
      coachController: { getState: () => coach },
      slotStripKey: null,
      slotStripKind: null,
      windowManager: {
        showSlotStrip: (frame, payload) => calls.show.push({ frame, payload }),
        hideSlotStrip: () => { calls.hide += 1; },
      },
    };
    const restore = createWindowRestore({
      state,
      screen: { getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }) },
      buildStripData: ({ kind }) => ({ kind, slots: [{ cardId: "A" }] }),
      getTrackerSnapshot: () => snap,
      layoutFor,
      computeStripFrame,
      clampFrameToBounds,
      COMPACT_STRIP_HEIGHT,
    });
    return { state, restore, calls };
  };

  const myTurnSnap = { boardSnapshot: makeBoard({ isMyTurn: true }) };
  const readyCoach = { status: "ready", verdict: "revised", steps: ["打出 奉献", "攻击 敌方随从"] };
  const c1 = mk({ gameState: { phase: "IN_GAME", discoverCards: [] }, snap: myTurnSnap, coach: readyCoach });
  c1.state._syncSlotStrip(myTurnSnap);
  eq(c1.calls.show.length, 1);
  eq(c1.calls.show[0].payload.kind, "coach");
  eq(c1.calls.show[0].payload.verdict, "revised");
  eq(c1.calls.show[0].payload.compact, false);
  eq(c1.calls.show[0].payload.steps.length, 2);
  eq(c1.state.slotStripKind, "coach");
  c1.state._syncSlotStrip(myTurnSnap);
  eq(c1.calls.show.length, 1, "同帧签名未变不应重复 show");

  // 发现优先于 coach
  const c2 = mk({
    gameState: { phase: "IN_GAME", discoverCards: [{ cardId: "A" }] },
    snap: myTurnSnap,
    coach: readyCoach,
  });
  eq(c2.restore.resolveSlotStripData(myTurnSnap).kind, "discover", "发现应优先于 coach");

  // 非我方回合回退到 counter
  const oppTurnSnap = { boardSnapshot: makeBoard({ isMyTurn: false }) };
  const c3 = mk({ gameState: { phase: "IN_GAME", discoverCards: [] }, snap: oppTurnSnap, coach: readyCoach });
  eq(c3.restore.resolveSlotStripData(oppTurnSnap).kind, "counter", "非我方回合应回退到 counter");

  // loading 态 ETA 展示：freePlan=true -> 约 10~14s，幂等不重复 show
  const loadingFree = mk({
    gameState: { phase: "IN_GAME", discoverCards: [] },
    snap: myTurnSnap,
    coach: { status: "loading", signature: "sig-fp", freePlan: true },
  });
  loadingFree.state._syncSlotStrip(myTurnSnap);
  eq(loadingFree.calls.show.length, 1);
  eq(loadingFree.calls.show[0].payload.kind, "coach");
  eq(loadingFree.calls.show[0].payload.loading, true);
  eq(loadingFree.calls.show[0].payload.freePlan, true);
  eq(loadingFree.calls.show[0].payload.etaText, "约 10~14s");
  assert(loadingFree.calls.show[0].payload.startedAt > 0, "loading 态应提供 startedAt");
  loadingFree.state._syncSlotStrip(myTurnSnap);
  eq(loadingFree.calls.show.length, 1, "同签名 loading 应保持 startedAt 稳定不重复 show");

  // loading 态非 freePlan -> 约 4~6s
  const loadingStd = mk({
    gameState: { phase: "IN_GAME", discoverCards: [] },
    snap: myTurnSnap,
    coach: { status: "loading", signature: "sig-std", freePlan: false },
  });
  const stdData = loadingStd.restore.resolveSlotStripData(myTurnSnap);
  eq(stdData.kind, "coach");
  eq(stdData.loading, true);
  eq(stdData.freePlan, false);
  eq(stdData.etaText, "约 4~6s");

  // refreshing 态保留旧步骤并附带 ETA
  const refreshingCoach = mk({
    gameState: { phase: "IN_GAME", discoverCards: [] },
    snap: myTurnSnap,
    coach: { status: "ready", refreshing: true, signature: "sig-ref", freePlan: true, verdict: "confirmed", steps: ["打出 奉献"] },
  });
  refreshingCoach.state._syncSlotStrip(myTurnSnap);
  eq(refreshingCoach.calls.show.length, 1);
  eq(refreshingCoach.calls.show[0].payload.refreshing, true);
  eq(refreshingCoach.calls.show[0].payload.etaText, "约 10~14s");
  eq(refreshingCoach.calls.show[0].payload.steps[0], "打出 奉献");
  assert(refreshingCoach.calls.show[0].payload.startedAt > 0, "refreshing 态应提供 startedAt");

  // discover 仍优先于 loading 态 coach
  const discOverLoading = mk({
    gameState: { phase: "IN_GAME", discoverCards: [{ cardId: "A" }] },
    snap: myTurnSnap,
    coach: { status: "loading", signature: "sig-fp", freePlan: true },
  });
  eq(discOverLoading.restore.resolveSlotStripData(myTurnSnap).kind, "discover", "发现应优先于 loading 态 coach");
}

module.exports = async function testCounterStrip() {
  console.log("\n=== 146. 极简置顶计数器（复用 slotStrip）断言 ===");
  testGuards();
  testDataAndGeometry();
  testWindowRestorePriority();
  testCoachStrip();
  console.log("  [PASS] 零阴影守卫 + 斩杀/爆牌/奥秘/坟场/任务计数 + 顶部居中几何 + discover>mulligan>coach>counter 优先级");
};
