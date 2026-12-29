"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert } = require("../helpers");
const { rawBoard, play } = require("../helpers/boardFixtures");
const {
  mkHindsightSnap,
  fullHindsightGame,
  coinRetentionCase,
  aoeOrderCase,
} = require("../helpers/hindsightFixtures");
const { analyzeTurn, ISSUE_TYPES } = require("../../../src/core/replayAuditor");
const {
  extractTurningPoints,
  buildHindsightPrompt,
  parseHindsightResponse,
  runPostGameHindsightReview,
} = require("../../../src/core/postGameHindsightReview");
const { createBlunderLoop } = require("../../../src/main/blunderWiring");
const { GeminiClient } = require("../../../src/main/geminiClient");

/**
 * 76. 赛后复盘重构：本地硬失误门禁 + 单次上帝视角 Gemini 深度复盘。
 * 覆盖：保留幸运币不再误报 / 确定性错斩与逆序捕获 / 端到端转折点提取与脱敏请求 / 降级与去重。
 */

const board = (over = {}) => rawBoard({ mana: 1, turn: 3, ...over });

// ---------- T1：保留幸运币单出女巫的学徒，不再误报 ----------
function testCoinRetentionNoFalsePositive() {
  const { idx, tac, turn, weakTurn, weakTac, hardTac, hardTurn } = coinRetentionCase();
  const issues = analyzeTurn(turn, { tactical: tac, cardIdIndex: idx });
  assert(
    !issues.some((i) => i.type === "line_divergence"),
    `保留幸运币单出学徒不该被判路线分歧，实际 ${JSON.stringify(issues)}`
  );
  assert(issues.length === 0, `该回合不该有任何硬失误，实际 ${JSON.stringify(issues)}`);

  const weakIssues = analyzeTurn(weakTurn, { tactical: weakTac });
  assert(
    !weakIssues.some((i) => i.type === "line_divergence"),
    `微弱静态分差不该报分歧，实际 ${JSON.stringify(weakIssues)}`
  );

  // 真正的硬分歧（分差 >= 22 且推荐不含杂毛交币）仍要捕获
  const hardIssues = analyzeTurn(hardTurn, { tactical: hardTac });
  const div = hardIssues.find((i) => i.type === "line_divergence");
  assert(div && div.scoreDelta >= 22, `大分差硬分歧应被捕获，实际 ${JSON.stringify(hardIssues)}`);
}

// ---------- T2：确定性错斩 / 确定性逆序 ----------
function testHardMistakesCaptured() {
  // 确定性错斩
  const tac = { hasLethal: true, maxTotalDamage: 9, oppEffectiveHp: 7, lethalSteps: ["场攻+火球斩杀"] };
  const missed = analyzeTurn(
    { turn: 5, rawBoard: board({ oppHp: 7 }), plays: [play("火球术", "CS2_029", 4, 5)], oppEffHpAtEnd: 7 },
    { tactical: tac }
  );
  const ml = missed.find((i) => i.type === "missed_lethal");
  assert(ml && ml.detail.includes("7 血"), `确定性错斩必须捕获，实际 ${JSON.stringify(missed)}`);
  const killed = analyzeTurn(
    { turn: 5, rawBoard: board({ oppHp: 7 }), plays: [play("火球术", "CS2_029", 4, 5)], oppEffHpAtEnd: 0 },
    { tactical: tac }
  );
  assert(!killed.some((i) => i.type === "missed_lethal"), "真斩杀不该报漏斩");

  // 确定性逆序：先拍随从再放对称 AOE → 自己随从多吃自伤
  const { idx, raw: aoeRaw } = aoeOrderCase();
  const aoeIssues = analyzeTurn(
    {
      turn: 5,
      rawBoard: aoeRaw,
      plays: [play("女巫的学徒", "GIL_531", 0, 5), play("地狱烈焰", "CS2_062", 4, 5)],
      oppEffHpAtEnd: 30,
    },
    { tactical: { hasLethal: false }, cardIdIndex: idx }
  );
  const oi = aoeIssues.find((i) => i.type === "order_issue");
  assert(oi && /全场AOE|自伤|多吃伤害/.test(oi.detail), `对称 AOE 逆序应报自伤，实际 ${JSON.stringify(aoeIssues)}`);
  // 正确顺序（先 AOE 再上随从）不报
  const goodOrder = analyzeTurn(
    {
      turn: 5,
      rawBoard: aoeRaw,
      plays: [play("地狱烈焰", "CS2_062", 4, 5), play("女巫的学徒", "GIL_531", 0, 5)],
      oppEffHpAtEnd: 30,
    },
    { tactical: { hasLethal: false }, cardIdIndex: idx }
  );
  assert(!goodOrder.some((i) => i.type === "order_issue"), "先 AOE 再上随从不该报逆序");
  // 软指责已删除：先打牌后过牌不再报
  const drawIssues = analyzeTurn(
    { turn: 5, rawBoard: board(), plays: [play("火球术", "CS2_029", 4, 5), play("奥术智慧", "CS2_023", 3, 5)], oppEffHpAtEnd: 30 },
    { tactical: { hasLethal: false } }
  );
  assert(!drawIssues.some((i) => i.type === "order_issue"), "节奏类过牌指责应被过滤");
  assert(JSON.stringify(ISSUE_TYPES) === JSON.stringify(["missed_lethal", "order_issue", "line_divergence"]), "ISSUE_TYPES 保持");
}

// ---------- T3：端到端上帝视角复盘 ----------
async function testEndToEndHindsight() {
  const game = fullHindsightGame();
  assert(game.turns.length === 5, `应采集 5 个回合，实际 ${game.turns.length}`);
  const pts = extractTurningPoints(game);
  assert(pts.length >= 2 && pts.length <= 3, `应提取 Top2-3 转折点，实际 ${pts.length}`);
  const turnNos = pts.map((p) => p.turn);
  assert(turnNos.join(",") === [...turnNos].sort((a, b) => a - b).join(","), "转折点应按回合号升序");
  assert(turnNos.includes(5) && turnNos.includes(7), `应命中大幅波动回合 T5/T7，实际 ${turnNos}`);
  const p5 = pts.find((p) => p.turn === 5);
  assert(p5.nextDraw.includes("烈焰风暴"), `T5 下回合实际抽到应含烈焰风暴，实际 ${JSON.stringify(p5.nextDraw)}`);
  assert(p5.oppKeyCards.includes("杀戮命令"), `T5 对手关键牌应含杀戮命令，实际 ${JSON.stringify(p5.oppKeyCards)}`);
  assert(p5.oppArchetype === "快攻猎" && p5.result === "loss" && p5.finalTurn === 8, "转折点应带敌方最终形态/胜负/致死回合");
  assert(pts.some((p) => p.turn === 7 && p.nextDraw.includes("地狱烈焰")), "T7 下回合抽到应含地狱烈焰");

  const prompt = buildHindsightPrompt(game, pts);
  assert(prompt.includes("【事后】") && prompt.includes("下回合抽") && prompt.includes("敌关键牌"), "Prompt 应附上帝视角真相");
  assert(prompt.includes("合理决策") && prompt.includes("关键伏笔"), "Prompt 应要求区分当时合理决策与关键伏笔");
  assert(prompt.includes("纯JSON") && prompt.includes('"points"'), "Prompt 应要求结构化 JSON 输出");
  assert(!prompt.includes("5822") && !prompt.includes("secret"), "Prompt 必须脱敏 BattleTag 与本地路径");
  assert(prompt.includes("玩家") && prompt.includes("[路径]"), "脱敏后应替换为玩家/[路径]");
  assert(prompt.includes("快攻猎") && prompt.includes("T5"), "Prompt 应含敌方最终形态与转折回合");

  // 单次云端请求 + 去重（自动错题落盘隔离到 os.tmpdir()，结束后清理）
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-hindsight-bc-"));
  try {
    let calls = 0;
    let captured = "";
    const cloud = {
      configured: true,
      async generatePostGameReview(p) {
        calls += 1;
        captured = p;
        return {
          ok: true,
          status: "ready",
          model: "gemini-test",
          advice: { summary: "关键伏笔在 T6 没解场", points: [{ turn: 6, verdict: "关键伏笔", reason: "该回合没解场导致血量崩盘", lesson: "先保血再铺场" }] },
        };
      },
    };
    const seen = new Set();
    const r1 = await runPostGameHindsightReview({ game, cloudClient: cloud, seenKeys: seen, badCasesDir: tmp });
    assert(calls === 1, `每局只允许 1 次云端请求，实际 ${calls}`);
    assert(captured === r1.prompt, "云端收到的应是脱敏后的结构化 Prompt");
    assert(r1.ok === true && r1.source === "gemini" && r1.status === "ready", `云端复盘应成功，实际 ${JSON.stringify(r1.status)}`);
    assert(r1.review.summary.includes("关键伏笔") && r1.review.points[0].turn === 6, "应解析结构化复盘结论");
    assert(r1.card.includes("关键伏笔") && r1.card.includes("先保血再铺场"), "复盘卡片应含结论与教训");

    const r2 = await runPostGameHindsightReview({ game, cloudClient: cloud, seenKeys: seen, badCasesDir: tmp });
    assert(calls === 1 && r2.status === "already_reviewed", "同一局重复触发不得再次请求云端");

    // 无 Key 静默降级本地硬失误清单
    const r3 = await runPostGameHindsightReview({ game, cloudClient: null, badCasesDir: tmp });
    assert(r3.ok === false && r3.source === "local" && r3.status === "not_configured", "无 Key 应降级本地");
    assert(r3.turningPoints.length === pts.length, "降级后仍保留转折点");
    assert(r3.card.includes("本地") && r3.card.includes("可斩") && r3.card.includes("12 血"), "降级卡片应列本地硬失误");
    const rNoKey = await runPostGameHindsightReview({ game, cloudClient: { configured: false }, badCasesDir: tmp });
    assert(rNoKey.source === "local" && rNoKey.status === "not_configured", "未配置云端也走本地");

    // 网络异常静默降级
    const broken = { configured: true, async generatePostGameReview() { throw new Error("network down"); } };
    const r4 = await runPostGameHindsightReview({ game, cloudClient: broken, badCasesDir: tmp });
    assert(r4.ok === false && r4.source === "local" && r4.status === "error", "网络异常应静默降级本地");
    assert(r4.card.includes("本地"), "异常降级仍输出本地卡片");
    assert(fs.readdirSync(tmp).some((f) => f.endsWith(".json")), "自动错题应落盘至临时目录");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  assert(!fs.existsSync(tmp), "复盘测试临时错题目录应已清理");

  // 解析器：fenced JSON 可解析，垃圾返回 null
  const parsed = parseHindsightResponse('```json\n{"summary":"ok","points":[{"turn":3,"verdict":"合理","reason":"r","lesson":"l"}]}\n```');
  assert(parsed && parsed.summary === "ok" && parsed.points[0].turn === 3, "应解析 markdown 包裹的 JSON");
  assert(parseHindsightResponse("not json") === null, "垃圾输入返回 null");
}

// ---------- T4：GeminiClient 方法 + blunderWiring 局末接线 ----------
async function testWiringAndGeminiClient() {
  let sent = null;
  const gc = new GeminiClient({
    apiKey: "sk-test-1234567890abcdef",
    model: "gemini-test",
    fetchImpl: async (url, opts) => {
      sent = { url, body: JSON.parse(opts.body) };
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ summary: "s", points: [{ turn: 6, verdict: "失误", reason: "r", lesson: "l" }] }) } }],
        }),
      };
    },
  });
  const gr = await gc.generatePostGameReview("复盘prompt");
  assert(gr.ok === true && gr.advice.summary === "s" && gr.advice.points[0].turn === 6, "GeminiClient 应返回结构化复盘");
  assert(sent && sent.body.messages[0].content === "复盘prompt", "请求应带复盘 Prompt");
  const noKey = await new GeminiClient({ apiKey: "" }).generatePostGameReview("p");
  assert(noKey.ok === false && noKey.status === "not_configured", "无 Key 客户端直接 not_configured");

  // blunderWiring 局末接线：采集快照+出牌 → 局末最多 1 次云端请求 → state.lastPostGameReview
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-hindsight-"));
  try {
    let cloudCalls = 0;
    const state = {
      cloudClient: {
        configured: true,
        async generatePostGameReview() {
          cloudCalls += 1;
          return { ok: true, status: "ready", advice: { summary: "局末复盘OK", points: [] } };
        },
      },
      selectedDeckFull: { "卡组原型": "兆示萨" },
      lastOppArchetype: "快攻猎",
    };
    const logs = [];
    const loop = createBlunderLoop({ state, userDataDir: tmp, smokeTest: false, log: (m) => logs.push(m) });
    for (const [turn, s] of [
      [5, { myHp: 18, oppHp: 28, myAtk: 1, oppAtk: 8, myHand: ["火球术", "寒冰箭"], oppPlayed: ["血沼迅猛龙", "杀戮命令"] }],
      [6, { myHp: 18, oppHp: 12, myAtk: 5, oppAtk: 3, myHand: ["寒冰箭", "烈焰风暴"], oppPlayed: ["血沼迅猛龙", "杀戮命令"] }],
    ]) {
      loop.onTrackerSnapshot(mkHindsightSnap(turn, s), { hasLethal: false, lethalSteps: [], playSuggestion: null });
      loop.onCardPlayed({ name: "火球术", cardId: "C_火球术", turn, isCoinCard: false });
    }
    loop.onGameEnd({ result: "loss", turns: 6, fingerprint: "seed:wiring-1", friendlyClassZh: "萨满", oppClassZh: "猎人" });
    await new Promise((r) => setTimeout(r, 20));
    assert(cloudCalls === 1, `局末应只发 1 次云端复盘，实际 ${cloudCalls}`);
    assert(state.lastPostGameReview && state.lastPostGameReview.ok === true, "局末复盘结果应写入 state");
    assert(state.lastPostGameReview.source === "gemini" && state.lastPostGameReview.card.includes("局末复盘OK"), "复盘卡片应含云端结论");
    assert(logs.some((l) => l.includes("[hindsight]") && l.includes("source=gemini")), "应输出脱敏诊断日志");

    // 同一 displayTurn 的敌方动作不得倒灌，实战与建议、费用必须分开落盘。
    const local = {};
    const dir = path.join(tmp, "cases");
    const replay = createBlunderLoop({ state: local, userDataDir: tmp, badCasesDir: dir,
      cloudFetch: async () => { throw new Error("offline"); }, log: () => {} });
    const start = mkHindsightSnap(5, { myHp: 5, oppHp: 30, oppAtk: 5 });
    start.boardSnapshot.mana = { avail: 3, max: 5 };
    start.boardSnapshot.me.hand = [
      { id: "wall", name: "守卫", type: "M", hp: 4, atk: 1, cost: 3, taunt: true },
      { id: "draw", name: "过牌", cardId: "TEST_1", type: "S", cost: 1 },
    ];
    replay.onTrackerSnapshot(start, null);
    replay.onCardPlayed({ turn: 5, name: "幸运币", isCoinCard: true, cost: 0 });
    replay.onCardPlayed({ turn: 5, entityId: "draw", cardId: "TEST_1", cost: 1 });
    start.boardSnapshot.isMyTurn = false;
    start.boardSnapshot.me.hp = 0;
    start.boardSnapshot.opp.minions = [];
    replay.onTrackerSnapshot(start, null);
    replay.onGameEnd({ result: "loss", turns: 5, fingerprint: "seed:defense" });
    await new Promise(resolve => setImmediate(resolve));
    const issue = local.lastPostGameReview.localIssues[0];
    assert.strictEqual(issue.type, "missed_defense");
    assert.strictEqual(issue.actualPlay, "幸运币→过牌");
    assert.strictEqual(issue.bestPlay, "守卫");
    const record = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), "utf8"));
    assert.deepStrictEqual(record.stateSnapshot.me.mana, { avail: 3, max: 5 });
    assert.deepStrictEqual(record.coachPlan.steps.map(s => s.name), ["守卫"]);

    const safe = mkHindsightSnap(5, { myHp: 5, oppHp: 30 });
    safe.boardSnapshot.me.hand = [{ name: "墙", type: "M", cost: 2, taunt: true, hp: 2 }];
    replay.onTrackerSnapshot(safe, null);
    safe.boardSnapshot.isMyTurn = false;
    safe.boardSnapshot.opp.minions = [{ atk: 9, hp: 9 }];
    replay.onTrackerSnapshot(safe, null);
    replay.onGameEnd({ result: "loss", turns: 5, fingerprint: "seed:late-threat" });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepStrictEqual(local.lastPostGameReview.localIssues, [], "对手后来才下的怪不能追判漏防");

    // 冒烟模式不联网
    const smokeState = { cloudClient: state.cloudClient, selectedDeckFull: null };
    const smokeLoop = createBlunderLoop({ state: smokeState, userDataDir: tmp, smokeTest: true, log: () => {} });
    smokeLoop.onTrackerSnapshot(mkHindsightSnap(5, { myHp: 18, oppHp: 28, myHand: ["火球术"], oppPlayed: ["杀戮命令"] }), null);
    smokeLoop.onGameEnd({ result: "loss", turns: 5, fingerprint: "seed:smoke-1" });
    await new Promise((r) => setTimeout(r, 10));
    assert(cloudCalls === 1, "冒烟模式不得触发云端复盘");
    assert(!smokeState.lastPostGameReview, "冒烟模式不产出云端复盘");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function testArenaBlunders() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-arena-blunder-"));
  try {
    const ends = [], synced = [], lookups = [], reads = [];
    const state = { isArenaMatch: false };
    const loop = createBlunderLoop({
      state, userDataDir: tmp, badCasesDir: tmp, log: () => {},
      telemetry: { logBlunderEnd: e => ends.push(e) },
      resolveMetaMatch: () => { reads.push("meta"); return { slug: "mage" }; },
    });
    loop.syncClient.recordAndSync = async b => synced.push(b);
    loop.syncClient.getLocalMatchupBlunders = (...args) => { lookups.push(args); return []; };
    loop.syncClient.fetchMatchupBlunders = async () => [];
    const radar = { state: "locked", slug: "hunter" };
    const snap = mkHindsightSnap(5, { myHp: 20, oppHp: 3, myAtk: 5 });
    const lethal = { hasLethal: true, lethalSteps: ["攻击"] };
    const end = { result: "loss", turns: 6 };
    snap.opponent.radar = radar;
    loop.onTrackerSnapshot(snap, null);
    for (const key of ["selectedDeckFull", "autoMatch", "lastOppArchetype", "lastOppRadarSlug"]) {
      Object.defineProperty(state, key, { configurable: true, get() { reads.push(key); return "old"; } });
    }
    snap.isArena = true;
    assert.strictEqual(loop.resolveBlunderReminder(snap, radar), null);
    loop.onTrackerSnapshot(snap, lethal);
    loop.onGameEnd({ ...end, fingerprint: "arena-hit" });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepStrictEqual([reads, lookups, synced], [[], [], []]);
    assert(ends[0].mySlug === "arena" && ends[0].oppSlug === "unknown" && ends[0].status === "hit:missed_lethal@T5");
    assert.strictEqual(state.lastPostGameReview.localIssues[0].type, "missed_lethal");
    assert.strictEqual(state.lastHindsightGame.oppArchetype, "");
    assert(!state.lastPostGameReview.prompt.includes("快攻猎"));

    loop.onGameCreate();
    for (const key of ["selectedDeckFull", "autoMatch", "lastOppArchetype", "lastOppRadarSlug"]) delete state[key];
    state.selectedDeckFull = { 卡组原型: "法师" };
    state.isArenaMatch = true;
    snap.isArena = false;
    loop.resolveBlunderReminder(snap, radar);
    loop.onTrackerSnapshot(snap, lethal);
    loop.onGameEnd({ ...end, isArena: false, fingerprint: "standard-hit" });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepStrictEqual(lookups, [["mage", "hunter"]]);
    assert(synced.length === 1 && ends[1].mySlug === "mage" && ends[1].oppSlug === "hunter");
    assert(state.lastHindsightGame.myDeckName === "法师" && state.lastHindsightGame.oppArchetype === "快攻猎");
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

module.exports = async function testPostGameHindsightReview() {
  console.log("\n=== 76. 赛后复盘重构（硬失误门禁 / 上帝视角转折点 / 单次Gemini / 降级）断言 ===");
  testCoinRetentionNoFalsePositive();
  testHardMistakesCaptured();
  await testEndToEndHindsight();
  await testWiringAndGeminiClient();
  await testArenaBlunders();
  console.log("  [PASS] 留币不误报 + 错斩/逆序硬门禁 + 转折点与脱敏请求 + 单次云端/本地降级 + 局末接线");
};
