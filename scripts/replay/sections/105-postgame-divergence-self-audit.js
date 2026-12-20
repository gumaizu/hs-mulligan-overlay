"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert, mkSpy } = require("../helpers");
const {
  createHindsightCollector,
  extractTurningPoints,
  buildHindsightPrompt,
  runPostGameHindsightReview,
} = require("../../../src/core/postGameHindsightReview");
const { createBlunderLoop } = require("../../../src/main/blunderWiring");
const { createHindsightReviewView } = require("../../../src/renderer/hindsightReviewView");
const { mkHindsightSnap } = require("../helpers/hindsightFixtures");

/**
 * 105. 赛后复盘「分歧回合 AI 自我纠错」+ 桌面小悬浮复盘弹窗下线。
 */

function buildGame(steps) {
  const c = createHindsightCollector();
  for (const s of steps) {
    const tac = s.ai ? { hasLethal: false, lethalSteps: [], playSuggestion: s.ai } : { hasLethal: false, lethalSteps: [], playSuggestion: null };
    c.recordSnapshot(mkHindsightSnap(s.turn, { myHp: s.myHp, oppHp: s.oppHp, myHand: ["火球术", "寒冰箭", "烈焰风暴"] }), tac);
    for (const n of s.plays) c.recordPlay({ name: n, cardId: `C_${n}`, turn: s.turn });
  }
  return c.buildGame(
    { result: "loss", turns: steps[steps.length - 1].turn, fingerprint: "seed:div-1", friendlyClassZh: "萨满", oppClassZh: "猎人" },
    { myDeckName: "兆示萨", oppArchetype: "快攻猎" }
  );
}

function divergenceGame() {
  return buildGame([
    { turn: 4, myHp: 24, oppHp: 24, plays: ["火球术", "寒冰箭"], ai: { summary: "铺场", plan: { plays: [{ name: "火球术" }, { name: "寒冰箭" }] } } },
    { turn: 5, myHp: 18, oppHp: 28, plays: ["火球术"], ai: { summary: "解场", plan: { plays: [{ name: "烈焰风暴" }] } } },
    { turn: 6, myHp: 12, oppHp: 12, plays: ["寒冰箭"], ai: null },
    { turn: 7, myHp: 6, oppHp: 12, plays: ["寒冰箭"], ai: { summary: "保血", plan: { plays: [{ name: "寒冰箭" }] } } },
  ]);
}

function consistentGame() {
  return buildGame([
    { turn: 5, myHp: 18, oppHp: 28, plays: ["火球术"], ai: { summary: "打脸", plan: { plays: [{ name: "火球术" }] } } },
    { turn: 6, myHp: 12, oppHp: 12, plays: ["寒冰箭"], ai: { summary: "解场", plan: { plays: [{ name: "寒冰箭" }] } } },
  ]);
}

async function testDivergenceFilterAndPrompt() {
  const game = divergenceGame();
  const pts = extractTurningPoints(game);
  assert(pts.length === 1 && pts[0].turn === 5, `仅分歧回合 T5 应入选，实际 ${JSON.stringify(pts.map((p) => p.turn))}`);
  assert(pts[0].divergent === true && pts[0].aiPlays.includes("烈焰风暴") && pts[0].myPlays.includes("火球术"), "分歧回合应带 AI 推荐与实际动作");
  assert(!pts.some((p) => [4, 6, 7].includes(p.turn)), "一致回合/无推荐回合不得占用复盘重点");

  const prompt = buildHindsightPrompt(game, pts);
  assert(prompt.includes("AI推荐:烈焰风暴") && prompt.includes("实际出:火球术"), "Prompt 应对比 AI 推荐与实际动作");
  assert(!prompt.includes("T4 我") && !prompt.includes("T7 我"), "Prompt 不应为一致回合生成逐回合评语");
  for (const kw of ["玩家通常信任并采纳AI建议", "放弃AI推荐", "自我反思", "漏看牌面机制", "错判斩杀/解场", "误卖核心组件", "纠错教训", "纯JSON", '"points"']) {
    assert(prompt.includes(kw), `Prompt 应包含自我纠错约束：${kw}`);
  }

  let calls = 0, captured = "";
  const cloud = {
    configured: true,
    async generatePostGameReview(p) {
      calls += 1;
      captured = p;
      return { ok: true, status: "ready", advice: { summary: "T5 AI误判", points: [{ turn: 5, verdict: "失误", reason: "AI漏看AOE", lesson: "先算清场" }] } };
    },
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-div-bc1-"));
  try {
    const r = await runPostGameHindsightReview({ game, cloudClient: cloud, badCasesDir: tmp });
    assert(calls === 1 && captured === r.prompt, "分歧局应只发 1 次云端请求且 Prompt 一致");
    assert(r.ok === true && r.source === "gemini" && r.review.points[0].turn === 5, "原有 JSON 结构应保持兼容");
    assert(r.card.includes("先算清场") && r.turningPoints.length === 1, "卡片与转折点结构保持兼容");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function testNoDivergenceMinimalArchive() {
  const game = consistentGame();
  assert(extractTurningPoints(game).length === 0, "全场无分歧应筛出 0 个复盘重点");
  let calls = 0;
  const cloud = { configured: true, async generatePostGameReview() { calls += 1; return { ok: true, status: "ready", advice: { summary: "不应调用", points: [] } }; } };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-div-bc2-"));
  try {
    const r = await runPostGameHindsightReview({ game, cloudClient: cloud, badCasesDir: tmp });
    assert(calls === 0, "无分歧不得消耗云端 Token");
    assert(r.ok === false && r.source === "local" && r.status === "no_divergence", `无分歧应走极简归档，实际 ${r.status}`);
    assert(r.review === null && r.turningPoints.length === 0 && r.card.includes("无分歧") && r.card.split("\n").length === 1, "无分歧仅单句归档");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function mkDoc() {
  const mk = () => ({
    hidden: false, textContent: "", className: "", children: [],
    classList: { toggle() {}, add() {}, remove() {} },
    appendChild() {}, addEventListener() {},
  });
  const map = {};
  for (const id of ["hindsightReviewCard", "hindsightTitle", "hindsightMeta", "hindsightBody", "hindsightCloseBtn"]) map[id] = mk();
  map.hindsightReviewCard.hidden = true;
  return { doc: { getElementById: (id) => map[id] || null, createElement: () => mk() }, els: map };
}

async function testDesktopPopupSuppressed() {
  const { doc, els } = mkDoc();
  const view = createHindsightReviewView({ doc, syncHeight: () => {} });
  assert(els.hindsightReviewCard.hidden === true, "小悬浮窗默认隐藏");
  const gemini = { key: "g-1", source: "gemini", result: "loss", finalTurn: 7, summary: "总评", points: [{ turn: 5, verdict: "失误", reason: "r", lesson: "l" }], card: "总评" };
  assert(view.render(gemini) === false && els.hindsightReviewCard.hidden === true, "桌面小悬浮复盘弹窗默认不自动弹出");

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-div-audit-"));
  try {
    const spy = mkSpy();
    let sentPrompt = "";
    const state = {
      cloudClient: {
        configured: true,
        async generatePostGameReview(p) {
          sentPrompt = p;
          return { ok: true, status: "ready", advice: { summary: "T5 AI误判", points: [{ turn: 5, verdict: "失误", reason: "AI漏看AOE", lesson: "先算清场" }] } };
        },
      },
      selectedDeckFull: { "卡组原型": "兆示萨" }, lastOppArchetype: "快攻猎", gameSeq: 1,
      windowManager: {
        showTrackers: spy.fn("showTrackers"), setTrackerSideVisible: spy.fn("setTrackerSideVisible"),
        sendTrackerSide: spy.fn("sendTrackerSide"), sendTracker: spy.fn("sendTracker"),
      },
    };
    const loop = createBlunderLoop({
      state, userDataDir: tmp, smokeTest: false, log: () => {},
      pushPanelState: spy.fn("pushPanelState"), flushTrackerPush: () => {},
    });
    loop.onTrackerSnapshot(
      mkHindsightSnap(5, { myHp: 18, oppHp: 28, myHand: ["火球术", "烈焰风暴"] }),
      { hasLethal: false, lethalSteps: [], playSuggestion: { summary: "解场", plan: { plays: [{ name: "烈焰风暴" }] } } }
    );
    loop.onCardPlayed({ name: "火球术", cardId: "C_火球术", turn: 5, isCoinCard: false });
    loop.onGameEnd({ result: "loss", turns: 5, fingerprint: "seed:div-wiring", friendlyClassZh: "萨满", oppClassZh: "猎人" });
    await new Promise((r) => setTimeout(r, 20));
    assert(state.lastPostGameReview && state.lastPostGameReview.source === "gemini", "后台复盘生成与落盘保留");
    assert(sentPrompt.includes("AI推荐:烈焰风暴") && sentPrompt.includes("实际出:火球术"), "局末采集器应把 AI 推荐与实际动作带入分歧 Prompt");
    assert(spy.count("showTrackers") === 0 && spy.count("setTrackerSideVisible") === 0, "复盘不得拉起桌面小悬浮窗或抢焦点");
    assert(spy.count("pushPanelState") === 1, "仍应补推主客户端面板状态以保留复盘页查看");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = async function testPostgameDivergenceSelfAudit() {
  console.log("\n=== 105. 赛后复盘分歧回合 AI 自我纠错 + 桌面小悬浮窗下线断言 ===");
  await testDivergenceFilterAndPrompt();
  await testNoDivergenceMinimalArchive();
  await testDesktopPopupSuppressed();
  console.log("  [PASS] 分歧回合筛选 + 一致回合不占重点 + 自我反思 Prompt + 无分歧极简归档 + 小弹窗不自动弹出");
};
