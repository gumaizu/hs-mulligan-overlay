"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert } = require("../helpers");
const { analyzeTurn, ISSUE_TYPES } = require("../../../src/core/replayAuditor");
const {
  createHindsightCollector,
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

function board({ oppHp = 30, mine = [], enemy = [], hand = [], mana = 1, turn = 3 } = {}) {
  return {
    active: true,
    isMyTurn: true,
    turn,
    displayTurn: turn,
    availableMana: mana,
    spellPower: 0,
    friendlyHand: hand,
    friendlyMinions: mine,
    friendlyLocations: [],
    friendlyHero: { health: 30, damage: 0, armor: 0 },
    friendlyHeroPower: null,
    opponentHero: { health: oppHp, damage: 0, armor: 0 },
    opponentMinions: enemy,
  };
}

function play(name, cardId, cost, turn = 3) {
  return { name, cardId, cost, turn };
}

// ---------- T1：保留幸运币单出女巫的学徒，不再误报 ----------
function testCoinRetentionNoFalsePositive() {
  const idx = new Map([
    ["GIL_531", { name: "女巫的学徒", cost: 0, type: "M" }],
    ["CS2_172", { name: "血沼迅猛龙", cost: 2, type: "M" }],
    ["GAME_005", { name: "幸运币", cost: 0, type: "S" }],
  ]);
  const hand = [
    { id: 1, cardId: "GIL_531", name: "女巫的学徒", cost: 0, cardType: "MINION", atk: 1, health: 1 },
    { id: 2, cardId: "GAME_005", name: "幸运币", cost: 0, cardType: "SPELL", isCoinCard: true },
    { id: 3, cardId: "CS2_172", name: "血沼迅猛龙", cost: 2, cardType: "MINION", atk: 3, health: 2 },
  ];
  const raw = board({ mana: 1, hand });
  const tac = {
    hasLethal: false,
    oppEffectiveHp: 30,
    playSuggestion: {
      summary: "交币铺场",
      steps: ["打出 幸运币", "打出 女巫的学徒", "打出 血沼迅猛龙"],
      plan: {
        plays: [
          { name: "幸运币", cardId: "GAME_005", cost: 0, type: "S", isTempMana: true },
          { name: "女巫的学徒", cardId: "GIL_531", cost: 0, type: "M", atk: 1, hp: 1 },
          { name: "血沼迅猛龙", cardId: "CS2_172", cost: 2, type: "M", atk: 3, hp: 2 },
        ],
      },
      alternatives: [],
    },
  };
  // 玩家保留幸运币、只单出 0 费女巫的学徒（与引擎推荐交币铺 2 费随从分差 33 分）
  const turn = { turn: 3, rawBoard: raw, plays: [play("女巫的学徒", "GIL_531", 0)], oppEffHpAtEnd: 30 };
  const issues = analyzeTurn(turn, { tactical: tac, cardIdIndex: idx });
  assert(
    !issues.some((i) => i.type === "line_divergence"),
    `保留幸运币单出学徒不该被判路线分歧，实际 ${JSON.stringify(issues)}`
  );
  assert(issues.length === 0, `该回合不该有任何硬失误，实际 ${JSON.stringify(issues)}`);

  // 微弱静态分差（1/2 火羽 vs 1/1 学徒，分差 3 < 22）同样过滤
  const weakRaw = board({
    mana: 2,
    hand: [
      { id: 1, cardId: "GIL_531", name: "女巫的学徒", cost: 0, cardType: "MINION", atk: 1, health: 1 },
      { id: 2, cardId: "CS2_172", name: "火羽精灵", cost: 1, cardType: "MINION", atk: 1, health: 2 },
    ],
  });
  const weakTac = {
    hasLethal: false,
    oppEffectiveHp: 30,
    playSuggestion: {
      summary: "出火羽",
      steps: ["打出 火羽精灵"],
      plan: { plays: [{ name: "火羽精灵", cardId: "CS2_172", cost: 1, type: "M", atk: 1, hp: 2 }] },
      alternatives: [{ summary: "出学徒", plan: { plays: [{ name: "女巫的学徒", cardId: "GIL_531", cost: 0, type: "M", atk: 1, hp: 1 }] } }],
    },
  };
  const weakIssues = analyzeTurn(
    { turn: 3, rawBoard: weakRaw, plays: [play("女巫的学徒", "GIL_531", 0)], oppEffHpAtEnd: 30 },
    { tactical: weakTac }
  );
  assert(
    !weakIssues.some((i) => i.type === "line_divergence"),
    `微弱静态分差不该报分歧，实际 ${JSON.stringify(weakIssues)}`
  );

  // 真正的硬分歧（分差 >= 22 且推荐不含杂毛交币）仍要捕获
  const hardRaw = board({
    mana: 6,
    hand: [
      { cardId: "CS2_023", name: "奥术智慧", cost: 3 },
      { cardId: "CS2_029", name: "火球术", cost: 4 },
    ],
    mine: [{ id: 1, cardId: "M", name: "3/3", atk: 3, health: 3, damage: 0 }],
    enemy: [{ id: 2, cardId: "E", name: "2/3", atk: 2, health: 3, damage: 0 }],
  });
  const hardTac = {
    hasLethal: false,
    oppEffectiveHp: 20,
    playSuggestion: {
      summary: "过牌+随从换怪",
      steps: ["打出 奥术智慧", "3/3 撞 2/3"],
      plan: { plays: [{ name: "奥术智慧", cardId: "CS2_023", cost: 3, type: "S" }, { name: "3/3", atk: 3, hp: 3, cost: 3, type: "M" }] },
      alternatives: [],
    },
  };
  const hardIssues = analyzeTurn(
    { turn: 5, rawBoard: hardRaw, plays: [play("火球术", "CS2_029", 4, 5)], oppEffHpAtEnd: 20 },
    { tactical: hardTac }
  );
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
  const idx = new Map([
    ["GIL_531", { name: "女巫的学徒", cost: 0, type: "M" }],
    ["CS2_062", { name: "地狱烈焰", cost: 4, type: "S" }],
  ]);
  const aoeRaw = board({
    mana: 4,
    hand: [
      { id: 1, cardId: "GIL_531", name: "女巫的学徒", cost: 0, cardType: "MINION" },
      { id: 2, cardId: "CS2_062", name: "地狱烈焰", cost: 4, cardType: "SPELL" },
    ],
  });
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
function mkSnap(turn, { myHp, oppHp, myAtk = 0, oppAtk = 0, myHand = [], oppPlayed = [] }) {
  const mkMinions = (n, atk) => Array.from({ length: n }, (_, i) => ({ id: `m${turn}-${i}`, atk, hp: 2 }));
  return {
    active: true,
    phase: "IN_GAME",
    displayTurn: turn,
    boardSnapshot: {
      active: true,
      displayTurn: turn,
      isMyTurn: turn % 2 === 1,
      mana: { avail: 2, max: 2 },
      me: { hp: myHp, armor: 0, minions: mkMinions(myAtk ? 1 : 0, myAtk), hand: myHand.map((n, i) => ({ id: `h${turn}-${i}`, cardId: `C_${n}`, name: n })) },
      opp: { hp: oppHp, armor: 0, minions: mkMinions(oppAtk ? 1 : 0, oppAtk) },
    },
    opponent: {
      playedCards: oppPlayed.map((n, i) => ({ cardId: `O_${n}`, name: n, cost: 3 })),
      prediction: { best: { archetype: "快攻猎" } },
    },
    oppDeckInference: { topArchetype: { name: "快攻猎" }, confidence: 0.82 },
  };
}

function mkFullGame() {
  const c = createHindsightCollector();
  const steps = [
    [4, { myHp: 30, oppHp: 28, myAtk: 1, oppAtk: 4, myHand: ["女巫的学徒", "火球术", "奥术智慧"], myPlays: ["女巫的学徒"], oppPlayed: ["血沼迅猛龙"] }],
    [5, { myHp: 18, oppHp: 28, myAtk: 1, oppAtk: 8, myHand: ["火球术", "奥术智慧", "寒冰箭"], myPlays: ["火球术"], oppPlayed: ["血沼迅猛龙", "杀戮命令"] }],
    [6, { myHp: 18, oppHp: 12, myAtk: 5, oppAtk: 3, myHand: ["奥术智慧", "寒冰箭", "烈焰风暴"], myPlays: ["奥术智慧"], oppPlayed: ["血沼迅猛龙", "杀戮命令", "动物伙伴"] }],
    [7, { myHp: 6, oppHp: 12, myAtk: 2, oppAtk: 9, myHand: ["寒冰箭", "烈焰风暴", "火球术"], myPlays: ["寒冰箭"], oppPlayed: ["血沼迅猛龙", "杀戮命令", "动物伙伴", "鹰角弓"] }],
    [8, { myHp: 0, oppHp: 12, myAtk: 0, oppAtk: 9, myHand: ["烈焰风暴", "火球术", "地狱烈焰"], myPlays: ["烈焰风暴"], oppPlayed: ["血沼迅猛龙", "杀戮命令", "动物伙伴", "鹰角弓"] }],
  ];
  for (const [turn, s] of steps) {
    c.recordSnapshot(mkSnap(turn, s));
    for (const n of s.myPlays) c.recordPlay({ name: n, cardId: `C_${n}`, turn });
  }
  return c.buildGame(
    { result: "loss", turns: 8, fingerprint: "seed:hindsight-1", friendlyClassZh: "萨满", oppClassZh: "猎人" },
    {
      myDeckName: "丸子小圣光#5822 的卡组 C:\\Users\\secret\\deck",
      oppArchetype: "快攻猎",
      localIssues: [{ type: "missed_lethal", turn: 6, detail: "本回合可斩（场攻+火球），但回合末对手仍有 12 血" }],
    }
  );
}

async function testEndToEndHindsight() {
  const game = mkFullGame();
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

  // 单次云端请求 + 去重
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
  const r1 = await runPostGameHindsightReview({ game, cloudClient: cloud, seenKeys: seen });
  assert(calls === 1, `每局只允许 1 次云端请求，实际 ${calls}`);
  assert(captured === r1.prompt, "云端收到的应是脱敏后的结构化 Prompt");
  assert(r1.ok === true && r1.source === "gemini" && r1.status === "ready", `云端复盘应成功，实际 ${JSON.stringify(r1.status)}`);
  assert(r1.review.summary.includes("关键伏笔") && r1.review.points[0].turn === 6, "应解析结构化复盘结论");
  assert(r1.card.includes("关键伏笔") && r1.card.includes("先保血再铺场"), "复盘卡片应含结论与教训");

  const r2 = await runPostGameHindsightReview({ game, cloudClient: cloud, seenKeys: seen });
  assert(calls === 1 && r2.status === "already_reviewed", "同一局重复触发不得再次请求云端");

  // 无 Key 静默降级本地硬失误清单
  const r3 = await runPostGameHindsightReview({ game, cloudClient: null });
  assert(r3.ok === false && r3.source === "local" && r3.status === "not_configured", "无 Key 应降级本地");
  assert(r3.turningPoints.length === pts.length, "降级后仍保留转折点");
  assert(r3.card.includes("本地") && r3.card.includes("可斩") && r3.card.includes("12 血"), "降级卡片应列本地硬失误");
  const rNoKey = await runPostGameHindsightReview({ game, cloudClient: { configured: false } });
  assert(rNoKey.source === "local" && rNoKey.status === "not_configured", "未配置云端也走本地");

  // 网络异常静默降级
  const broken = { configured: true, async generatePostGameReview() { throw new Error("network down"); } };
  const r4 = await runPostGameHindsightReview({ game, cloudClient: broken });
  assert(r4.ok === false && r4.source === "local" && r4.status === "error", "网络异常应静默降级本地");
  assert(r4.card.includes("本地"), "异常降级仍输出本地卡片");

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
      loop.onTrackerSnapshot(mkSnap(turn, s), { hasLethal: false, lethalSteps: [], playSuggestion: null });
      loop.onCardPlayed({ name: "火球术", cardId: "C_火球术", turn, isCoinCard: false });
    }
    loop.onGameEnd({ result: "loss", turns: 6, fingerprint: "seed:wiring-1", friendlyClassZh: "萨满", oppClassZh: "猎人" });
    await new Promise((r) => setTimeout(r, 20));
    assert(cloudCalls === 1, `局末应只发 1 次云端复盘，实际 ${cloudCalls}`);
    assert(state.lastPostGameReview && state.lastPostGameReview.ok === true, "局末复盘结果应写入 state");
    assert(state.lastPostGameReview.source === "gemini" && state.lastPostGameReview.card.includes("局末复盘OK"), "复盘卡片应含云端结论");
    assert(logs.some((l) => l.includes("[hindsight]") && l.includes("source=gemini")), "应输出脱敏诊断日志");

    // 冒烟模式不联网
    const smokeState = { cloudClient: state.cloudClient, selectedDeckFull: null };
    const smokeLoop = createBlunderLoop({ state: smokeState, userDataDir: tmp, smokeTest: true, log: () => {} });
    smokeLoop.onTrackerSnapshot(mkSnap(5, { myHp: 18, oppHp: 28, myHand: ["火球术"], oppPlayed: ["杀戮命令"] }), null);
    smokeLoop.onGameEnd({ result: "loss", turns: 5, fingerprint: "seed:smoke-1" });
    await new Promise((r) => setTimeout(r, 10));
    assert(cloudCalls === 1, "冒烟模式不得触发云端复盘");
    assert(!smokeState.lastPostGameReview, "冒烟模式不产出云端复盘");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = async function testPostGameHindsightReview() {
  console.log("\n=== 76. 赛后复盘重构（硬失误门禁 / 上帝视角转折点 / 单次Gemini / 降级）断言 ===");
  testCoinRetentionNoFalsePositive();
  testHardMistakesCaptured();
  await testEndToEndHindsight();
  await testWiringAndGeminiClient();
  console.log("  [PASS] 留币不误报 + 错斩/逆序硬门禁 + 转折点与脱敏请求 + 单次云端/本地降级 + 局末接线");
};
