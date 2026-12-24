"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { FIXTURES_DIR } = require("../helpers");
const { mkHindsightSnap } = require("../helpers/hindsightFixtures");
const {
  SOFT_CRASH_DROP_MIN, SOFT_CRASH_TOP_N, REVIEW_TCN_KEY_PREFIX,
  selectSoftCrashPoints, buildWinRateCurve, mergeSoftCrashTurningPoints,
} = require("../../../src/core/winRateCurveReview");
const {
  createHindsightCollector, extractTurningPoints, buildHindsightPrompt, runPostGameHindsightReview,
} = require("../../../src/core/postGameHindsightReview");
const { auditPowerLog, ISSUE_TYPES } = require("../../../src/core/replayAuditor");

/** 182. 赛后本地 85 维胜率曲线 + 软崩盘拐点（跌幅≥15%、Top1-2、TCN 隔离、契约不变），全部合成脱敏数据。 */

const ROOT = path.join(__dirname, "../../..");
const softOn = (pts, turn) => pts.find((p) => p.turn === turn);

function testSoftCrashThresholdAndTopN() {
  assert.strictEqual(SOFT_CRASH_DROP_MIN, 0.15);
  assert.strictEqual(SOFT_CRASH_TOP_N, 2);
  const curve = [
    { turn: 1, winRate: 0.70 }, { turn: 2, winRate: 0.47 }, { turn: 3, winRate: 0.35 },
    { turn: 4, winRate: 0.20 }, { turn: 5, winRate: 0.04 },
  ];
  const picked = selectSoftCrashPoints(curve);
  assert.deepStrictEqual(picked.map((p) => p.turn), [2, 5], `应只选跌幅最大的 Top2（T2/T5），实际 ${JSON.stringify(picked)}`);
  assert.deepStrictEqual(picked.map((p) => p.winRateDrop), [0.23, 0.16], "跌幅数值应按 round4 精确保留");
  assert(picked.every((p) => p.softCrash === true && p.winRateBefore > p.winRateAfter), "拐点应带 softCrash 标记与前后胜率");

  // 0.62 - 0.47 的 IEEE754 结果为 0.14999999999999997，15 个百分点整边界不得因浮点误差漏判；14 个百分点必须排除。
  const boundary = selectSoftCrashPoints([{ turn: 3, winRate: 0.62 }, { turn: 4, winRate: 0.47 }, { turn: 5, winRate: 0.33 }]);
  assert.deepStrictEqual(boundary.map((p) => p.turn), [4], `0.15 整边界应判软崩盘，实际 ${JSON.stringify(boundary)}`);
  assert.deepStrictEqual(selectSoftCrashPoints([{ turn: 1, winRate: 0.50 }, { turn: 2, winRate: 0.36 }]), [], "0.14 跌幅不得判软崩盘");
  assert.deepStrictEqual(selectSoftCrashPoints([]), [], "空曲线安全返回空数组");
}

function testTcnIsolationAndLightweightCurve() {
  const calls = [];
  const seq = [0.65, null, 0.45, 0.42, 0.70];
  const curve = buildWinRateCurve([
    { turn: 1, features: { myHp: 28 }, game: 0 },
    { turn: 2, features: { myHp: 20 }, game: 0 },
    { turn: 3, features: { myHp: 16 }, game: 0 },
    { turn: 1, features: { myHp: 30 }, game: 1 },
    { turn: 2, features: { myHp: 27 }, game: 1 },
  ], { gameKey: "unit", predictWinRate: (features, stepOpts) => { calls.push(stepOpts); return seq[calls.length - 1]; } });

  assert.strictEqual(calls.length, 5, "空胜率帧也应正常调用预测器并跳过曲线点");
  assert(calls.every((c) => c.gameKey.startsWith(`${REVIEW_TCN_KEY_PREFIX}:`)), "gameKey 必须使用 winrate-review 独立前缀");
  assert(calls[0].reset === true && calls[1].reset === false, "同一局首帧 reset:true、后续 reset:false");
  assert(calls[3].reset === true && calls[3].gameKey !== calls[0].gameKey, "换局首帧 reset:true 且 gameKey 按局区分");
  assert.deepStrictEqual(curve.map((p) => p.turn), [1, 3, 1, 2], "null 预测帧应从曲线跳过且不影响后续帧");
  for (const pt of curve) {
    assert.deepStrictEqual(Object.keys(pt).sort(), ["game", "turn", "winRate"], "曲线点只保留轻量数值字段，不挂快照引用");
  }
}

function buildSoftCrashGame() {
  const turns = [4, 5, 6, 7].map((turn) => ({
    turn, myHp: 24 - (turn - 4) * 3, oppHp: 26, myAtk: 3, oppAtk: 5,
    myPlays: turn === 5 ? ["火球术"] : ["符文短剑"], oppPlays: ["随从"], aiPlays: ["符文短剑"], aiSummary: "站场",
    drawn: turn === 7 ? ["烈焰风暴"] : [],
  }));
  return {
    key: "synthetic:soft-crash", result: "loss", finalTurn: 7, myDeckName: "合成卡组 玩家#2468 C:\\Users\\secret\\deck",
    oppArchetype: "快攻猎", turns, oppRevealed: [{ name: "随从" }],
    winRateCurve: [{ turn: 4, winRate: 0.65 }, { turn: 5, winRate: 0.63 }, { turn: 6, winRate: 0.40 }, { turn: 7, winRate: 0.38 }],
  };
}

async function testHindsightIntegrationAndPrompt() {
  const game = buildSoftCrashGame();
  const pts = extractTurningPoints(game);
  const p5 = softOn(pts, 5), p6 = softOn(pts, 6);
  assert(p5 && p5.divergent && !p5.softCrash, "原分歧回合 T5 应保留且不被误标软崩盘");
  assert(p6 && p6.softCrash && Math.abs(p6.winRateDrop - 0.23) < 1e-9, `非分歧但暴跌的 T6 应作为软崩盘入选，实际 ${JSON.stringify(pts)}`);
  assert(pts.length <= 3 && pts.every((p, i) => i === 0 || pts[i - 1].turn < p.turn), "合并后总数 ≤3 且回合严格升序");
  assert(Array.isArray(p6.nextDraw) && p6.nextDraw.includes("烈焰风暴") && Array.isArray(p6.oppKeyCards), "软崩盘拐点应补齐上帝视角字段");

  const prompt = buildHindsightPrompt(game, pts);
  assert(prompt.includes("【软崩盘】") && prompt.includes("63%") && prompt.includes("40%"), "Prompt 应写明软崩盘胜率变化");
  assert(prompt.includes("【软崩盘约束】") && prompt.includes("纯JSON"), "Prompt 应含软崩盘复盘约束且不破坏 JSON 契约");
  assert(!prompt.includes("2468") && !prompt.includes("secret") && prompt.includes("[路径]"), "Prompt 必须脱敏 BattleTag 与本地路径");

  // 无软崩盘时保持旧行为；显式 softCrashPoints 与合并函数兼容。
  const plain = mergeSoftCrashTurningPoints([{ turn: 5 }], { winRateCurve: [] }, null);
  assert.deepStrictEqual(plain, [{ turn: 5 }], "无软崩盘时原转折点结构原样保留");

  let calls = 0, captured = "";
  const cloud = {
    configured: true,
    async generatePostGameReview(p) {
      calls += 1; captured = p;
      return { ok: true, status: "ready", advice: { summary: "T6软崩盘伏笔", points: [{ turn: 6, verdict: "关键伏笔", reason: "误判场面交换", lesson: "先算对手爆发" }] } };
    },
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-soft-crash-bc-"));
  try {
    const r = await runPostGameHindsightReview({ game, cloudClient: cloud, badCasesDir: tmp });
    assert(calls === 1 && captured === r.prompt && r.ok === true && r.source === "gemini", "含软崩盘拐点应正常完成单次云端复盘");
    assert(r.turningPoints.some((p) => p.turn === 6 && p.softCrash), "复盘结果转折点应带软崩盘字段");
    assert(!Object.prototype.hasOwnProperty.call(r, "winRateCurve"), "持久化 review 不额外冗余整条曲线引用");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function testCollectorAndAuditPowerLogContract() {
  // 实时采集器：buildGame 产出轻量 winRateCurve，game.turns 不夹带 features / boardSnapshot。
  const c = createHindsightCollector();
  c.recordSnapshot(mkHindsightSnap(5, { myHp: 24, oppHp: 28, myHand: ["火球术"] }));
  c.recordSnapshot(mkHindsightSnap(6, { myHp: 12, oppHp: 28, myHand: ["火球术"] }));
  const g = c.buildGame({ result: "loss", turns: 6, fingerprint: "synthetic:collector-curve" });
  assert(g.winRateCurve.length === 2 && g.winRateCurve.every((p) => p.winRate > 0 && p.winRate < 1), "采集器应产出有效胜率曲线");
  assert(g.turns.every((t) => !("features" in t) && !("boardSnapshot" in t)), "game.turns 不得携带特征或原始快照对象");

  // Power.log 离线审计：issues / issueCounts / ISSUE_TYPES 完全不变，新曲线字段附加返回。
  const text = fs.readFileSync(path.join(FIXTURES_DIR, "sample_play_deviation.log"), "utf8");
  const off = auditPowerLog(text, { winRateCurve: false });
  assert.deepStrictEqual(off.winRateCurve, [], "winRateCurve:false 应返回空曲线");
  assert.deepStrictEqual(off.softCrashPoints, [], "winRateCurve:false 应返回空软崩盘列表");
  assert.deepStrictEqual(auditPowerLog(text).winRateCurve, [], "未显式开启 winRateCurve 时默认关闭，避免目录扫描被模型推理拖慢");
  const steps = [], probs = [0.65, 0.40];
  const on = auditPowerLog(text, { winRateCurve: true, predictWinRate: (features, stepOpts) => { steps.push(stepOpts); return probs[steps.length - 1] ?? 0.40; } });
  assert.deepStrictEqual(on.issueCounts, off.issueCounts, "winRateCurve 开启前后 issueCounts 必须完全一致");
  assert.deepStrictEqual(on.issues, off.issues, "winRateCurve 开启前后 issues 必须完全一致");
  assert.deepStrictEqual(ISSUE_TYPES, ["missed_lethal", "order_issue", "line_divergence"], "ISSUE_TYPES 不得新增软崩盘类型");
  assert(steps.length === on.turnCount && steps[0].reset === true && steps[1].reset === false, "auditPowerLog 首帧必须 reset:true 并传独立 gameKey");
  assert(steps.every((s) => s.gameKey.startsWith(`${REVIEW_TCN_KEY_PREFIX}:`)), "auditPowerLog TCN gameKey 必须带独立前缀");
  assert.strictEqual(on.winRateCurve.length, on.turnCount, "开启后每个有效回合应有曲线点");
  assert(on.softCrashPoints.length === 1 && on.softCrashPoints[0].turn === on.winRateCurve[1].turn && on.softCrashPoints[0].winRateDrop === 0.25,
    `离线审计应识别注入的 25 个百分点软崩盘，实际 ${JSON.stringify(on.softCrashPoints)}`);
}

function testFileBudgets() {
  const size = (rel) => fs.statSync(path.join(ROOT, rel)).size;
  const wr = size("src/core/winRateCurveReview.js"), pg = size("src/core/postGameHindsightReview.js"), ra = size("src/core/replayAuditor.js");
  assert(wr <= 20000, `winRateCurveReview.js 不得超 20KB，实际 ${wr}`);
  assert(pg <= 16000, `postGameHindsightReview.js 应控制在 16KB 预警线内，实际 ${pg}`);
  assert(ra <= 14500, `replayAuditor.js 应满足既有 14500B 上限，实际 ${ra}`);
  assert(!/require\(\s*["']electron["']\s*\)/.test(fs.readFileSync(path.join(ROOT, "src/core/winRateCurveReview.js"), "utf8")), "winRateCurveReview 零 Electron");
}

module.exports = async function section182() {
  console.log("\n=== 182. 赛后胜率曲线与软崩盘拐点（≥15% Top1-2 / TCN 隔离 / 契约不变 / 脱敏）断言 ===");
  testSoftCrashThresholdAndTopN();
  testTcnIsolationAndLightweightCurve();
  await testHindsightIntegrationAndPrompt();
  await testCollectorAndAuditPowerLogContract();
  testFileBudgets();
  console.log("  [PASS] 软崩盘阈值/Top2 + TCN reset 隔离 + Prompt 合并脱敏 + auditPowerLog 契约不变 + 体积红线");
};
