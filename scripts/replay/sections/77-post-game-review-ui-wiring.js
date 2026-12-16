"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert, mkSpy } = require("../helpers");
const { createRendererState } = require("../../../src/main/rendererState");
const { createTrackerPush } = require("../../../src/main/trackerPush");
const { createBlunderLoop } = require("../../../src/main/blunderWiring");
const { createHindsightReviewView } = require("../../../src/renderer/hindsightReviewView");

/**
 * 77. 上帝视角赛后复盘接线（D97）：
 *   1) panel/tracker 状态投影只透出脱敏轻量字段（无 BattleTag / 本地路径 / 原始 prompt）；
 *   2) blunderWiring 云端异步完成后主动补推面板，新对局清空并推送，旧局晚到复盘作废；
 *   3) 前端独立卡片：gemini 结构化 points / local_fallback 兜底 card / × 关闭去重 / 新 key 重显。
 */
const RENDERER_DIR = path.join(__dirname, "../../../src/renderer");

function mkBridge(over = {}) {
  const spy = mkSpy();
  const state = Object.assign({
    parser: { getState: () => ({ phase: "IDLE" }), getBoardState: () => ({ turn: 0 }), getTrackerInput: () => ({ phase: "IDLE" }) },
    trackerEngine: { buildSnapshot: () => ({ active: false, opponent: null }) },
    dataClient: { decks: [], cardIdIndex: new Map(), dbfIdIndex: new Map() },
    configStore: { getAll: () => ({}) },
    selectedDeckFull: null, autoMatch: null, manualDeckOverrideInGame: false, coachController: null,
    dataStatus: { loading: false }, logConfigStatus: null, watcherStatus: null, decksWatcherStatus: null,
    matchHistory: { getStats: () => null }, cardTextIndex: new Map(), lastPostGameReview: null,
    windowManager: { sendTracker: spy.fn("sendTracker"), sendTrackerSide: spy.fn("sendTrackerSide") },
  }, over.state || {});
  const renderer = createRendererState({
    state, CLASS_COLORS: {}, evaluateBoard: () => ({ active: false }),
    derivePosture: () => null, buildKeyTurnWarning: () => "", attachPosture: () => {},
  });
  const push = createTrackerPush({
    state, CLASS_COLORS: {}, buildTacticalState: () => ({ active: false }), withPosture: (t) => t,
  });
  return { state, renderer, push, spy };
}

/* ---------------------------- 1) 状态投影与脱敏 ---------------------------- */
function testProjection() {
  const geminiReview = {
    ok: true, source: "gemini", status: "ready", gameKey: "seed:game-1", ts: 1700000000000,
    result: "loss", finalTurn: 8, oppArchetype: "快攻猎",
    review: { summary: "关键伏笔在 T6 没解场", points: [{ turn: 6, verdict: "关键伏笔", reason: "该回合没解场导致崩盘", lesson: "先保血再铺场" }] },
    localIssues: [{ type: "missed_lethal", turn: 6, detail: "丸子小圣光#5822 C:\\Users\\secret\\note.txt" }],
    card: "关键伏笔在 T6 没解场\nT6[关键伏笔]该回合没解场导致崩盘→先保血再铺场",
    prompt: "赛后复盘：整局上帝视角时间线。丸子小圣光#5822 C:\\Users\\secret\\Power.log",
    turningPoints: [{ turn: 6, myHand: ["秘密手牌"] }],
  };

  // 1) buildPanelState：输出脱敏轻量投影，原始 prompt / 转折点 / 错题明细不外传
  {
    const pr = mkBridge({ state: { lastPostGameReview: geminiReview } }).renderer.buildPanelState().postGameReview;
    assert(pr && pr.key === "seed:game-1" && pr.source === "gemini", "面板投影应输出 postGameReview 基本字段");
    assert(pr.result === "loss" && pr.finalTurn === 8 && pr.oppArchetype === "快攻猎" && pr.ts === 1700000000000, "胜负/回合/敌方形态/ts 要透出");
    assert(pr.hardMistakesCount === 1 && pr.points[0].turn === 6 && pr.points[0].verdict === "关键伏笔", "硬失误计数与结构化 points 要透出");
    assert(pr.summary.includes("关键伏笔") && pr.card.includes("关键伏笔"), "总评与脱敏 card 要透出");
    const blob = JSON.stringify(pr);
    assert(!blob.includes("5822") && !blob.includes("secret") && !blob.includes("Users"), "投影不得含 BattleTag 或本地路径");
    assert(pr.prompt === undefined && pr.turningPoints === undefined && pr.localIssues === undefined, "不得透传原始 prompt / 转折点 / 本地错题明细");
  }

  // 2) buildTrackerState：与面板同源同口径
  {
    const snap = mkBridge({ state: { lastPostGameReview: geminiReview } }).push.buildTrackerState();
    assert(snap.postGameReview && snap.postGameReview.key === "seed:game-1" && snap.postGameReview.source === "gemini", "记牌快照应同步输出 postGameReview");
    assert(snap.postGameReview.points.length === 1, "记牌快照口径应与面板一致");
  }

  // 3) 脏数据进投影也要二次脱敏
  {
    const dirty = {
      source: "gemini", status: "ready", gameKey: "k-dirty", ts: 123, result: "win", finalTurn: 5, oppArchetype: "法师#1234",
      review: { summary: "看 C:\\Users\\bob\\log.txt", points: [{ turn: 3, verdict: "合理", reason: "玩家丸子#5822 打得好", lesson: "保持" }] },
      card: "玩家丸子#5822 C:\\Users\\bob\\Power.log", localIssues: [],
    };
    const blob = JSON.stringify(mkBridge({ state: { lastPostGameReview: dirty } }).renderer.buildPanelState().postGameReview);
    assert(!blob.includes("5822") && !blob.includes("bob") && !blob.includes("Users"), "投影必须二次脱敏 BattleTag 与路径");
    assert(blob.includes("玩家") && blob.includes("[路径]"), "脱敏后应替换为 玩家/[路径]");
  }

  // 4) 无复盘 → null；本地兜底 source 归一为 local_fallback
  {
    assert(mkBridge().renderer.buildPanelState().postGameReview === null, "无复盘时应为 null");
    const local = {
      ok: false, source: "local", status: "not_configured", gameKey: "k-local", ts: 456, result: "loss", finalTurn: 7,
      localIssues: [{ type: "missed_lethal", turn: 5, detail: "可斩未斩" }],
      card: "赛后复盘（负·T7·本地）：未启用云端(not_configured)；硬失误：T5可斩未斩", review: null,
    };
    const pr = mkBridge({ state: { lastPostGameReview: local } }).renderer.buildPanelState().postGameReview;
    assert(pr.source === "local_fallback" && pr.hardMistakesCount === 1 && pr.points.length === 0, "本地兜底应归一为 local_fallback");
    assert(pr.card.includes("未启用云端"), "本地兜底 card 要透出");
  }
}

/* ---------------------------- 2) 异步补推与新局清理 ---------------------------- */
function mkSnap(turn, { myHp, oppHp, oppPlayed = [] }) {
  return {
    active: true, phase: "IN_GAME", displayTurn: turn,
    boardSnapshot: { active: true, displayTurn: turn, isMyTurn: turn % 2 === 1, mana: { avail: 2, max: 2 }, me: { hp: myHp, armor: 0, minions: [], hand: [] }, opp: { hp: oppHp, armor: 0, minions: [] } },
    opponent: { playedCards: oppPlayed.map((n, i) => ({ cardId: `O_${n}_${i}`, name: n, cost: 3 })), prediction: { best: { archetype: "快攻猎" } } },
  };
}
function feedTwoTurns(loop) {
  loop.onTrackerSnapshot(mkSnap(5, { myHp: 18, oppHp: 28, oppPlayed: ["血沼迅猛龙"] }), { hasLethal: false, lethalSteps: [], playSuggestion: null });
  loop.onTrackerSnapshot(mkSnap(6, { myHp: 18, oppHp: 12, oppPlayed: ["血沼迅猛龙", "杀戮命令"] }), { hasLethal: false, lethalSteps: [], playSuggestion: null });
  loop.onCardPlayed({ name: "火球术", cardId: "C_火球术", turn: 5, isCoinCard: false });
}
function deferredCloud() {
  let resolveFn = null;
  return {
    configured: true,
    generatePostGameReview: () => new Promise((resolve) => { resolveFn = resolve; }),
    release: () => resolveFn && resolveFn({
      ok: true, status: "ready",
      advice: { summary: "关键伏笔在 T6 没解场", points: [{ turn: 6, verdict: "关键伏笔", reason: "该回合没解场导致崩盘", lesson: "先保血再铺场" }] },
    }),
  };
}
const wait = (ms = 15) => new Promise((r) => setTimeout(r, ms));

async function testAsyncPushAndCleanup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-hindsight-ui-"));
  try {
    // 1) 真实装配路径：rendererState 挂的 state.pushPanelState 被异步补推调用（main.js 无需改动）
    {
      const { state, spy } = mkBridge({ state: { gameSeq: 1, selectedDeckFull: { 卡组原型: "兆示萨" }, lastOppArchetype: "快攻猎" } });
      const cloud = deferredCloud();
      state.cloudClient = cloud;
      const loop = createBlunderLoop({ state, userDataDir: tmp, smokeTest: false, log: () => {} });
      feedTwoTurns(loop);
      loop.onGameEnd({ result: "loss", turns: 6, fingerprint: "seed:ui-wiring-1", friendlyClassZh: "萨满", oppClassZh: "猎人" });
      assert(!state.lastPostGameReview, "云端返回前 state 尚无复盘");
      assert(spy.count("sendTrackerSide") === 0, "云端返回前不应补推面板");
      cloud.release();
      await wait();
      assert(state.lastPostGameReview && state.lastPostGameReview.ok === true, "异步完成后应写入 state.lastPostGameReview");
      assert(state.lastPostGameReview.ts > 0 && state.lastPostGameReview.oppArchetype === "快攻猎", "应补 ts 与敌方形态");
      const pushes = spy.calls.sendTrackerSide || [];
      assert(pushes.length === 1, `异步完成后应主动补推一次面板，实际 ${pushes.length}`);
      assert(pushes[0][0] === "player" && pushes[0][1] === "panel:state", "补推应走玩家侧 panel:state 通道");
      const pr = pushes[0][2] && pushes[0][2].postGameReview;
      assert(pr && pr.key === "seed:ui-wiring-1" && pr.source === "gemini", "补推的面板态应携带脱敏 postGameReview");
      assert(pr.card.includes("关键伏笔") && pr.oppArchetype === "快攻猎", "补推内容应含复盘结论与敌方形态");

      // 新对局开始：清空上一局复盘并同步推送
      loop.onGameCreate();
      assert(state.lastPostGameReview === null, "新对局开始应清空上一局复盘");
      const afterCreate = spy.calls.sendTrackerSide || [];
      assert(afterCreate.length === 2 && afterCreate[1][2].postGameReview === null, "清空后应同步补推一次且 postGameReview 为 null");
      loop.onGameCreate();
      assert((spy.calls.sendTrackerSide || []).length === 2, "没有复盘残留时不应多余推送");
    }

    // 2) 显式注入回调路径：pushPanelState + flushTrackerPush 都要被调用
    {
      const spy = mkSpy();
      const state = { gameSeq: 2 };
      const cloud = deferredCloud();
      state.cloudClient = cloud;
      const loop = createBlunderLoop({
        state, userDataDir: tmp, smokeTest: false, log: () => {},
        pushPanelState: spy.fn("pushPanelState"), flushTrackerPush: spy.fn("flushTrackerPush"),
      });
      feedTwoTurns(loop);
      loop.onGameEnd({ result: "loss", turns: 6, fingerprint: "seed:ui-wiring-2", friendlyClassZh: "萨满", oppClassZh: "猎人" });
      assert(spy.count("pushPanelState") === 0 && spy.count("flushTrackerPush") === 0, "云端返回前不补推");
      cloud.release();
      await wait();
      assert(spy.count("pushPanelState") === 1 && spy.count("flushTrackerPush") === 1, "异步复盘完成后应调用面板与记牌推送回调");
      assert(state.lastPostGameReview && state.lastPostGameReview.gameKey === "seed:ui-wiring-2", "复盘应归属当前对局");
    }

    // 3) 竞态：云端返回前已开新局（gameSeq 前进），旧局复盘作废不写不推
    {
      const { state, spy } = mkBridge({ state: { gameSeq: 1 } });
      const cloud = deferredCloud();
      state.cloudClient = cloud;
      const loop = createBlunderLoop({ state, userDataDir: tmp, smokeTest: false, log: () => {} });
      feedTwoTurns(loop);
      loop.onGameEnd({ result: "loss", turns: 6, fingerprint: "seed:ui-race-1", friendlyClassZh: "萨满", oppClassZh: "猎人" });
      state.gameSeq = 2;
      cloud.release();
      await wait();
      assert(!state.lastPostGameReview && spy.count("sendTrackerSide") === 0, "新局已开始时旧局复盘不得写入或补推");
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/* ---------------------------- 3) 前端视图渲染与关闭 ---------------------------- */
function mkFakeEl(tag) {
  let text = "";
  const listeners = {};
  const classes = new Set();
  return {
    tagName: String(tag || "div").toUpperCase(), className: "", hidden: false, children: [], dataset: {}, listeners,
    get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join("\n") : text; },
    set textContent(v) { text = String(v == null ? "" : v); this.children = []; },
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, on) => { const want = on === undefined ? !classes.has(c) : Boolean(on); if (want) classes.add(c); else classes.delete(c); return want; },
      contains: (c) => classes.has(c),
    },
    appendChild(child) { this.children.push(child); return child; },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    click() { (listeners.click || []).forEach((fn) => fn({ target: this })); },
  };
}

function mkDoc() {
  const ids = ["hindsightReviewCard", "hindsightTitle", "hindsightMeta", "hindsightBody", "hindsightCloseBtn"];
  const map = {};
  for (const id of ids) map[id] = mkFakeEl("div");
  map.hindsightReviewCard.hidden = true;
  return { doc: { getElementById: (id) => map[id] || null, createElement: (tag) => mkFakeEl(tag) }, els: map };
}

function testView() {
  const viewBytes = fs.statSync(path.join(RENDERER_DIR, "hindsightReviewView.js")).size;
  assert(viewBytes <= 7500, `hindsightReviewView.js 应 <= 7500 B，实际 ${viewBytes}`);

  const { doc, els } = mkDoc();
  let synced = 0;
  const view = createHindsightReviewView({ doc, syncHeight: () => (synced += 1) });
  assert(els.hindsightReviewCard.hidden === true, "卡片默认隐藏");

  // 1) Gemini 结构化 points：标题 / 摘要 / 总评 / 逐回合
  const gemini = {
    key: "g-1", ts: 1, source: "gemini", result: "loss", finalTurn: 8, oppArchetype: "快攻猎", hardMistakesCount: 0,
    summary: "关键伏笔在 T6 没解场",
    points: [
      { turn: 6, verdict: "关键伏笔", reason: "该回合没解场导致血量崩盘", lesson: "先保血再铺场" },
      { turn: 8, verdict: "合理", reason: "殊死一搏", lesson: "" },
    ],
    card: "关键伏笔在 T6 没解场\nT6[关键伏笔]该回合没解场导致血量崩盘→先保血再铺场",
  };
  assert(view.render(gemini) === true && els.hindsightReviewCard.hidden === false, "Gemini 复盘应展示");
  assert(els.hindsightTitle.textContent === "赛后复盘 · Gemini", "标题应标 Gemini");
  const meta = els.hindsightMeta.textContent;
  assert(meta.includes("负") && meta.includes("T8") && meta.includes("快攻猎"), "摘要应含胜负 / 回合 / 敌方形态");
  const bodyText = els.hindsightBody.textContent;
  assert(bodyText.includes("关键伏笔在 T6 没解场"), "正文应含总评");
  assert(bodyText.includes("T6") && bodyText.includes("该回合没解场导致血量崩盘") && bodyText.includes("先保血再铺场"), "正文应结构化展示 points");
  assert(bodyText.includes("T8") && bodyText.includes("殊死一搏") && els.hindsightBody.children.length >= 3, "多条 point 都要展示");

  // 2) 全部 textContent 安全渲染：HTML 文本原样当纯文本，不写 innerHTML
  view.render({ key: "g-xss", ts: 2, source: "gemini", result: "win", finalTurn: 5, oppArchetype: "法师", summary: "<img src=x onerror=alert(1)>", points: [], card: "" });
  assert(els.hindsightBody.textContent.includes("<img src=x onerror=alert(1)>"), "HTML 文本应作为纯文本展示");
  assert(!els.hindsightBody.innerHTML, "不得通过 innerHTML 拼接");

  // 3) 本地兜底：标题标本地兜底，正文回退脱敏 card
  const local = {
    key: "l-1", ts: 3, source: "local_fallback", result: "loss", finalTurn: 7, oppArchetype: "", summary: "", points: [], hardMistakesCount: 1,
    card: "赛后复盘（负·T7·本地）：未启用云端(not_configured)；硬失误：T5可斩未斩",
  };
  assert(view.render(local) === true, "本地兜底也应展示");
  assert(els.hindsightTitle.textContent === "赛后复盘 · 本地兜底" && els.hindsightMeta.textContent.includes("硬失误 1"), "标题与摘要应标本地兜底");
  assert(els.hindsightBody.textContent.includes("未启用云端") && els.hindsightBody.textContent.includes("T5可斩未斩"), "兜底应展示脱敏 card");

  // 4) 点击 × 关闭：同 key 不再弹出，新 key 重新展示
  els.hindsightCloseBtn.click();
  assert(els.hindsightReviewCard.hidden === true && synced === 1, "点击关闭应隐藏卡片并重新量高");
  assert(view.render(local) === false && els.hindsightReviewCard.hidden === true, "同一条复盘关闭后不再重复弹出");
  const newer = Object.assign({}, local, { key: "l-2", card: "赛后复盘（负·T6·本地）：新一局" });
  assert(view.render(newer) === true && els.hindsightReviewCard.hidden === false, "新 key 到来应重新展示");
  assert(els.hindsightBody.textContent.includes("新一局"), "新复盘内容应更新");

  // 5) postGameReview 清空 / 畸形输入：隐藏且不炸
  assert(view.render(null) === false && els.hindsightReviewCard.hidden === true, "postGameReview 为空应隐藏");
  assert(view.render({}) === false && els.hindsightReviewCard.hidden === true, "空对象不展示");
  view.render(undefined);
  assert(els.hindsightReviewCard.hidden === true, "undefined 保持隐藏");
}

module.exports = async function testPostGameReviewUiWiring() {
  console.log("\n=== 77. 上帝视角赛后复盘接线（脱敏投影 / 异步补推与新局清理 / 独立卡片渲染）断言 ===");
  testProjection();
  await testAsyncPushAndCleanup();
  testView();
  console.log("  [PASS] 投影脱敏 + 异步补推与新局清空/竞态作废 + Gemini/本地卡片渲染与关闭去重");
};
