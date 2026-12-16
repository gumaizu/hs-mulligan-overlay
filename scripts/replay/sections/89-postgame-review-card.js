"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert, mkEmitter, mkSpy } = require("../helpers");
const { setupParserEvents } = require("../../../src/main/parserEvents");
const { createRendererState } = require("../../../src/main/rendererState");
const { createTrackerPush } = require("../../../src/main/trackerPush");
const { createBlunderLoop } = require("../../../src/main/blunderWiring");
const { GeminiClient } = require("../../../src/main/geminiClient");
const { toPostGameReviewView } = require("../../../src/core/postGameHindsightReview");
const { gameLifecycleMethods } = require("../../../src/core/gameLifecycle");
const { createHindsightReviewView } = require("../../../src/renderer/hindsightReviewView");
const { mkHindsightSnap } = require("../helpers/hindsightFixtures");

/**
 * 89. 败局保底复盘 → 赛后复盘卡片全链路。
 */
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

function mkFakeEl(tag) {
  let text = "";
  const listeners = {}, classes = new Set();
  return {
    tagName: String(tag || "div").toUpperCase(), className: "", hidden: false, children: [], dataset: {},
    get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join("\n") : text; },
    set textContent(v) { text = String(v == null ? "" : v); this.children = []; },
    classList: {
      add: (c) => classes.add(c), remove: (c) => classes.delete(c),
      toggle: (c, on) => { const want = on === undefined ? !classes.has(c) : Boolean(on); want ? classes.add(c) : classes.delete(c); return want; },
      contains: (c) => classes.has(c),
    },
    appendChild(child) { this.children.push(child); return child; },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    click() { (listeners.click || []).forEach((fn) => fn({ target: this })); },
  };
}

function mkDoc() {
  const map = {};
  for (const id of ["hindsightReviewCard", "hindsightTitle", "hindsightMeta", "hindsightBody", "hindsightCloseBtn"]) map[id] = mkFakeEl("div");
  map.hindsightReviewCard.hidden = true;
  return { doc: { getElementById: (id) => map[id] || null, createElement: (tag) => mkFakeEl(tag) }, els: map };
}

async function testDetachedReviewRequest() {
  let resolveFetch = null, aborted = false;
  const client = new GeminiClient({
    apiKey: "sk-test-1234567890abcdef", model: "gemini-test",
    fetchImpl: (url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener("abort", () => { aborted = true; const e = new Error("aborted"); e.name = "AbortError"; reject(e); });
      resolveFetch = () => resolve({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ summary: "云端复盘OK", points: [{ turn: 5, verdict: "关键伏笔", reason: "T5 未解场", lesson: "先解场保血" }] }) } }] }) });
    }),
  });
  const pending = client.generatePostGameReview("赛后复盘prompt");
  assert(resolveFetch, "复盘请求应已发出");
  assert.strictEqual(client._seq, 0, "detached 复盘不得推进共享 _seq");
  client.cancelInFlight(); // 模拟 coachController.reset()
  assert.strictEqual(aborted, false, "detached 复盘请求不得被 cancelInFlight() 中断");
  resolveFetch();
  const res = await pending;
  assert(res.ok === true && res.status === "ready" && res.advice.summary === "云端复盘OK" && res.advice.points[0].turn === 5, "detached 复盘应正常返回结构化结论");
}

function mkChain(tmp, cloud) {
  const spy = mkSpy(), parser = mkEmitter(), logs = [];
  const state = {
    parser: Object.assign(parser, { getState: () => ({ phase: "IDLE" }), getBoardState: () => ({ turn: 0 }), getTrackerInput: () => ({ phase: "IDLE" }) }),
    decksParser: mkEmitter(),
    trackerEngine: { buildSnapshot: () => ({ active: false, opponent: null }), setInitialDeckFromCode: () => {} },
    dataClient: { decks: [], cardIdIndex: new Map(), dbfIdIndex: new Map() },
    configStore: { getAll: () => ({ trackerEnabled: true, showPlayerTracker: true, showOpponentTracker: true }), get: () => true },
    selectedDeckFull: { "卡组原型": "打脸法", "卡组原型英文": "burn-mage" },
    autoMatch: null, manualDeckOverrideInGame: false, dataStatus: null, logConfigStatus: null, watcherStatus: null, decksWatcherStatus: null,
    matchHistory: { recordMatch: spy.fn("recordMatch"), getStats: () => null },
    cardTextIndex: new Map(), lastPostGameReview: null, lastOppArchetype: "快攻猎", gameSeq: 1, watcher: { isCatchup: false },
    cloudClient: cloud, ollamaClient: null, mulliganAi: null, recentDecksLogMatch: null, pendingDecksLogPayload: null, _trackerPushTimer: null,
    windowManager: {
      showTrackers: spy.fn("showTrackers"), hideTrackers: spy.fn("hideTrackers"),
      setTrackerSideVisible: spy.fn("setTrackerSideVisible"), sendTracker: spy.fn("sendTracker"), sendTrackerSide: spy.fn("sendTrackerSide"),
    },
    coachController: {
      finishGame: spy.fn("finishGame"),
      reset: () => { if (cloud && typeof cloud.cancelInFlight === "function") cloud.cancelInFlight(); spy.fn("coachReset")(); },
      getState: () => ({ status: "idle" }),
    },
  };
  const renderer = createRendererState({ state, CLASS_COLORS: {}, evaluateBoard: () => ({ active: false }), derivePosture: () => null, buildKeyTurnWarning: () => "", attachPosture: () => {} });
  const push = createTrackerPush({ state, CLASS_COLORS: {}, buildTacticalState: () => ({ active: false }), withPosture: (t) => t });
  const loop = createBlunderLoop({ state, userDataDir: tmp, smokeTest: false, flushTrackerPush: push.flushTrackerPush, log: (m) => logs.push(m), telemetry: { logBlunderEnd: () => {} } });
  state.blunderLoop = loop;
  setupParserEvents({
    state, applyDecksLogMatch: async () => {}, flushTrackerPush: push.flushTrackerPush, scheduleTrackerPush: () => {},
    recomputeMulliganAdvice: () => {}, syncSlotStrip: () => {}, pushPanelState: () => state.pushPanelState(),
    maybeApplyPowerFallback: async () => {}, buildTrackerState: push.buildTrackerState, buildTacticalState: () => ({ active: false }),
  });
  return { state, renderer, spy, logs, loop };
}

function feedLossTurns(loop) {
  for (const turn of [5, 6]) {
    loop.onTrackerSnapshot(
      mkHindsightSnap(turn, { myHp: 18, oppHp: 12, myAtk: 5, oppAtk: 3, myHand: ["火球术", "寒冰箭"], oppPlayed: ["血沼迅猛龙", "杀戮命令"] }),
      { hasLethal: false, lethalSteps: [], playSuggestion: null }
    );
    loop.onCardPlayed({ name: "火球术", cardId: "C_火球术", turn, isCoinCard: false });
  }
}

async function testFullChain() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-postgame-89-"));
  try {
    let resolveCloud = null, cancelledWhilePending = 0, pending = false;
    const cloud = {
      configured: true,
      cancelInFlight() { if (pending) cancelledWhilePending += 1; },
      generatePostGameReview() {
        pending = true;
        return new Promise((resolve) => {
          resolveCloud = () => { pending = false; resolve({ ok: true, status: "ready", advice: { summary: "T5 未解场导致崩盘", points: [{ turn: 5, verdict: "关键伏笔", reason: "T5 没解场被抢血", lesson: "先解场保血" }] } }); };
        });
      },
    };
    const { state, renderer, spy, logs, loop } = mkChain(tmp, cloud);
    feedLossTurns(loop);
    state.parser.emit("game:end", { result: "loss", turns: 6, fingerprint: "seed:card-chain-1", friendlyClassZh: "法师", oppClassZh: "猎人" });
    assert(logs.some((l) => l.includes("[blunder] end") && l.includes("status=review:loss_postgame_review")), "无 strict_blunder 败局应标记 review:loss_postgame_review");
    assert.strictEqual(cancelledWhilePending, 0, "game:end 的 reset 不得取消云端复盘");
    assert.strictEqual(spy.count("hideTrackers"), 1, "结算瞬间仍收起记牌窗");
    assert(!state.lastPostGameReview, "云端返回前不应有复盘");
    resolveCloud();
    await wait();

    const rv = state.lastPostGameReview;
    assert(rv && rv.ok === true && rv.source === "gemini" && rv.status === "ready" && rv.reviewReason === "loss_postgame_review" && rv.oppArchetype === "快攻猎", "云端复盘应成功写入 state");
    assert(Array.isArray(rv.localIssues) && rv.localIssues.length === 0, "本局 strict_blunder 为空数组");
    assert(spy.count("showTrackers") >= 1 && (spy.calls.setTrackerSideVisible || []).some((c) => c[0] === "player" && c[1] === true), "复盘生成后应重新显示玩家记牌窗");

    const panelPushes = (spy.calls.sendTrackerSide || []).filter((c) => c[1] === "panel:state");
    const pr = panelPushes[panelPushes.length - 1][2].postGameReview;
    assert(pr && pr.key === "seed:card-chain-1" && pr.source === "gemini" && pr.summary.includes("T5 未解场") && pr.points.length === 1 && pr.points[0].turn === 5, "panel:state 应推送非空 gemini 复盘投影");
    assert(pr.card.includes("先解场保血") && pr.hardMistakesCount === 0, "strict_blunder 为空仍应透出完整卡片");
    const trackerPushes = (spy.calls.sendTracker || []).filter((c) => c[0] === "tracker:state");
    const lastSnap = trackerPushes[trackerPushes.length - 1][1];
    assert(lastSnap.active === false && lastSnap.postGameReview && lastSnap.postGameReview.source === "gemini", "active=false 快照仍应携带 postGameReview");

    const { doc, els } = mkDoc();
    const view = createHindsightReviewView({ doc, syncHeight: () => {} });
    assert(view.render(pr) === true && els.hindsightReviewCard.hidden === false && els.hindsightTitle.textContent === "赛后复盘 · Gemini", "Gemini 复盘卡片应展示");
    assert(els.hindsightBody.textContent.includes("T5 没解场被抢血") && els.hindsightBody.textContent.includes("先解场保血"), "正文应含原因与改进建议");

    state.onSceneLeaveGameplay({ from: "GAMEPLAY", to: "HUB" });
    assert(state.lastPostGameReview === rv && spy.count("hideTrackers") === 1, "切回大厅不得清空复盘或收起窗口");
    assert((spy.calls.setTrackerSideVisible || []).some((c) => c[0] === "opponent" && c[1] === false), "只收起对手侧");
    const afterLeave = renderer.buildPanelState().postGameReview;
    assert(afterLeave && afterLeave.key === "seed:card-chain-1" && view.render(afterLeave) === true && els.hindsightReviewCard.hidden === false, "切回大厅后卡片必须保持可见");

    els.hindsightCloseBtn.click();
    assert(els.hindsightReviewCard.hidden === true && view.render(afterLeave) === false && els.hindsightReviewCard.hidden === true, "手动关闭后同条不再弹");
    state.parser.emit("game:create");
    assert(state.gameSeq === 2 && state.lastPostGameReview === null, "新局应清空复盘");
    const panelAfterCreate = (spy.calls.sendTrackerSide || []).filter((c) => c[1] === "panel:state").pop()[2];
    assert(panelAfterCreate.postGameReview === null && view.render(panelAfterCreate.postGameReview) === false && els.hindsightReviewCard.hidden === true, "新局卡片应自动收起");
    assert(view.render(pr) === true && els.hindsightReviewCard.hidden === false, "清空后同 key 可重新展示");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function testLocalFallbacks() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-postgame-89-fb-"));
  try {
    const cases = [
      ["timeout", { configured: true, async generatePostGameReview() { return { ok: false, status: "timeout" }; } }, "timeout"],
      ["invalid", { configured: true, async generatePostGameReview() { return { ok: true, status: "ready", advice: { summary: "", points: [] } }; } }, "invalid_format"],
    ];
    for (const [label, cloud, expectStatus] of cases) {
      const state = { cloudClient: cloud, selectedDeckFull: { "卡组原型": "打脸法", "卡组原型英文": "burn-mage" }, lastOppArchetype: "快攻猎", cardTextIndex: new Map(), gameSeq: 1 };
      const logs = [];
      const loop = createBlunderLoop({ state, userDataDir: tmp, smokeTest: false, log: (m) => logs.push(m), telemetry: { logBlunderEnd: () => {} } });
      feedLossTurns(loop);
      loop.onGameEnd({ result: "loss", turns: 6, fingerprint: `seed:fb-${label}` });
      await wait();
      const rv = state.lastPostGameReview;
      assert(rv && rv.ok === false && rv.source === "local" && rv.status === expectStatus && rv.localIssues.length === 0, `${label} 应降级本地且 strict_blunder 为空`);
      assert(rv.card.includes("本局定位") && rv.card.includes("核心问题") && rv.card.includes("改进建议"), `${label} 本地保底应含定位/问题/建议`);
      assert(logs.some((l) => l.includes("[hindsight]") && l.includes("source=local")), `${label} 应记录降级日志`);
      const view = toPostGameReviewView(rv);
      assert(view && view.source === "local_fallback" && view.card.length > 0 && view.card.includes("本局定位"), `${label} 投影必须非空`);
      const { doc, els } = mkDoc();
      const hv = createHindsightReviewView({ doc, syncHeight: () => {} });
      assert(hv.render(view) === true && els.hindsightReviewCard.hidden === false && els.hindsightTitle.textContent === "赛后复盘 · 本地兜底", `${label} 本地兜底卡片必须可见`);
      assert(els.hindsightBody.textContent.includes("核心问题") && els.hindsightBody.textContent.includes("改进建议"), "本地兜底正文应含问题与建议");
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function testConcedeBoundary() {
  const players = new Map([[1, { playState: "CONCEDED" }], [2, { playState: "PLAYING" }]]);
  assert.strictEqual(gameLifecycleMethods._resolveGameResult.call({ players }, 1, 2), "loss", "主动投降 CONCEDED 应判负");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-postgame-89-concede-"));
  try {
    let calls = 0;
    const cloud = { configured: true, async generatePostGameReview() { calls += 1; return { ok: true, status: "ready", advice: { summary: "投降局复盘", points: [{ turn: 5, verdict: "关键伏笔", reason: "卖血过多", lesson: "先保血" }] } }; } };
    const state = { cloudClient: cloud, selectedDeckFull: { "卡组原型": "打脸法" }, lastOppArchetype: "快攻猎", cardTextIndex: new Map(), gameSeq: 1 };
    const logs = [];
    const loop = createBlunderLoop({ state, userDataDir: tmp, smokeTest: false, log: (m) => logs.push(m), telemetry: { logBlunderEnd: () => {} } });
    feedLossTurns(loop);
    loop.onGameEnd({ result: "conceded", turns: 5, fingerprint: "seed:concede-5" });
    await wait();
    assert(calls === 1, "满 5 回合投降判负应触发 1 次云端复盘");
    assert(logs.some((l) => l.includes("[blunder] end") && l.includes("status=review:loss_postgame_review")), "投降判负应标记 review:loss_postgame_review");
    assert(state.lastPostGameReview && state.lastPostGameReview.reviewReason === "loss_postgame_review", "投降局复盘原因应为 loss_postgame_review");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = async function testPostgameReviewCard() {
  console.log("\n=== 89. 败局保底复盘 → 赛后复盘卡片全链路断言 ===");
  await testDetachedReviewRequest();
  await testFullChain();
  await testLocalFallbacks();
  await testConcedeBoundary();
  console.log("  [PASS] detached 复盘 + 败局保底非空 + 本地兜底 + 切大厅保持/新局收起 + 投降满5回合");
};
