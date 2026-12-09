"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { PowerLogParser } = require("../src/core/powerParser");
const { inspectLogConfig, ensurePowerLogConfig } = require("../src/core/logConfig");
const { DataClient, parseMulliganIndexJs, parseArchShardJs, buildCardIdIndex, buildDbfIdIndex } = require("../src/core/dataClient");
const {
  parseMulliganDataJs,
  resolveLocalPayload,
  readLocalPayload,
  statLocalPayload,
  compareTimestamps,
} = require("../src/core/localDataSource");
const {
  decodeDeckstring,
  matchDeckByCode,
  matchDeckByClassAndHand,
  DecksLogParser,
} = require("../src/core/deckDetector");
const { TrackerEngine, formatProbPct } = require("../src/core/trackerEngine");
const { predictOpponent } = require("../src/core/opponentPredictor");
const { MatchHistoryStore, formatLocalDateKey } = require("../src/core/matchHistory");
const { DeviationTracker } = require("../src/core/deviationTracker");
const { evaluateBoard } = require("../src/core/tacticalEngine");
const { evaluateMulligan, seOfImpact } = require("../src/core/matcher");

const FIXTURES_DIR = path.join(__dirname, "fixtures");

const OFFLINE_SAMPLE_DECK = {
  分区: "主流",
  场次档: "≥1万场",
  职业: "战士",
  职业英文: "warrior",
  卡组原型: "尤格战",
  卡组原型英文: "yogg-warrior",
  卡组代码: "AAECAQcG69YHstgHq+AH3fEHj/cHw4sIDOPmBqWFB8eHB+iHB5XCB5vCB5zCB6ngB/vgB5L3B5v3B4f8BwAA",
  总场次: 58450,
  "总胜率(%)": 56.67,
  对阵分布: [
    {
      对手职业: "萨满祭司",
      对手职业英文: "shaman",
      场次: 10574,
      "占比(%)": 18.09,
      "胜率(%)": 52.91,
      先手场次: 5228,
      "先手胜率(%)": 60.12,
      后手场次: 5346,
      "后手胜率(%)": 45.87,
    },
    {
      对手职业: "法师",
      对手职业英文: "mage",
      场次: 4129,
      "占比(%)": 7.06,
      "胜率(%)": 62.7,
      先手场次: 2083,
      "先手胜率(%)": 69.18,
      后手场次: 2046,
      "后手胜率(%)": 56.11,
    },
  ],
  对手留牌: {
    萨满祭司: {
      场次: 10574,
      "胜率(%)": 52.91,
      留: [
        ["BE_558", "石头护手", 91.96, 6.61, 2208],
        ["BE_561", "起源熔炉", 82.54, 2.18, 2085],
      ],
      换: [
        ["BE_572", "托维尔先锋", 78.47, -3.1, 1914],
        ["FIR_929", "活体烈焰", 79.66, -2.37, 1990],
      ],
    },
    法师: {
      场次: 4129,
      "胜率(%)": 62.7,
      留: [
        ["BE_572", "托维尔先锋", 84.38, 3.29, 794],
        ["BE_558", "石头护手", 88.89, 1.12, 864],
      ],
      换: [
        ["CORE_REV_990", "赤红深渊", 27.37, -2.45, 266],
        ["BE_561", "起源熔炉", 82.43, -1.98, 788],
      ],
    },
  },
  先后手留牌: {
    先手: {
      场次: 32242,
      "胜率(%)": 61.88,
      卡牌列表: [
        {
          卡牌ID: "BE_558",
          卡牌名称: "石头护手",
          费用: 1,
          "留牌率(%)": 91.2,
          "起手胜率(%)": 64.91,
          "起手胜率增益(%)": 3.03,
          换牌后在手次数: 9630,
        },
        {
          卡牌ID: "FIR_929",
          卡牌名称: "活体烈焰",
          费用: 2,
          "留牌率(%)": 79.42,
          "起手胜率(%)": 61.39,
          "起手胜率增益(%)": -0.49,
          换牌后在手次数: 8853,
        },
      ],
    },
    后手: {
      场次: 26208,
      "胜率(%)": 50.26,
      卡牌列表: [
        {
          卡牌ID: "BE_558",
          卡牌名称: "石头护手",
          费用: 1,
          "留牌率(%)": 90.54,
          "起手胜率(%)": 55.27,
          "起手胜率增益(%)": 5.01,
          换牌后在手次数: 10181,
        },
        {
          卡牌ID: "BE_561",
          卡牌名称: "起源熔炉",
          费用: 3,
          "留牌率(%)": 85.09,
          "起手胜率(%)": 54.29,
          "起手胜率增益(%)": 4.03,
          换牌后在手次数: 9853,
        },
        {
          卡牌ID: "BE_572",
          卡牌名称: "托维尔先锋",
          费用: 2,
          "留牌率(%)": 81.67,
          "起手胜率(%)": 49.41,
          "起手胜率增益(%)": -0.85,
          换牌后在手次数: 9445,
        },
        {
          卡牌ID: "CORE_REV_990",
          卡牌名称: "赤红深渊",
          费用: 1,
          "留牌率(%)": 30.74,
          "起手胜率(%)": 49.5,
          "起手胜率增益(%)": -0.76,
          换牌后在手次数: 5517,
        },
      ],
    },
  },
};

const OFFLINE_DBF_MAP = {
  "100001": ["BE_558", "石头护手", 1, "M", 0, 0, 0],
  "100002": ["BE_561", "起源熔炉", 3, "S", 0, 0, 0],
  "100003": ["BE_572", "托维尔先锋", 2, "M", 0, 0, 0],
  "100004": ["CORE_REV_990", "赤红深渊", 1, "L", 0, 0, 0],
  "100005": ["BE_855", "真实样本随从", 3, "M", 0, 0, 0],
  "100006": ["TIME_702", "潮起潮落", 2, "S", 0, 0, 0],
  "100007": ["CATA_136", "真实样本法术A", 1, "S", 0, 0, 0],
  "100008": ["BE_208", "真实样本法术B", 2, "S", 0, 0, 0],
  "100009": ["TIME_701", "时光扭曲", 1, "S", 0, 0, 0],
  "100010": ["JAIL_860", "典狱长之佑", 4, "S", 0, 0, 0],
  "100011": ["CORE_CS2_029", "火球术", 4, "S", 0, 1, 0],
  "100012": ["TTN_450t", "疫病", 1, "S", 0, 0, 0],
  "100013": ["TLC_460", "禁忌序列", 1, "S", -1, 0, 0],
  "100014": ["BE_150", "线圈携载机", 2, "M", 0, 0, 0],
  "100015": ["CORE_EDR_004_2026", "迅猛龙先锋", 3, "M", 0, 0, 0],
  "100016": ["TLC_EVENT_400", "围攻城门", 1, "S", 2, 0, 0],
  "100099": ["TECH_TEST_999", "测试针对牌", 4, "M", 0, 0, 0],
};

function runParserFixture(filename) {
  const parser = new PowerLogParser();
  const events = [];
  parser.on("game:create", (s) => events.push({ type: "game:create", state: s }));
  parser.on("mulligan:start", (s) => events.push({ type: "mulligan:start", state: s }));
  parser.on("mulligan:end", (s) => events.push({ type: "mulligan:end", state: s }));
  parser.on("game:end", (s) => events.push({ type: "game:end", state: s }));

  const text = fs.readFileSync(path.join(FIXTURES_DIR, filename), "utf8");
  parser.feedText(text);
  return { parser, events };
}

async function runTests() {
  console.log("=== 1. PowerLogParser 状态机断言 ===");

  // Test 1A: Going first (3 cards, duplicate BE_558, PowerTaskList noise, SendChoices collapse)
  const firstRes = runParserFixture("sample_first_mulligan.log");
  const firstStart = firstRes.events.filter((e) => e.type === "mulligan:start");
  const firstEnd = firstRes.events.filter((e) => e.type === "mulligan:end");
  assert.strictEqual(firstStart.length, 1, "PowerTaskList 噪声不应造成重复触发 mulligan:start");
  assert.strictEqual(firstEnd.length, 1, "应只触发一次 mulligan:end");
  assert.strictEqual(firstEnd[0].state.reason, "SendChoices", "点击确认换牌(SendChoices)后应立刻收起");
  assert.strictEqual(firstStart[0].state.friendlyClassZh, "战士");
  assert.strictEqual(firstStart[0].state.opponentClassZh, "萨满祭司");
  assert.strictEqual(firstStart[0].state.isCoin, false);
  assert.strictEqual(firstStart[0].state.sideLabel, "先手");
  assert.deepStrictEqual(
    firstStart[0].state.mulliganCards.map((c) => c.cardId),
    ["BE_558", "BE_558", "FIR_929"],
    "应按从左到右顺序保留重复起手牌"
  );
  console.log("  [PASS] 先手 3 张（含重复牌 + PowerTaskList 过滤 + SendChoices 立刻收起）");

  // Test 1B: Going second (PlayerID=2 as local, 4 cards, GAME_005 Coin excluded, game:end)
  const coinRes = runParserFixture("sample_coin_mulligan.log");
  const coinStart = coinRes.events.filter((e) => e.type === "mulligan:start");
  const coinEnd = coinRes.events.filter((e) => e.type === "mulligan:end");
  const coinGameEnd = coinRes.events.filter((e) => e.type === "game:end");
  assert.strictEqual(coinStart.length, 1);
  assert.strictEqual(coinEnd.length, 1);
  assert.strictEqual(coinEnd[0].state.reason, "SendChoices");
  assert.strictEqual(coinGameEnd.length, 1);
  assert.strictEqual(coinStart[0].state.localPlayerId, 2);
  assert.strictEqual(coinStart[0].state.opponentPlayerId, 1);
  assert.strictEqual(coinStart[0].state.friendlyClassZh, "战士");
  assert.strictEqual(coinStart[0].state.opponentClassZh, "法师");
  assert.strictEqual(coinStart[0].state.isCoin, true);
  assert.strictEqual(coinStart[0].state.sideLabel, "后手");
  assert.deepStrictEqual(
    coinStart[0].state.mulliganCards.map((c) => c.cardId),
    ["BE_558", "BE_561", "BE_572", "CORE_REV_990"],
    "后手 4 张牌应完整提取且排除幸运币 GAME_005"
  );
  console.log("  [PASS] 后手 4 张（PlayerID=2 + 排除 GAME_005 + 对局结束重置）");

  // Test 1C: Real sanitized Hearthstone log (Source=GameEntity, empty inline cardId, DINO_COIN1, CountMax=5, opponent DebugPrintEntitiesChosen)
  const realLines = fs
    .readFileSync(path.join(FIXTURES_DIR, "sample_real_coin_mulligan.log"), "utf8")
    .split(/\r?\n/);
  const realSendIdx = realLines.findIndex((l) => l.includes("SendChoices"));
  assert.ok(realSendIdx > 0);
  const realParser = new PowerLogParser();
  const realEvents = [];
  realParser.on("mulligan:start", (s) => realEvents.push({ type: "mulligan:start", state: s }));
  realParser.on("mulligan:end", (s) => realEvents.push({ type: "mulligan:end", state: s }));

  // Feed up to just before local SendChoices (already includes opponent's DebugPrintEntityChoices + DebugPrintEntitiesChosen)
  for (let i = 0; i < realSendIdx; i++) {
    realParser.feedLine(realLines[i]);
  }
  assert.strictEqual(realParser.getState().phase, "MULLIGAN", "对手选牌完成不应提前关闭本地 MULLIGAN 状态");
  const realStarts = realEvents.filter((e) => e.type === "mulligan:start");
  assert.strictEqual(realStarts.length, 1, "真实日志应只触发一次 mulligan:start");
  assert.strictEqual(realStarts[0].state.friendlyClassZh, "德鲁伊");
  assert.strictEqual(realStarts[0].state.opponentClassZh, "法师");
  assert.strictEqual(realStarts[0].state.isCoin, true);
  assert.strictEqual(realStarts[0].state.sideLabel, "后手");
  assert.deepStrictEqual(
    realStarts[0].state.mulliganCards.map((c) => c.cardId),
    ["BE_855", "TIME_702", "CATA_136", "BE_208"],
    "应从 SHOW_ENTITY 关联真实 CardID 并排除异画幸运币 DINO_COIN1"
  );

  // Now feed local SendChoices and verify immediate collapse
  for (let i = realSendIdx; i < realLines.length; i++) {
    realParser.feedLine(realLines[i]);
  }
  const realEnds = realEvents.filter((e) => e.type === "mulligan:end");
  assert.strictEqual(realEnds.length, 1);
  assert.strictEqual(realEnds[0].state.reason, "SendChoices");
  console.log("  [PASS] 真实脱敏日志（Source=GameEntity + SHOW_ENTITY 关联 + DINO_COIN1 排除 + 忽略对手 EntitiesChosen）");

  // Test 1D: Battlegrounds / non-standard ignored
  const bgRes = runParserFixture("sample_bg_ignore.log");
  assert.strictEqual(
    bgRes.events.filter((e) => e.type === "mulligan:start").length,
    0,
    "酒馆战棋/中立英雄模式不应误弹悬浮窗"
  );
  assert.strictEqual(bgRes.parser.getState().ignoredMode, true);
  console.log("  [PASS] 酒馆战棋/非标准模式静默忽略");

  // Test 1E: Quest Mage going first with empty TaskList= in DebugPrintEntityChoices header
  const questLines = fs
    .readFileSync(path.join(FIXTURES_DIR, "sample_quest_first_mulligan.log"), "utf8")
    .split(/\r?\n/);
  const questSendIdx = questLines.findIndex((l) => l.includes("SendChoices"));
  assert.ok(questSendIdx > 0);
  const questParser = new PowerLogParser();
  const questEvents = [];
  questParser.on("mulligan:start", (s) => questEvents.push({ type: "mulligan:start", state: s }));
  questParser.on("mulligan:end", (s) => questEvents.push({ type: "mulligan:end", state: s }));

  for (let i = 0; i < questSendIdx; i++) {
    questParser.feedLine(questLines[i]);
  }
  assert.strictEqual(questParser.getState().phase, "MULLIGAN", "任务法开局 TaskList= 为空时也应触发 MULLIGAN");
  const questStarts = questEvents.filter((e) => e.type === "mulligan:start");
  assert.strictEqual(questStarts.length, 1, "任务法开局应只触发一次 mulligan:start");
  assert.strictEqual(questStarts[0].state.isCoin, false);
  assert.strictEqual(questStarts[0].state.sideLabel, "先手");
  assert.strictEqual(questStarts[0].state.friendlyClassZh, "法师");
  assert.strictEqual(questStarts[0].state.opponentClassZh, "法师");
  assert.deepStrictEqual(
    questStarts[0].state.mulliganCards.map((c) => c.cardId),
    ["TLC_460", "BE_150", "CORE_EDR_004_2026"],
    "应完整提取任务法先手 3 张起手牌 (禁忌序列 / 线圈携载机 / 迅猛龙先锋)"
  );

  for (let i = questSendIdx; i < questLines.length; i++) {
    questParser.feedLine(questLines[i]);
  }
  const questEnds = questEvents.filter((e) => e.type === "mulligan:end");
  assert.strictEqual(questEnds.length, 1);
  assert.strictEqual(questEnds[0].state.reason, "SendChoices");
  console.log("  [PASS] 任务法真实脱敏日志（TaskList= 为空兼容 + 先手 3 张起手牌提取 + SendChoices 收起）");

  console.log("\n=== 2. log.config 隔离读写与节合并断言 ===");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-overlay-test-"));
  try {
    const tmpCfg = path.join(tmpDir, "log.config");
    fs.writeFileSync(
      tmpCfg,
      "[LoadingScreen]\r\nLogLevel=1\r\nFilePrinting=true\r\n\r\n[Zone]\r\nLogLevel=1\r\n",
      "utf8"
    );
    const s1 = inspectLogConfig(tmpCfg);
    assert.strictEqual(s1.configured, false);
    assert.strictEqual(s1.hasPowerSection, false);
    assert.strictEqual(s1.hasDecksSection, false);

    const writeRes = ensurePowerLogConfig(tmpCfg);
    assert.strictEqual(writeRes.ok, true);
    assert.strictEqual(writeRes.status.configured, true);
    assert.strictEqual(writeRes.status.fullyConfigured, true);
    assert.strictEqual(writeRes.status.hasPowerSection, true);
    assert.strictEqual(writeRes.status.hasDecksSection, true);
    assert.strictEqual(writeRes.status.decksConfigured, true);
    assert.strictEqual(writeRes.status.decksLogLevel, 1);
    assert.strictEqual(writeRes.status.decksFilePrinting, true);
    assert.strictEqual(writeRes.status.decksVerbose, true);
    assert.ok(fs.existsSync(writeRes.backupPath), "应自动生成 .bak 备份");

    const written = fs.readFileSync(tmpCfg, "utf8");
    assert.ok(written.includes("[LoadingScreen]"), "应保留原有 [LoadingScreen] 节");
    assert.ok(written.includes("[Zone]"), "应保留原有 [Zone] 节");
    assert.ok(written.includes("[Power]"), "应写入 [Power] 节");
    assert.ok(written.includes("[Decks]"), "应写入 [Decks] 节");
    assert.ok(written.includes("LogLevel=1"));
    assert.ok(written.includes("FilePrinting=true"));
    assert.ok(written.includes("Verbose=true"));
    console.log("  [PASS] log.config 检测、备份、INI 节级合并写入 ([Power] + [Decks])");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log("\n=== 3. 数据解析、cardId 反向索引与 Matcher 断言 ===");
  // Test safe JS extractors without eval
  const mockIndexJs = `window.FIRESTONE_MULLIGAN_DATA = ${JSON.stringify({
    自动同步时间: "2026-12-07T00:00:00.000Z",
    卡组列表: [{ 卡组代码: "CODE_1", 卡组原型英文: "yogg-warrior" }],
  })};\nwindow.FIRESTONE_INDEX_ONLY = true;\n`;
  const parsedIdx = parseMulliganIndexJs(mockIndexJs);
  assert.strictEqual(parsedIdx["卡组列表"][0]["卡组代码"], "CODE_1");

  const mockShardJs = `window.FIRESTONE_ARCH = window.FIRESTONE_ARCH || {};\nwindow.FIRESTONE_ARCH["yogg-warrior"] = ${JSON.stringify([OFFLINE_SAMPLE_DECK])};\nwindow.FIRESTONE_ARCH_META = {};\n`;
  const parsedShard = parseArchShardJs(mockShardJs, "yogg-warrior");
  assert.strictEqual(parsedShard.length, 1);

  // Test DataClient retry & non-retryable 404 behavior
  let retryAttempts = 0;
  const retryClient = new DataClient({
    retries: 2,
    retryDelayMs: 10,
    fetchImpl: async () => {
      retryAttempts += 1;
      if (retryAttempts <= 2) {
        throw new Error("Simulated transient timeout");
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'W/"retry-ok"' },
        text: async () => mockShardJs,
      };
    },
  });
  retryClient.seedOfflineData({
    indexPayload: {
      自动同步时间: "2026-12-07T00:00:00.000Z",
      卡组列表: [{ 卡组代码: OFFLINE_SAMPLE_DECK["卡组代码"], 卡组原型英文: "yogg-warrior" }],
    },
  });
  const shardLoaded = await retryClient.loadArchShard("yogg-warrior");
  assert.strictEqual(retryAttempts, 3, "瞬态失败后应自动重试至第 3 次成功");
  assert.strictEqual(shardLoaded.length, 1);
  assert.ok(
    retryClient.decksByCode.get(OFFLINE_SAMPLE_DECK["卡组代码"])["先后手留牌"],
    "重试加载分片成功后应补全 先后手留牌 数据"
  );

  let nonRetryAttempts = 0;
  const client404 = new DataClient({
    retries: 2,
    retryDelayMs: 10,
    fetchImpl: async () => {
      nonRetryAttempts += 1;
      return {
        ok: false,
        status: 404,
        headers: { get: () => null },
        text: async () => "Not Found",
      };
    },
  });
  await assert.rejects(() => client404.loadArchShard("missing-arch"), /HTTP 404/);
  assert.strictEqual(nonRetryAttempts, 1, "HTTP 404 等不可重试错误不应无效重试");

  // Test reverse index dbfId -> cardId
  const offlineCardIdx = buildCardIdIndex(OFFLINE_DBF_MAP);
  assert.strictEqual(offlineCardIdx.get("BE_558").name, "石头护手");
  assert.strictEqual(offlineCardIdx.get("TECH_TEST_999").name, "测试针对牌");
  assert.strictEqual(offlineCardIdx.get("TECH_TEST_999").cost, 4);

  // Attempt live fetch against hs-mulligan.pages.dev with graceful offline fallback
  let deckToUse = OFFLINE_SAMPLE_DECK;
  let cardIdIndexToUse = offlineCardIdx;
  let dataMode = "offline-fixture";

  const liveCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-overlay-live-"));
  try {
    const client = new DataClient({ cacheDir: liveCacheDir, timeoutMs: 8000 });
    const [idxRes, dbfRes] = await Promise.all([client.loadIndex(), client.loadDbfMap()]);
    assert.ok(idxRes.decks.length > 0, "线上索引应包含卡组");
    assert.ok(dbfRes.size > 500, "线上 dbf-map 反向索引应包含大量卡牌");

    // Verify string cardId lookup works on real live dbf-map reverse index
    const sampleLookup = client.cardIdIndex.get("BE_558") || client.cardIdIndex.values().next().value;
    assert.ok(sampleLookup && sampleLookup.name, "线上 cardId 反向索引应可查到牌名");

    const yogg =
      idxRes.decks.find((d) => d["卡组原型英文"] === "yogg-warrior") || idxRes.decks[0];
    const fullYogg = await client.getDeckFull(yogg["卡组代码"]);
    if (fullYogg && fullYogg["先后手留牌"]) {
      deckToUse = fullYogg;
      cardIdIndexToUse = client.cardIdIndex;
      dataMode = `live-pages-dev (${idxRes.decks.length} decks, ${dbfRes.size} cards in cardIdIndex)`;
    }
  } catch (err) {
    console.log(`  [INFO] 线上请求未连通（可能受沙盒/网络限制），降级使用内置离线快照: ${err.message}`);
  } finally {
    fs.rmSync(liveCacheDir, { recursive: true, force: true });
  }

  // Test seOfImpact accuracy
  const se = seOfImpact(64.91, 9630, OFFLINE_SAMPLE_DECK["先后手留牌"]["先手"]);
  assert.ok(se !== null && se > 0.2 && se < 0.8, `SE 计算值异常: ${se}`);

  // Test Matcher on Coin vs Mage (using offline sample deck for deterministic assertions on matchup override)
  const evalCoin = evaluateMulligan({
    deck: OFFLINE_SAMPLE_DECK,
    opponentClassZh: "法师",
    isCoin: true,
    handCards: [
      ...coinStart[0].state.mulliganCards,
      { entityId: 99, zonePos: 5, cardId: "TECH_TEST_999", entityName: "" },
    ],
    cardIdIndex: offlineCardIdx,
  });

  assert.strictEqual(evalCoin.sideLabel, "后手");
  assert.strictEqual(evalCoin.matchupSummary.sideWinrate, 56.11);
  // BE_572 基准 -0.85（对法师参考 +3.29，但那一层样本只有一百多场）→ 结论必须跟基准走。
  // 改判权已经收回：对位值只作提示，否则 140 场的对位数据能推翻 1000+ 场的通用结论。
  const tolvir = evalCoin.cards.find((c) => c.cardId === "BE_572");
  assert.strictEqual(
    tolvir.verdict.code,
    "flex",
    "结论由基准决定（-0.85 → 酌情），不得被对位参考改判"
  );
  assert.strictEqual(tolvir.oppOverride.direction, "keep");
  assert.strictEqual(tolvir.oppOverride.advisory, true, "对位值必须显式标成提示而非结论");
  // BE_561 基准 +2.18（n=2085）→ 留；对法师参考 -1.98（n=788）只作提示。
  // 旧规则会因为对位参考是「换」就把结论改成换、再打上「反直觉」标签——正是这次收回的权力。
  const forge = evalCoin.cards.find((c) => c.cardId === "BE_561");
  assert.strictEqual(forge.verdict.code, "strong_keep", "基准 +2.18 且显著，应判强留，不被对位参考改判");
  assert.strictEqual(forge.oppOverride.direction, "drop");
  assert.strictEqual(forge.oppOverride.advisory, true);
  assert.strictEqual(forge.contrarian, false, "结论不是换，就不该打「反直觉」标签");
  // TECH_TEST_999 not in deck mulligan list => falls back to cardIdIndex reverse map
  const tech = evalCoin.cards.find((c) => c.cardId === "TECH_TEST_999");
  assert.strictEqual(tech.name, "测试针对牌");
  assert.strictEqual(tech.cost, 4);
  assert.strictEqual(tech.fromFallbackIndex, true);

  // Duplicate Quest / Sidequest opening hand rule: keep first copy, drop second copy
  const sidequestParser = new PowerLogParser();
  let sidequestMulligan = null;
  sidequestParser.on("mulligan:start", (s) => {
    sidequestMulligan = s;
  });
  sidequestParser.feedText([
    "D 23:00:01.0000000 GameState.DebugPrintPower() - CREATE_GAME",
    "D 23:00:01.0000001 GameState.DebugPrintPower() -     GameEntity EntityID=1",
    "D 23:00:01.0000002 GameState.DebugPrintPower() -         tag=ZONE value=PLAY",
    "D 23:00:01.0000003 GameState.DebugPrintPower() -     Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]",
    "D 23:00:01.0000004 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=64",
    "D 23:00:01.0000005 GameState.DebugPrintPower() -         tag=FIRST_PLAYER value=1",
    "D 23:00:01.0000006 GameState.DebugPrintPower() -     Player EntityID=3 PlayerID=2 GameAccountId=[hi=1 lo=2]",
    "D 23:00:01.0000007 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=66",
    "D 23:00:01.0000008 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=64 CardID=HERO_05",
    "D 23:00:01.0000009 GameState.DebugPrintPower() -         tag=CONTROLLER value=1",
    "D 23:00:01.0000010 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO",
    "D 23:00:01.0000011 GameState.DebugPrintPower() -         tag=CLASS value=HUNTER",
    "D 23:00:01.0000012 GameState.DebugPrintPower() -         tag=ZONE value=PLAY",
    "D 23:00:01.0000013 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=66 CardID=HERO_08",
    "D 23:00:01.0000014 GameState.DebugPrintPower() -         tag=CONTROLLER value=2",
    "D 23:00:01.0000015 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO",
    "D 23:00:01.0000016 GameState.DebugPrintPower() -         tag=CLASS value=MAGE",
    "D 23:00:01.0000017 GameState.DebugPrintPower() -         tag=ZONE value=PLAY",
    "D 23:00:01.0000018 GameState.DebugPrintPower() -     SHOW_ENTITY - Updating Entity=101 CardID=TLC_EVENT_400",
    "D 23:00:01.0000019 GameState.DebugPrintPower() -         tag=CONTROLLER value=1",
    "D 23:00:01.0000020 GameState.DebugPrintPower() -         tag=ZONE value=HAND",
    "D 23:00:01.0000021 GameState.DebugPrintPower() -         tag=ZONE_POSITION value=1",
    "D 23:00:01.0000022 GameState.DebugPrintPower() -         tag=SIDEQUEST value=1",
    "D 23:00:01.0000023 GameState.DebugPrintPower() -     SHOW_ENTITY - Updating Entity=102 CardID=TLC_EVENT_400",
    "D 23:00:01.0000024 GameState.DebugPrintPower() -         tag=CONTROLLER value=1",
    "D 23:00:01.0000025 GameState.DebugPrintPower() -         tag=ZONE value=HAND",
    "D 23:00:01.0000026 GameState.DebugPrintPower() -         tag=ZONE_POSITION value=2",
    "D 23:00:01.0000027 GameState.DebugPrintPower() -         tag=SIDEQUEST value=1",
    "D 23:00:01.0000028 GameState.DebugPrintPower() -     SHOW_ENTITY - Updating Entity=103 CardID=BE_558",
    "D 23:00:01.0000029 GameState.DebugPrintPower() -         tag=CONTROLLER value=1",
    "D 23:00:01.0000030 GameState.DebugPrintPower() -         tag=ZONE value=HAND",
    "D 23:00:01.0000031 GameState.DebugPrintPower() -         tag=ZONE_POSITION value=3",
    "D 23:00:01.0000032 GameState.DebugPrintPower() -     TAG_CHANGE Entity=1 tag=STEP value=BEGIN_MULLIGAN",
    "D 23:00:01.0000033 GameState.DebugPrintEntityChoices() - id=1 Player=TestPlayer TaskList= ChoiceType=MULLIGAN CountMin=0 CountMax=3",
    "D 23:00:01.0000034 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=围攻城门 id=101 zone=HAND zonePos=1 cardId=TLC_EVENT_400 player=1]",
    "D 23:00:01.0000035 GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=围攻城门 id=102 zone=HAND zonePos=2 cardId=TLC_EVENT_400 player=1]",
    "D 23:00:01.0000036 GameState.DebugPrintEntityChoices() -   Entities[2]=[entityName=石头护手 id=103 zone=HAND zonePos=3 cardId=BE_558 player=1]",
  ].join("\n"));
  assert.ok(sidequestMulligan && sidequestMulligan.mulliganCards.length === 3, "应触发双支线任务起手留牌");
  assert.strictEqual(sidequestMulligan.mulliganCards[0].isSideQuest, true);
  assert.strictEqual(sidequestMulligan.mulliganCards[1].isSideQuest, true);

  const sidequestDeck = {
    ...OFFLINE_SAMPLE_DECK,
    先后手留牌: {
      ...OFFLINE_SAMPLE_DECK["先后手留牌"],
      先手: {
        场次: 32242,
        "胜率(%)": 61.88,
        卡牌列表: [
          ...OFFLINE_SAMPLE_DECK["先后手留牌"]["先手"]["卡牌列表"],
          {
            卡牌ID: "TLC_EVENT_400",
            卡牌名称: "围攻城门",
            费用: 1,
            "留牌率(%)": 92.46,
            "起手胜率(%)": 63.14,
            "起手胜率增益(%)": 1.26,
            换牌后在手次数: 500,
          },
        ],
      },
    },
  };
  const dupQuestEval = evaluateMulligan({
    deck: sidequestDeck,
    opponentClassZh: "法师",
    isCoin: false,
    handCards: sidequestMulligan.mulliganCards,
    cardIdIndex: offlineCardIdx,
  });
  assert.ok(
    dupQuestEval.cards[0].verdict.code === "keep" ||
      dupQuestEval.cards[0].verdict.code === "strong_keep",
    "第一张《围攻城门》应推荐留"
  );
  assert.strictEqual(dupQuestEval.cards[0].overrideReason, null);
  assert.strictEqual(dupQuestEval.cards[1].verdict.code, "drop", "第二张同名支线任务《围攻城门》必须强制改为换");
  assert.strictEqual(dupQuestEval.cards[1].overrideReason, "重复任务");
  assert.strictEqual(dupQuestEval.cards[1].contrarian, false, "因重复改判换牌时不得误标高留率负增益");

  // Non-quest duplicate cards must still both keep when recommended
  const dupNormalEval = evaluateMulligan({
    deck: OFFLINE_SAMPLE_DECK,
    opponentClassZh: "萨满祭司",
    isCoin: false,
    handCards: [
      { entityId: 111, zonePos: 1, cardId: "BE_558", entityName: "石头护手" },
      { entityId: 112, zonePos: 2, cardId: "BE_558", entityName: "石头护手" },
    ],
    cardIdIndex: offlineCardIdx,
  });
  assert.strictEqual(dupNormalEval.cards[0].verdict.code, "strong_keep");
  assert.strictEqual(dupNormalEval.cards[1].verdict.code, "strong_keep");
  assert.strictEqual(dupNormalEval.cards[1].overrideReason, null, "普通随从双张同留不受影响");

  // Verify real-log cardIds resolve via cardIdIndex
  const realCardCheck = evaluateMulligan({
    deck: deckToUse,
    opponentClassZh: realStarts[0].state.opponentClassZh,
    isCoin: realStarts[0].state.isCoin,
    handCards: realStarts[0].state.mulliganCards,
    cardIdIndex: cardIdIndexToUse,
  });
  assert.strictEqual(realCardCheck.cards.length, 4);
  assert.ok(realCardCheck.cards.every((c) => Boolean(c.name) && c.name !== c.cardId));

  // Also run evaluateMulligan with live/selected deck to print a real preview
  const liveEval = evaluateMulligan({
    deck: deckToUse,
    opponentClassZh: firstStart[0].state.opponentClassZh,
    isCoin: firstStart[0].state.isCoin,
    handCards: firstStart[0].state.mulliganCards,
    cardIdIndex: cardIdIndexToUse,
  });

  console.log(`  [PASS] JS 安全解析 + cardId 反向索引 + 双层留牌匹配引擎 [${dataMode}]`);

  console.log("\n=== 4. Decks.log 自动识别与重合度匹配断言 ===");
  const decksParser = new DecksLogParser();
  const selectedDecks = [];
  decksParser.on("deck:selected", (d) => selectedDecks.push(d));
  decksParser.feedText(fs.readFileSync(path.join(FIXTURES_DIR, "sample_decks.log"), "utf8"));

  assert.strictEqual(selectedDecks.length, 1, "Deck Contents Received 不应触发选卡事件");
  assert.strictEqual(selectedDecks[0].name, "自定义 德鲁伊");
  assert.strictEqual(
    selectedDecks[0].code,
    "AAECAY7eBQLd2Aen9wcO9YEH15cHyK4Hqq8HrK8H1sAH38AHqdgH/dkHyucH5fYHqfgHoIEInIIIAAA="
  );

  const decodedUserDruid = decodeDeckstring(selectedDecks[0].code);
  assert.ok(decodedUserDruid && decodedUserDruid.totalCards === 30, "应正确解码 30 张主牌");

  // Helper to encode a modified deckstring for deterministic 28/30 and tie-break assertions
  function encodeSyntheticDeck({ format = 2, hero = 274, cardsMap }) {
    const out = [];
    const writeVarint = (v) => {
      let n = v >>> 0;
      while (n >= 0x80) {
        out.push((n & 0x7f) | 0x80);
        n >>>= 7;
      }
      out.push(n);
    };
    writeVarint(0);
    writeVarint(1);
    writeVarint(format);
    writeVarint(1);
    writeVarint(hero);
    const once = [];
    const twice = [];
    const more = [];
    for (const [id, cnt] of cardsMap.entries()) {
      if (cnt === 1) once.push(id);
      else if (cnt === 2) twice.push(id);
      else if (cnt > 2) more.push([id, cnt]);
    }
    writeVarint(once.length);
    once.forEach(writeVarint);
    writeVarint(twice.length);
    twice.forEach(writeVarint);
    writeVarint(more.length);
    more.forEach(([id, c]) => {
      writeVarint(id);
      writeVarint(c);
    });
    return Buffer.from(out).toString("base64");
  }

  // Build synthetic 28/30 deck (replace 2 cards from decodedUserDruid)
  const variant28Map = new Map(decodedUserDruid.cards);
  let removed = 0;
  for (const [id, cnt] of Array.from(variant28Map.entries())) {
    if (cnt === 2 && removed === 0) {
      variant28Map.delete(id);
      removed = 2;
      break;
    }
  }
  variant28Map.set(999001, 1);
  variant28Map.set(999002, 1);
  const code28 = encodeSyntheticDeck({ format: decodedUserDruid.format, cardsMap: variant28Map });

  // Build low-overlap (2 cards) deck
  const lowOverlapMap = new Map([[999101, 2], [999102, 2]]);
  for (let i = 0; i < 13; i++) lowOverlapMap.set(999200 + i, 2);
  const codeLow = encodeSyntheticDeck({ format: 2, cardsMap: lowOverlapMap });

  const syntheticCandidates = [
    { 职业: "德鲁伊", 卡组原型: "高场次微调德", 卡组代码: code28, 总场次: 12000 },
    { 职业: "德鲁伊", 卡组原型: "低场次同重合德", 卡组代码: code28, 总场次: 3000 },
    { 职业: "战士", 卡组原型: "尤格战", 卡组代码: OFFLINE_SAMPLE_DECK["卡组代码"], 总场次: 58450 },
    { 职业: "德鲁伊", 卡组原型: "完全不同德", 卡组代码: codeLow, 总场次: 99999 },
  ];

  // Test 28/30 overlap + tie-break by 总场次 desc
  const match28 = matchDeckByCode(selectedDecks[0].code, syntheticCandidates);
  assert.ok(match28, "应匹配到 28/30 候选卡组");
  assert.strictEqual(match28.overlap, 28);
  assert.strictEqual(match28.total, 30);
  assert.strictEqual(match28.deck["卡组原型"], "高场次微调德", "同重合度应按总场次降序选择");

  // Test exact 30/30 beats 28/30
  const match30 = matchDeckByCode(selectedDecks[0].code, [
    ...syntheticCandidates,
    { 职业: "德鲁伊", 卡组原型: "完全一致德", 卡组代码: selectedDecks[0].code, 总场次: 1500 },
  ]);
  assert.strictEqual(match30.overlap, 30);
  assert.strictEqual(match30.deck["卡组原型"], "完全一致德");

  // Test low overlap returns null
  const noMatch = matchDeckByCode(codeLow, [
    { 职业: "德鲁伊", 卡组原型: "无关德", 卡组代码: selectedDecks[0].code, 总场次: 5000 },
  ]);
  assert.strictEqual(noMatch, null, "重合度过低 (<12) 时不应误匹配");

  // Test Power.log fallback: friendlyClassZh + handCardIds + total games
  const fallbackMapA = new Map([[100001, 2], [100002, 2]]); // BE_558 + BE_561
  const fallbackMapB = new Map([[100001, 2], [100003, 2]]); // BE_558 + BE_572
  const fallbackCodeA = encodeSyntheticDeck({ format: 2, cardsMap: fallbackMapA });
  const fallbackCodeB = encodeSyntheticDeck({ format: 2, cardsMap: fallbackMapB });
  const fbMatch = matchDeckByClassAndHand(
    "战士",
    ["BE_558", "BE_561", "BE_561"],
    [
      { 职业: "德鲁伊", 卡组原型: "无关德", 卡组代码: selectedDecks[0].code, 总场次: 99999 },
      { 职业: "战士", 卡组原型: "高场次缺核心战", 卡组代码: fallbackCodeB, 总场次: 50000 },
      { 职业: "战士", 卡组原型: "高起手命中战", 卡组代码: fallbackCodeA, 总场次: 8000 },
    ],
    offlineCardIdx
  );
  assert.ok(fbMatch);
  assert.strictEqual(fbMatch.deck["卡组原型"], "高起手命中战", "兜底匹配应优先选择起手牌命中数最高的同职业卡组");
  assert.strictEqual(fbMatch.handHits, 3);

  // Also test decoding live index decks if online fetch succeeded
  if (deckToUse !== OFFLINE_SAMPLE_DECK) {
    const liveWarriorMatch = matchDeckByCode(deckToUse["卡组代码"], [deckToUse]);
    assert.ok(liveWarriorMatch && liveWarriorMatch.overlap >= 28, "线上真实卡组代码应可正常解码与自匹配");
  }
  console.log("  [PASS] Decks.log 提取（忽略全收藏）+ 卡组解码 + 重合度匹配 + Power.log 兜底匹配");

  console.log("\n=== 5. TrackerEngine 极简记牌器核心断言 ===");
  const offlineDbfIdx = buildDbfIdIndex(OFFLINE_DBF_MAP);
  const trackerDeckMap = new Map([
    [100005, 2], // BE_855 x2
    [100006, 2], // TIME_702 x2
    [100007, 2], // CATA_136 x2
    [100009, 2], // TIME_701 x2
    [100010, 2], // JAIL_860 x2
  ]);
  const trackerDeckCode = encodeSyntheticDeck({ format: 2, cardsMap: trackerDeckMap });

  const trackerParser = new PowerLogParser();
  const trackerEngine = new TrackerEngine();
  assert.strictEqual(
    trackerEngine.setInitialDeckFromCode(trackerDeckCode, {
      dbfIdIndex: offlineDbfIdx,
      deckName: "测试德",
    }),
    true
  );

  const trackerLines = fs
    .readFileSync(path.join(FIXTURES_DIR, "sample_tracker_game.log"), "utf8")
    .split(/\r?\n/);
  const sendIdxT = trackerLines.findIndex((l) => l.includes("SendChoices"));
  const completeIdxT = trackerLines.findIndex((l) => l.includes("STATE value=COMPLETE"));
  assert.ok(sendIdxT > 0 && completeIdxT > sendIdxT);

  // 5A. Up to Mulligan (before shuffle-back): BE_855 should be decremented to 1
  for (let i = 0; i < sendIdxT; i++) {
    trackerParser.feedLine(trackerLines[i]);
  }
  const snapMulligan = trackerEngine.buildSnapshot({
    parserState: trackerParser.getTrackerInput(),
    cardIdIndex: offlineCardIdx,
  });
  const bearBeforeShuffle = snapMulligan.player.cards.find((c) => c.cardId === "BE_855");
  assert.strictEqual(bearBeforeShuffle.remaining, 1, "起手抽到 BE_855 时牌库剩余应减 1");

  // 5B. Feed rest of game up to just before STATE=COMPLETE
  for (let i = sendIdxT; i < completeIdxT; i++) {
    trackerParser.feedLine(trackerLines[i]);
  }
  const snapMid = trackerEngine.buildSnapshot({
    parserState: trackerParser.getTrackerInput(),
    cardIdIndex: offlineCardIdx,
  });
  assert.strictEqual(snapMid.active, true);
  assert.strictEqual(snapMid.turn, 3);
  assert.strictEqual(snapMid.displayTurn, 2, "TURN=3 应换算为第 2 回合 (Math.ceil(3/2))");

  // Verify mulligan HIDE_ENTITY restored BE_855 to 2, TIME_701 drawn -> 1, JAIL_860 flash stayed 2, JAIL_860e excluded
  const bearAfterShuffle = snapMid.player.cards.find((c) => c.cardId === "BE_855");
  const time701Row = snapMid.player.cards.find((c) => c.cardId === "TIME_701");
  const jail860Row = snapMid.player.cards.find((c) => c.cardId === "JAIL_860");
  const jailEnchant = snapMid.player.cards.find((c) => c.cardId === "JAIL_860e");
  const createdPlague = snapMid.player.cards.find((c) => c.cardId === "TTN_450t" && c.isCreated);

  assert.strictEqual(bearAfterShuffle.remaining, 2, "换牌 HIDE_ENTITY 洗回牌库应恢复 BE_855 剩余为 2");
  assert.strictEqual(time701Row.remaining, 1, "换牌重抽 TIME_701 应扣减为 1");
  assert.strictEqual(jail860Row.remaining, 2, "对战开始时牌库内闪现 JAIL_860 不应误扣减");
  assert.strictEqual(jailEnchant, undefined, "ENCHANTMENT 光环实体不应进入牌库列表");
  assert.ok(createdPlague && createdPlague.remaining === 1 && createdPlague.isCreated, "洗入牌库的衍生牌应标记 isCreated=true");

  // Verify deckCount & draw probabilities (6 original entities in DECK + 1 created TTN_450t = 7)
  assert.strictEqual(snapMid.player.deckCount, 7);
  assert.strictEqual(snapMid.player.draw1Prob, Number(((1 / 7) * 100).toFixed(1)));
  assert.strictEqual(snapMid.player.draw2Prob, Number(((2 / 7) * 100).toFixed(1)));

  // Verify Opponent playedCards & hand turn badges left-to-right
  assert.strictEqual(snapMid.opponent.playedCards.length, 1);
  assert.strictEqual(snapMid.opponent.playedCards[0].cardId, "CORE_CS2_029");
  assert.strictEqual(snapMid.opponent.playedCards[0].count, 1);
  assert.deepStrictEqual(
    snapMid.opponent.hand.map((h) => h.badge),
    ["起手", "币", "T1", "T1", "T2"],
    "对手手牌应从左到右准确标记 起手 / 币 / T1 / T2"
  );
  assert.strictEqual(snapMid.opponent.hand[3].isCreated, true, "对手衍生手牌应标记 isCreated=true");

  // 5C. Verify degraded mode without Decks.log
  const degradedEngine = new TrackerEngine();
  const snapDegraded = degradedEngine.buildSnapshot({
    parserState: trackerParser.getTrackerInput(),
    cardIdIndex: offlineCardIdx,
  });
  assert.strictEqual(snapDegraded.player.mode, "seen");
  assert.ok(snapDegraded.player.cards.length >= 4);

  // 5D. Verify hidden opponent starting Coin (FULL_ENTITY CardID= empty, ZONE=HAND, ZONE_POSITION=5) gets badge "币"
  const hiddenCoinParser = new PowerLogParser();
  hiddenCoinParser.feedText([
    "D 12:00:00.0000000 GameState.DebugPrintPower() - CREATE_GAME",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     Player EntityID=2 PlayerID=1 GameAccountId=[hi=0 lo=0]",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -         tag=FIRST_PLAYER value=1",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=64",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     Player EntityID=3 PlayerID=2 GameAccountId=[hi=0 lo=0]",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=66",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=1 tag=TURN value=1",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=72 CardID=",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -         tag=ZONE value=HAND",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -         tag=ZONE_POSITION value=5",
    "D 12:00:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=1 tag=NEXT_STEP value=BEGIN_MULLIGAN",
  ].join("\n"));
  const snapHiddenCoin = new TrackerEngine().buildSnapshot({
    parserState: hiddenCoinParser.getTrackerInput(),
  });
  assert.strictEqual(snapHiddenCoin.opponent.hand.length, 1);
  assert.strictEqual(snapHiddenCoin.opponent.hand[0].isCoin, true, "隐藏后手幸运币(zonePos=5)应识别为 isCoin");
  assert.strictEqual(snapHiddenCoin.opponent.hand[0].badge, "币");

  // 5E. Verify STATE=COMPLETE resets tracker active=false
  for (let i = completeIdxT; i < trackerLines.length; i++) {
    trackerParser.feedLine(trackerLines[i]);
  }
  const snapEnded = trackerEngine.buildSnapshot({
    parserState: trackerParser.getTrackerInput(),
    cardIdIndex: offlineCardIdx,
  });
  assert.strictEqual(snapEnded.active, false);
  // 5F. 弃牌 / 爆牌盲区计数：身份未知的牌 HAND/DECK -> GRAVE 计一次；身份已知的不计（可精确扣除）
  const discardParser = new PowerLogParser();
  discardParser.feedText(
    [
      "D 12:20:00.0000000 GameState.DebugPrintPower() - CREATE_GAME",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     Player EntityID=2 PlayerID=1 GameAccountId=[hi=0 lo=0]",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=64",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     Player EntityID=3 PlayerID=2 GameAccountId=[hi=0 lo=0]",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=66",
      "D 12:20:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=64 CardID=HERO_01",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
      "D 12:20:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=66 CardID=HERO_08",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
      "D 12:20:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=70 CardID=",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
      "D 12:20:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=71 CardID=OPP_BLIZZARD",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
      "D 12:20:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=80 CardID=OPP_SIGN_1",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
      "D 12:20:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
      "D 12:20:00.0000000 GameState.DebugPrintEntityChoices() - id=1 Player=LocalTester TaskList=1 ChoiceType=MULLIGAN CountMin=0 CountMax=3",
      "D 12:20:00.0000000 GameState.DebugPrintEntityChoices() -     Source=GameEntity",
      "D 12:20:00.0000000 GameState.DebugPrintEntityChoices() -     Entities[0]=[entityName=星舰组件 id=80 zone=HAND zonePos=1 cardId=OPP_SIGN_1 player=1]",
      "D 12:20:00.0000000 GameState.SendChoices() - id=1 ChoiceType=MULLIGAN",
      "D 12:20:00.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=1 tag=TURN value=2",
      "D 12:20:00.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=70 tag=ZONE value=GRAVEYARD",
      "D 12:20:00.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=71 tag=ZONE value=GRAVEYARD",
    ].join("\n")
  );
  assert.strictEqual(
    discardParser.oppDiscardCount,
    1,
    "只有身份未知的弃牌/爆牌才计入盲区；身份已知的牌能被精确扣除，不该触发保守措辞"
  );

  // 5G. 关键牌概率（D12/D13）+ 手牌趋势（D14）+ 奥秘屏蔽（D15）
  const focusRawDbfMap = {
    "500001": ["CS2_032", "烈焰风暴", 7, "S", 0, 1, 0],
    "500002": ["CS2_029", "火球术", 4, "S", 0, 1, 0],
    "500003": ["FOCUS_MINION", "平平无奇的随从", 3, "M", 0, 0, 0],
  };
  const focusCardIdx = buildCardIdIndex(focusRawDbfMap);
  const focusDbfIdx = buildDbfIdIndex(focusRawDbfMap);
  const focusDeckCode = encodeSyntheticDeck({
    format: 2,
    hero: 637,
    cardsMap: new Map([
      [500001, 2],
      [500002, 2],
      [500003, 2],
    ]),
  });
  const focusEntities = new Map();
  focusEntities.set(1, { id: 1, cardId: "HERO_01", controller: 1, cardType: "HERO", zone: "PLAY", zonePos: 0 });
  focusEntities.set(2, { id: 2, cardId: "HERO_08", controller: 2, cardType: "HERO", zone: "PLAY", zonePos: 0 });
  let focusEid = 10;
  const addFocusEntity = (cardId, controller, zone, extra = {}) => {
    const id = ++focusEid;
    focusEntities.set(id, {
      id,
      cardId,
      controller,
      initialController: controller,
      cardType: cardId ? "SPELL" : "",
      zone,
      zonePos: 1,
      isCreated: false,
      isCoinCard: false,
      drawnTurn: 1,
      drawnInMulligan: false,
      entityName: "",
      ...extra,
    });
    return id;
  };
  for (let i = 0; i < 2; i++) addFocusEntity("CS2_032", 1, "DECK");
  for (let i = 0; i < 2; i++) addFocusEntity("CS2_029", 1, "DECK");
  for (let i = 0; i < 2; i++) addFocusEntity("FOCUS_MINION", 1, "DECK");
  const focusState = {
    phase: "IN_GAME",
    ignoredMode: false,
    localPlayerId: 1,
    opponentPlayerId: 2,
    friendlyClassZh: "法师",
    opponentClassZh: "法师",
    displayTurn: 1,
    turn: 1,
    oppDiscardCount: 0,
    players: new Map([
      [1, { heroEntityId: 1, isCurrentPlayer: true }],
      [2, { heroEntityId: 2, isCurrentPlayer: false }],
    ]),
    entities: focusEntities,
  };
  const focusEngine = new TrackerEngine();
  focusEngine.setInitialDeckFromCode(focusDeckCode, { dbfIdIndex: focusDbfIdx, deckName: "焦点测试" });
  const focusSnap = focusEngine.buildSnapshot({
    parserState: focusState,
    cardIdIndex: focusCardIdx,
    dbfIdIndex: focusDbfIdx,
  });
  const flamestrikeRow = focusSnap.player.cards.find((c) => c.cardId === "CS2_032");
  const fireballRow = focusSnap.player.cards.find((c) => c.cardId === "CS2_029");
  const minionRow = focusSnap.player.cards.find((c) => c.cardId === "FOCUS_MINION");

  // T1: AOE 规格表命中的牌自动算关键牌，概率取整
  assert.strictEqual(flamestrikeRow.isKey, true, "烈焰风暴应命中 AOE 规格表，自动算关键牌");
  assert.strictEqual(flamestrikeRow.probPct, "33", "牌库 6 张、该牌剩 2 张 -> 33%（取整）");
  // T2: 单体牌与普通随从都不是关键牌，且不带概率文本
  assert.strictEqual(fireballRow.isKey, false, "火球术是单体，不在现成两张表里");
  assert.strictEqual(fireballRow.probPct, "", "非关键牌不给概率文本");
  assert.strictEqual(minionRow.isKey, false);

  // T3: 自定义关注名单生效（即使不在现成表里）
  focusEngine.setFocusCards(["平平无奇的随从"]);
  const focusSnap2 = focusEngine.buildSnapshot({
    parserState: focusState,
    cardIdIndex: focusCardIdx,
    dbfIdIndex: focusDbfIdx,
  });
  const minionRow2 = focusSnap2.player.cards.find((c) => c.cardId === "FOCUS_MINION");
  assert.strictEqual(minionRow2.isKey, true, "focusCards 命中的牌应算关键牌");
  assert.strictEqual(minionRow2.probPct, "33");

  // T4: 概率文本格式
  assert.strictEqual(formatProbPct(0), "", "0 不显示");
  assert.strictEqual(formatProbPct(0.4), "<1", "不足 1% 显示 <1");
  assert.strictEqual(formatProbPct(15.4), "15", "取整");
  assert.strictEqual(formatProbPct(100), "100");

  // T5: 手牌趋势只在「对手回合结束、切回我方」时采样，最多 5 点
  const setOppHand = (n) => {
    for (const [id, e] of [...focusEntities.entries()]) {
      if (e.controller === 2 && e.zone === "HAND") focusEntities.delete(id);
    }
    for (let i = 0; i < n; i++) addFocusEntity("", 2, "HAND");
  };
  const seriesEngine = new TrackerEngine();
  seriesEngine.setInitialDeckFromCode(focusDeckCode, { dbfIdIndex: focusDbfIdx });
  for (let t = 1; t <= 7; t++) {
    focusState.displayTurn = t;
    setOppHand(2 + t);
    focusState.players.get(2).isCurrentPlayer = true;
    focusState.players.get(1).isCurrentPlayer = false;
    seriesEngine.buildSnapshot({ parserState: focusState, cardIdIndex: focusCardIdx });
    focusState.players.get(2).isCurrentPlayer = false;
    focusState.players.get(1).isCurrentPlayer = true;
    seriesEngine.buildSnapshot({ parserState: focusState, cardIdIndex: focusCardIdx });
  }
  const seriesSnap = seriesEngine.buildSnapshot({
    parserState: focusState,
    cardIdIndex: focusCardIdx,
  });
  assert.deepStrictEqual(
    seriesSnap.opponent.handSeries.map((s) => s.hand),
    [5, 6, 7, 8, 9],
    "7 个回合只留最近 5 点，丢的是最旧的"
  );
  assert.strictEqual(seriesSnap.opponent.handSeries[0].turn, 3);

  // T6: 对手奥秘只计数，不进「已出」也不当匹配证据
  const secretEngine = new TrackerEngine();
  secretEngine.setInitialDeckFromCode(focusDeckCode, { dbfIdIndex: focusDbfIdx });
  setOppHand(0);
  addFocusEntity("CS2_032", 2, "SECRET");
  const secretSnap = secretEngine.buildSnapshot({
    parserState: focusState,
    cardIdIndex: focusCardIdx,
    dbfIdIndex: focusDbfIdx,
  });
  assert.strictEqual(secretSnap.opponent.secretCount, 1, "应记录对手奥秘数量");
  assert.strictEqual(secretSnap.opponent.playedCards.length, 0, "奥秘不得进「已出」列表");
  assert.strictEqual(
    secretSnap.opponent.prediction.status,
    "waiting",
    "奥秘不能当匹配证据（否则等于用隐藏身份作弊）"
  );

  // T7: 我方 SECRET（支线任务）不受影响，也不计入对手奥秘
  addFocusEntity("CS2_032", 1, "SECRET");
  const localSecretSnap = secretEngine.buildSnapshot({
    parserState: focusState,
    cardIdIndex: focusCardIdx,
    dbfIdIndex: focusDbfIdx,
  });
  assert.strictEqual(localSecretSnap.opponent.secretCount, 1, "只数对手的奥秘");
  assert.ok(
    localSecretSnap.player.cards.some((c) => c.cardId === "CS2_032"),
    "我方牌库列表不受 SECRET 区域影响"
  );

  console.log("  [PASS] 初始牌库扣减 + 换牌洗回恢复 + 衍生牌洗入 + 对手出牌与手牌回合标记(Math.ceil(turn/2)) + 降级模式 + 关键牌概率 + 手牌趋势 + 奥秘屏蔽");

  console.log("\n=== 6. OpponentPredictor 对手形态预测与防解牌提醒断言 ===");
  const oppRawDbfMap = {
    "200001": ["OPP_SIGN_1", "星舰组件", 2, "M", 0, 0, 0],
    "200002": ["OPP_SIGN_2", "星港", 3, "L", 0, 0, 0],
    "200003": ["OPP_SIGN_3", "埃索达", 7, "M", 0, 0, 0],
    "200004": ["OPP_BLIZZARD", "暴风雪", 6, "S", 0, 1, 0],
    "200005": ["OPP_FLAMESTRIKE", "烈焰风暴", 7, "S", 0, 1, 0],
    "200006": ["OPP_HERO", "大法师英雄卡", 8, "H", 0, 0, 0],
    "200007": ["OPP_ZILLIAX", "奇利亚斯豪华版3000型", 9, "M", 0, 0, 0],
    "200008": ["OPP_FIREBALL", "火球术", 4, "S", 0, 1, 0],
    "200009": ["OPP_ELEMENTAL", "烈焰喷涌", 1, "S", 0, 1, 0],
    "200010": ["OPP_QUEST", "测试任务", 1, "S", -1, 0, 0],
    "200011": ["OPP_CREATED", "随机衍生牌", 3, "S", 0, 0, 0],
  };
  const oppCardIdx = buildCardIdIndex(oppRawDbfMap);
  const oppDbfIdx = buildDbfIdIndex(oppRawDbfMap);

  const starshipMageA = encodeSyntheticDeck({
    format: 2,
    hero: 637,
    cardsMap: new Map([
      [200001, 2],
      [200002, 2],
      [200003, 1],
      [200004, 2], // 暴风雪 x2
      [200005, 1], // 烈焰风暴 x1
      [200006, 1], // 英雄牌 x1
      [200007, 1], // 奇利亚斯 x1
      [200010, 1], // 任务牌(应在关键牌提取中被排除)
    ]),
  });
  const starshipMageVariant = encodeSyntheticDeck({
    format: 2,
    hero: 637,
    cardsMap: new Map([
      [200001, 2],
      [200002, 2],
      [200004, 2],
      [200008, 2],
    ]),
  });
  const elementalMage = encodeSyntheticDeck({
    format: 2,
    hero: 637,
    cardsMap: new Map([
      [200001, 2],
      [200008, 2],
      [200009, 2],
    ]),
  });

  const oppCandidateDecks = [
    { 职业: "法师", 卡组原型: "星舰法", 卡组原型英文: "starship-mage", 卡组代码: starshipMageA, 总场次: 24000 },
    { 职业: "法师", 卡组原型: "星舰法", 卡组原型英文: "starship-mage", 卡组代码: starshipMageVariant, 总场次: 12000 },
    { 职业: "法师", 卡组原型: "元素法", 卡组原型英文: "elemental-mage", 卡组代码: elementalMage, 总场次: 35000 },
  ];

  // 6A. Before opponent plays cards -> waiting
  const predWaiting = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: [],
    decks: oppCandidateDecks,
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
  });
  assert.strictEqual(predWaiting.status, "waiting");
  assert.strictEqual(predWaiting.best, null);
  assert.strictEqual(predWaiting.keyCards.length, 0);

  // 6B. Opponent plays 3 signature cards + 2 created cards + Coin -> predicts 星舰法 (3/3), ignores created & Coin, deduplicates secondary
  const predMatched = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: [
      { cardId: "OPP_SIGN_1", count: 1, isCreated: false },
      { cardId: "OPP_SIGN_2", count: 1, isCreated: false },
      { cardId: "OPP_SIGN_3", count: 1, isCreated: false },
      { cardId: "OPP_CREATED", count: 2, isCreated: true },
      { cardId: "GAME_005", count: 1, isCreated: false },
    ],
    decks: oppCandidateDecks,
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
  });
  assert.strictEqual(predMatched.status, "matched");
  assert.strictEqual(predMatched.best.archetype, "星舰法");
  assert.strictEqual(predMatched.best.hits, 3);
  assert.strictEqual(predMatched.best.totalRevealed, 3, "衍生牌与幸运币不应计入 totalRevealed");
  assert.strictEqual(predMatched.best.confidence, "high");
  assert.ok(predMatched.secondary && predMatched.secondary.archetype === "元素法", "次选应跳过同原型变种并选出不同原型");
  assert.ok(predMatched.keyCards.some((k) => k.cardId === "OPP_BLIZZARD" && k.remaining === 2));
  assert.ok(predMatched.keyCards.some((k) => k.cardId === "OPP_HERO" && k.tag === "英雄"));
  assert.ok(!predMatched.keyCards.some((k) => k.cardId === "OPP_QUEST"), "任务牌不应出现在防解牌列表");
  // 6B 排序断言（D11 起：活跃行按费用升序，已出行统一沉底）
  const activeKeyCards = predMatched.keyCards.filter((k) => k.state !== "played");
  for (let i = 1; i < activeKeyCards.length; i++) {
    assert.ok(
      activeKeyCards[i - 1].numericCost <= activeKeyCards[i].numericCost,
      "活跃关键牌应按费用升序排列"
    );
  }
  const firstPlayedIdx = predMatched.keyCards.findIndex((k) => k.state === "played");
  if (firstPlayedIdx >= 0) {
    assert.ok(
      predMatched.keyCards.slice(firstPlayedIdx).every((k) => k.state === "played"),
      "已出的牌必须全部沉底，不能夹在活跃行中间"
    );
  }

  // 6B2. 真实 cardId 走 AOE 规格表：群体解牌必须带出范围与伤害，单体伤害牌不得被误标
  const aoeRawDbfMap = {
    "300001": ["CS2_032", "烈焰风暴", 7, "S", 0, 1, 0],
    "300002": ["CS2_029", "火球术", 4, "S", 0, 1, 0],
    "300003": ["EX1_407", "绝命乱斗", 5, "S", 0, 0, 0],
  };
  const aoeCardIdx = buildCardIdIndex(aoeRawDbfMap);
  const aoeDbfIdx = buildDbfIdIndex(aoeRawDbfMap);
  const aoeDeckCode = encodeSyntheticDeck({
    format: 2,
    hero: 637,
    cardsMap: new Map([
      [300001, 2],
      [300002, 2],
      [300003, 1],
    ]),
  });
  const aoePred = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: [{ cardId: "CS2_032", count: 1, isCreated: false }],
    decks: [
      {
        职业: "法师",
        卡组原型: "测试法",
        卡组原型英文: "aoe-test-mage",
        卡组代码: aoeDeckCode,
        总场次: 100,
      },
    ],
    cardIdIndex: aoeCardIdx,
    dbfIdIndex: aoeDbfIdx,
  });
  assert.strictEqual(aoePred.status, "matched");
  const flamestrike = aoePred.keyCards.find((k) => k.cardId === "CS2_032");
  assert.ok(flamestrike, "打出一张烈焰风暴后应仍剩 1 张");
  assert.strictEqual(flamestrike.remaining, 1);
  assert.strictEqual(flamestrike.tag, "解牌");
  assert.ok(flamestrike.aoe && flamestrike.aoe.scope === "enemy_minions");
  assert.strictEqual(flamestrike.aoe.damage, 5);
  assert.strictEqual(flamestrike.aoeLabel, "群体 5伤", "群体解牌必须带出范围与伤害");
  const brawlCard = aoePred.keyCards.find((k) => k.cardId === "EX1_407");
  assert.ok(brawlCard && brawlCard.aoeLabel === "全场 消灭", "绝命乱斗应标为全场消灭");
  const fireballCard = aoePred.keyCards.find((k) => k.cardId === "CS2_029");
  assert.ok(fireballCard, "火球术仍应作为关键牌出现");
  assert.ok(!fireballCard.aoe, "火球术是单体伤害，绝不能标成群体");
  assert.strictEqual(fireballCard.aoeLabel, "", "单体牌不得带群体标签");

  // 6C. Opponent plays 1 Blizzard -> remaining decrements 2 -> 1
  const predOneBlizzard = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: [
      { cardId: "OPP_SIGN_1", count: 1, isCreated: false },
      { cardId: "OPP_SIGN_2", count: 1, isCreated: false },
      { cardId: "OPP_SIGN_3", count: 1, isCreated: false },
      { cardId: "OPP_BLIZZARD", count: 1, isCreated: false },
    ],
    decks: oppCandidateDecks,
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
  });
  const blizzardAfter1 = predOneBlizzard.keyCards.find((k) => k.cardId === "OPP_BLIZZARD");
  assert.ok(blizzardAfter1 && blizzardAfter1.remaining === 1, "打出一张暴风雪后剩余张数应由 2 减至 1");

  // 6D. 打完两张暴风雪 -> 保留为「已出」沉底行（D11 起不再凭空消失）
  const predTwoBlizzards = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: [
      { cardId: "OPP_SIGN_1", count: 1, isCreated: false },
      { cardId: "OPP_SIGN_2", count: 1, isCreated: false },
      { cardId: "OPP_SIGN_3", count: 1, isCreated: false },
      { cardId: "OPP_BLIZZARD", count: 2, isCreated: false },
    ],
    decks: oppCandidateDecks,
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
  });
  const blizzardGone = predTwoBlizzards.keyCards.find((k) => k.cardId === "OPP_BLIZZARD");
  assert.ok(blizzardGone, "打光的牌应保留为「已出」沉底行，而不是凭空消失");
  assert.strictEqual(blizzardGone.state, "played", "打光的牌状态应为 played");
  assert.strictEqual(blizzardGone.left, 0);
  assert.strictEqual(blizzardGone.remaining, 0, "remaining 保持旧字段名，值等于未露面份数");

  // 6E. Integration with TrackerEngine.buildSnapshot
  const predParser = new PowerLogParser();
  predParser.feedText([
    "D 12:10:00.0000000 GameState.DebugPrintPower() - CREATE_GAME",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     Player EntityID=2 PlayerID=1 GameAccountId=[hi=0 lo=0]",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=64",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -         tag=FIRST_PLAYER value=1",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     Player EntityID=3 PlayerID=2 GameAccountId=[hi=0 lo=0]",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=66",
    "D 12:10:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=64 CardID=HERO_01fb",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 12:10:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=66 CardID=HERO_08fb",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
    "D 12:10:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=80 CardID=OPP_SIGN_1",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 12:10:00.0000000 GameState.DebugPrintEntityChoices() - id=1 Player=LocalTester TaskList=1 ChoiceType=MULLIGAN CountMin=0 CountMax=3",
    "D 12:10:00.0000000 GameState.DebugPrintEntityChoices() -     Source=GameEntity",
    "D 12:10:00.0000000 GameState.DebugPrintEntityChoices() -     Entities[0]=[entityName=星舰组件 id=80 zone=HAND zonePos=1 cardId=OPP_SIGN_1 player=1]",
    "D 12:10:00.0000000 GameState.SendChoices() - id=1 ChoiceType=MULLIGAN",
    "D 12:10:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=81 CardID=OPP_SIGN_1",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
    "D 12:10:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=82 CardID=OPP_SIGN_2",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
    "D 12:10:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=83 CardID=OPP_CREATED",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
    "D 12:10:00.0000000 GameState.DebugPrintPower() -     tag=CREATOR value=81",
  ].join("\n"));
  const snapWithPred = new TrackerEngine().buildSnapshot({
    parserState: predParser.getTrackerInput(),
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
    decks: oppCandidateDecks,
  });
  assert.ok(snapWithPred.opponent.prediction && snapWithPred.opponent.prediction.status === "matched");
  assert.strictEqual(snapWithPred.opponent.prediction.best.archetype, "星舰法");
  assert.strictEqual(snapWithPred.opponent.prediction.best.totalRevealed, 2);

  // 6F. 三态语义（D7）：明牌在手不得被当成「已出」而整行消失
  const baseEvidence = [
    { cardId: "OPP_SIGN_1", count: 1, isCreated: false },
    { cardId: "OPP_SIGN_2", count: 1, isCreated: false },
    { cardId: "OPP_SIGN_3", count: 1, isCreated: false },
  ];
  const inHandPred = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: [...baseEvidence, { cardId: "OPP_FLAMESTRIKE", count: 1, isCreated: false }],
    oppConsumedMap: new Map(),
    oppKnownHandMap: new Map([["OPP_FLAMESTRIKE", 1]]),
    decks: oppCandidateDecks,
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
  });
  const flamestrikeInHand = inHandPred.keyCards.find((k) => k.cardId === "OPP_FLAMESTRIKE");
  assert.ok(flamestrikeInHand, "明牌在手的烈焰风暴必须留在列表里，不能因为 remaining=0 被跳过");
  assert.strictEqual(flamestrikeInHand.state, "inHand");
  assert.strictEqual(flamestrikeInHand.inHand, 1);
  assert.strictEqual(flamestrikeInHand.left, 0, "构筑只有 1 张且已明牌在手 -> 牌库剩余 0");

  // 6F2. 打出去的那张才是「已出」，并且沉底
  const consumedPred = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: [...baseEvidence, { cardId: "OPP_FLAMESTRIKE", count: 1, isCreated: false }],
    oppConsumedMap: new Map([["OPP_FLAMESTRIKE", 1]]),
    oppKnownHandMap: new Map(),
    decks: oppCandidateDecks,
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
  });
  const flamestrikePlayed = consumedPred.keyCards.find((k) => k.cardId === "OPP_FLAMESTRIKE");
  assert.ok(flamestrikePlayed && flamestrikePlayed.state === "played", "打出去的牌应标为 played");
  assert.strictEqual(flamestrikePlayed.consumed, 1);
  assert.strictEqual(consumedPred.keyCards[consumedPred.keyCards.length - 1].state, "played", "已出必须沉底");

  // 6F3. 一张打过、一张在手：left 必须是 0，不能被算成还剩 1
  const splitPred = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: [...baseEvidence, { cardId: "OPP_BLIZZARD", count: 2, isCreated: false }],
    oppConsumedMap: new Map([["OPP_BLIZZARD", 1]]),
    oppKnownHandMap: new Map([["OPP_BLIZZARD", 1]]),
    decks: oppCandidateDecks,
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
  });
  const blizzardSplit = splitPred.keyCards.find((k) => k.cardId === "OPP_BLIZZARD");
  assert.strictEqual(blizzardSplit.state, "inHand");
  assert.strictEqual(blizzardSplit.inHand, 1);
  assert.strictEqual(blizzardSplit.consumed, 1);
  assert.strictEqual(blizzardSplit.left, 0, "打过 1 张 + 在手 1 张 -> 未露面 0，不是 1");

  // 6F4. 弃牌/爆牌盲区 -> 整表降级成上限（D9）
  const upperPred = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: baseEvidence,
    oppConsumedMap: new Map(),
    oppKnownHandMap: new Map(),
    discardCount: 1,
    decks: oppCandidateDecks,
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
  });
  assert.strictEqual(upperPred.best.upperBound, true, "观测到弃牌/爆牌后，数量只能当上限");
  assert.strictEqual(upperPred.best.lowConfidence, false, "高置信度下仍要如实标记低置信与否");

  // 6F5. 低置信度 -> lowConfidence + upperBound 同时成立
  const lowEvidence = [{ cardId: "OPP_SIGN_1", count: 1, isCreated: false }];
  for (let i = 0; i < 9; i++) {
    lowEvidence.push({ cardId: `ZZZ_UNKNOWN_${i}`, count: 1, isCreated: false });
  }
  const lowPred = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: lowEvidence,
    decks: oppCandidateDecks,
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
  });
  assert.strictEqual(lowPred.best.confidence, "low");
  assert.strictEqual(lowPred.best.lowConfidence, true);
  assert.strictEqual(lowPred.best.upperBound, true);

  // 6F6. 原型抖动锁定（D10）：差 1 不换，差 2 且 ≥3 才换
  const lockRawDbfMap = {
    "400001": ["LOCK_A", "锁定甲", 2, "S", 0, 1, 0],
    "400002": ["LOCK_B", "锁定乙", 3, "S", 0, 1, 0],
    "400003": ["LOCK_C", "锁定丙", 4, "S", 0, 1, 0],
    "400004": ["LOCK_D", "锁定丁", 5, "S", 0, 1, 0],
  };
  const lockCardIdx = buildCardIdIndex(lockRawDbfMap);
  const lockDbfIdx = buildDbfIdIndex(lockRawDbfMap);
  const lockDecks = [
    {
      职业: "法师",
      卡组原型: "锁定原型",
      卡组原型英文: "locked",
      卡组代码: encodeSyntheticDeck({ format: 2, hero: 637, cardsMap: new Map([[400001, 2], [400002, 1]]) }),
      总场次: 1000,
    },
    {
      职业: "法师",
      卡组原型: "竞争原型",
      卡组原型英文: "rival",
      卡组代码: encodeSyntheticDeck({ format: 2, hero: 637, cardsMap: new Map([[400001, 2], [400003, 2]]) }),
      总场次: 900,
    },
    {
      职业: "法师",
      卡组原型: "竞争原型5",
      卡组原型英文: "rival5",
      卡组代码: encodeSyntheticDeck({ format: 2, hero: 637, cardsMap: new Map([[400001, 2], [400003, 2], [400004, 1]]) }),
      总场次: 800,
    },
  ];
  const lockEvidence4 = [
    { cardId: "LOCK_A", count: 2, isCreated: false },
    { cardId: "LOCK_B", count: 1, isCreated: false },
    { cardId: "LOCK_C", count: 2, isCreated: false },
  ];
  const heldLock = { archetype: "锁定原型", deckCode: lockDecks[0]["卡组代码"], hits: 3 };
  const lockHoldPred = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: lockEvidence4,
    decks: lockDecks,
    cardIdIndex: lockCardIdx,
    dbfIdIndex: lockDbfIdx,
    locked: heldLock,
  });
  assert.strictEqual(lockHoldPred.best.archetype, "锁定原型", "新原型只高出 1 时不得换（否则 T3-T5 会反复抖）");
  assert.strictEqual(lockHoldPred.lockNext.archetype, "锁定原型");

  const lockEvidence5 = [...lockEvidence4, { cardId: "LOCK_D", count: 1, isCreated: false }];
  const lockSwitchPred = predictOpponent({
    oppClassZh: "法师",
    oppPlayedCards: lockEvidence5,
    decks: lockDecks,
    cardIdIndex: lockCardIdx,
    dbfIdIndex: lockDbfIdx,
    locked: heldLock,
  });
  assert.strictEqual(lockSwitchPred.best.archetype, "竞争原型5", "高出 2 且 ≥3 时应允许换");
  assert.strictEqual(lockSwitchPred.lockNext.archetype, "竞争原型5");

  // 6G. 未露面池与衍生牌：身份未知的手牌 + 牌库，衍生牌不参与扣减
  const poolEntities = new Map();
  let poolEid = 100;
  const addPoolEntity = (cardId, controller, zone, extra = {}) => {
    const id = ++poolEid;
    poolEntities.set(id, {
      id,
      cardId,
      controller,
      initialController: controller,
      cardType: cardId ? "SPELL" : "",
      zone,
      zonePos: 1,
      isCreated: false,
      isCoinCard: false,
      drawnTurn: 1,
      drawnInMulligan: false,
      entityName: "",
      ...extra,
    });
    return id;
  };
  poolEntities.set(1, { id: 1, cardId: "HERO_01", controller: 1, cardType: "HERO", zone: "PLAY", zonePos: 0 });
  poolEntities.set(2, { id: 2, cardId: "HERO_08", controller: 2, cardType: "HERO", zone: "PLAY", zonePos: 0 });
  addPoolEntity("GAME_005", 2, "HAND", { isCoinCard: true });
  addPoolEntity("OPP_BLIZZARD", 2, "HAND");
  for (let i = 0; i < 3; i++) addPoolEntity("", 2, "HAND");
  for (let i = 0; i < 20; i++) addPoolEntity("", 2, "DECK");
  addPoolEntity("OPP_SIGN_1", 2, "PLAY");
  const poolState = {
    phase: "IN_GAME",
    ignoredMode: false,
    localPlayerId: 1,
    opponentPlayerId: 2,
    friendlyClassZh: "法师",
    opponentClassZh: "法师",
    displayTurn: 3,
    turn: 5,
    oppDiscardCount: 0,
    players: new Map([
      [1, { heroEntityId: 1 }],
      [2, { heroEntityId: 2 }],
    ]),
    entities: poolEntities,
  };
  const poolSnap = new TrackerEngine().buildSnapshot({
    parserState: poolState,
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
    decks: oppCandidateDecks,
  });
  assert.strictEqual(poolSnap.opponent.handCount, 5, "手牌 5 张（含 1 币 1 明牌 3 未知）");
  assert.strictEqual(poolSnap.opponent.knownHandCount, 1, "明牌只算身份已知的那 1 张");
  assert.strictEqual(poolSnap.opponent.unknownHandCount, 3, "幸运币不计入未露面池");
  assert.strictEqual(poolSnap.opponent.deckCount, 20);
  assert.deepStrictEqual(
    poolSnap.opponent.unseenPool,
    { total: 23, hand: 3, deck: 20 },
    "未露面 = 未知手牌 3 + 牌库 20"
  );
  const poolBlizzard = poolSnap.opponent.prediction.keyCards.find((k) => k.cardId === "OPP_BLIZZARD");
  assert.strictEqual(poolBlizzard.state, "inHand");
  assert.strictEqual(poolBlizzard.left, 1, "构筑 2 张、明牌在手 1 张 -> 未露面 1");

  // 6G2. 衍生牌（isCreated）不占构筑名额，不得再扣一次
  addPoolEntity("OPP_BLIZZARD", 2, "HAND", { isCreated: true });
  const poolSnap2 = new TrackerEngine().buildSnapshot({
    parserState: poolState,
    cardIdIndex: oppCardIdx,
    dbfIdIndex: oppDbfIdx,
    decks: oppCandidateDecks,
  });
  const poolBlizzard2 = poolSnap2.opponent.prediction.keyCards.find((k) => k.cardId === "OPP_BLIZZARD");
  assert.strictEqual(poolBlizzard2.left, 1, "衍生牌不在 30 张构筑里，不能参与扣减");
  assert.strictEqual(poolSnap2.opponent.knownHandCount, 1, "衍生牌不算构筑内的明牌");

  console.log("  [PASS] 对手形态预测 + 衍生牌排除 + 同原型次选去重 + 防解牌剩余递减/归零沉底 + 三态(在手/未露面/已出) + 上限降级 + 原型锁定 + 未露面池 + TrackerEngine 集成");

  console.log("\n=== 7. 胜负解析与个人战绩聚合断言 (Plan C) ===");
  // Test 7A: PowerLogParser PLAYSTATE -> game:end (WON, CONCEDED+LOST, TIED, opponent fallback, duplicate COMPLETE)
  const runOutcomeCase = ({ gameSeed, extraTailLines }) => {
    const op = new PowerLogParser();
    const ended = [];
    op.on("game:end", (payload) => ended.push(payload));
    op.feedText([
      "D 13:00:00.0000000 GameState.DebugPrintPower() - CREATE_GAME",
      "D 13:00:00.0000000 GameState.DebugPrintPower() -     GameEntity EntityID=1",
      `D 13:00:00.0000000 GameState.DebugPrintPower() -         tag=GAME_SEED value=${gameSeed}`,
      "D 13:00:00.0000000 GameState.DebugPrintPower() -     Player EntityID=2 PlayerID=1 GameAccountId=[hi=0 lo=0]",
      "D 13:00:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=64",
      "D 13:00:00.0000000 GameState.DebugPrintPower() -         tag=FIRST_PLAYER value=1",
      "D 13:00:00.0000000 GameState.DebugPrintPower() -     Player EntityID=3 PlayerID=2 GameAccountId=[hi=0 lo=0]",
      "D 13:00:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=66",
      "D 13:00:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=64 CardID=HERO_08aj",
      "D 13:00:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO",
      "D 13:00:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
      "D 13:00:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=66 CardID=HERO_01",
      "D 13:00:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO",
      "D 13:00:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
      "D 13:00:00.0000000 GameState.DebugPrintGame() - PlayerID=1, PlayerName=PlayerOne#1234",
      "D 13:00:00.0000000 GameState.DebugPrintGame() - PlayerID=2, PlayerName=OpponentAI",
      "D 13:00:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=80 CardID=TLC_460",
      "D 13:00:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
      "D 13:00:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
      "D 13:00:00.0000000 GameState.DebugPrintEntityChoices() - id=1 Player=PlayerOne#1234 TaskList=1 ChoiceType=MULLIGAN CountMin=0 CountMax=3",
      "D 13:00:00.0000000 GameState.DebugPrintEntityChoices() -     Source=GameEntity",
      "D 13:00:00.0000000 GameState.DebugPrintEntityChoices() -     Entities[0]=[entityName=禁忌序列 id=80 zone=HAND zonePos=1 cardId=TLC_460 player=1]",
      "D 13:00:00.0000000 GameState.SendChoices() - id=1 ChoiceType=MULLIGAN",
      "D 13:00:05.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=1 tag=TURN value=7",
      ...extraTailLines,
      "D 13:05:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STATE value=COMPLETE",
      "D 13:05:00.1000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STATE value=COMPLETE",
    ].join("\n"));
    return ended;
  };

  const wonEnd = runOutcomeCase({
    gameSeed: "111001",
    extraTailLines: [
      "D 13:04:59.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=PLAYSTATE value=WON",
      "D 13:04:59.1000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=OpponentAI tag=PLAYSTATE value=LOST",
    ],
  });
  assert.strictEqual(wonEnd.length, 1, "重复 STATE=COMPLETE 只应触发一次 game:end");
  assert.strictEqual(wonEnd[0].result, "win");
  assert.strictEqual(wonEnd[0].turns, 4, "TURN=7 应换算为第 4 回合");
  assert.strictEqual(wonEnd[0].isCoin, false);
  assert.strictEqual(wonEnd[0].friendlyClassZh, "法师");
  assert.strictEqual(wonEnd[0].oppClassZh, "战士");
  assert.strictEqual(wonEnd[0].gameSeed, "111001");
  assert.strictEqual(wonEnd[0].fingerprint, "seed:111001");

  const concedeEnd = runOutcomeCase({
    gameSeed: "111002",
    extraTailLines: [
      "D 13:04:59.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=PLAYSTATE value=CONCEDED",
      "D 13:04:59.1000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=PLAYSTATE value=LOST",
      "D 13:04:59.2000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=OpponentAI tag=PLAYSTATE value=WON",
    ],
  });
  assert.strictEqual(concedeEnd[0].result, "loss");

  const tieEnd = runOutcomeCase({
    gameSeed: "111003",
    extraTailLines: [
      "D 13:04:59.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=PLAYSTATE value=TIED",
    ],
  });
  assert.strictEqual(tieEnd[0].result, "tie");

  const oppFallbackEnd = runOutcomeCase({
    gameSeed: "111004",
    extraTailLines: [
      "D 13:04:59.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=OpponentAI tag=PLAYSTATE value=CONCEDED",
    ],
  });
  assert.strictEqual(oppFallbackEnd[0].result, "win", "仅对手有 PLAYSTATE=CONCEDED/LOST 时也应反推我方胜利");

  // Test 7B: MatchHistoryStore persistence, deduplication, deletion, corrupt recovery & aggregation
  const statsTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-overlay-stats-"));
  try {
    const historyPath = path.join(statsTmpDir, "nested", "match-history.json");
    const store = new MatchHistoryStore(historyPath);
    const now = new Date();
    const todayTs = now.getTime();
    const yesterdayTs = todayTs - 25 * 3600 * 1000;
    const yesterdayKey = formatLocalDateKey(new Date(yesterdayTs));

    const r1 = store.recordMatch({
      fingerprint: "seed:111001",
      timestamp: todayTs - 3000,
      deckName: "任务法",
      playerClassZh: "法师",
      oppClassZh: "战士",
      oppArchetype: "尤格战",
      isCoin: false,
      result: "win",
      turns: 7,
      durationSec: 180,
    });
    assert.strictEqual(r1.added, true);

    // Duplicate fingerprint ignored
    const rDup = store.recordMatch({
      fingerprint: "seed:111001",
      timestamp: todayTs,
      deckName: "任务法",
      result: "win",
    });
    assert.strictEqual(rDup.added, false);
    assert.strictEqual(rDup.duplicate, true);

    store.recordMatch({
      fingerprint: "seed:111002",
      timestamp: todayTs - 2000,
      deckName: "任务法",
      playerClassZh: "法师",
      oppClassZh: "萨满祭司",
      isCoin: true,
      result: "loss",
      turns: 6,
    });
    store.recordMatch({
      fingerprint: "seed:111003",
      timestamp: todayTs - 1000,
      deckName: "尤格战",
      playerClassZh: "战士",
      oppClassZh: "战士",
      isCoin: false,
      result: "win",
      turns: 9,
    });
    store.recordMatch({
      fingerprint: "seed:111000",
      timestamp: yesterdayTs,
      dateKey: yesterdayKey,
      deckName: "尤格战",
      playerClassZh: "战士",
      oppClassZh: "法师",
      isCoin: true,
      result: "tie",
      turns: 12,
    });

    // Reload from disk and assert atomic persistence + getStats()
    const reloaded = new MatchHistoryStore(historyPath);
    const st = reloaded.getStats(now);
    assert.strictEqual(st.today.wins, 2);
    assert.strictEqual(st.today.losses, 1);
    assert.strictEqual(st.today.total, 3);
    assert.strictEqual(st.today.winrate, 66.7);
    assert.strictEqual(st.overall.wins, 2);
    assert.strictEqual(st.overall.losses, 1);
    assert.strictEqual(st.overall.ties, 1);
    assert.strictEqual(st.overall.total, 4);
    assert.strictEqual(st.bySide.first.wins, 2);
    assert.strictEqual(st.bySide.first.winrate, 100);
    assert.strictEqual(st.bySide.coin.losses, 1);
    assert.strictEqual(st.bySide.coin.winrate, 0);

    const questDeckStat = st.byDeck.find((d) => d.deckName === "任务法");
    assert.ok(questDeckStat && questDeckStat.wins === 1 && questDeckStat.losses === 1 && questDeckStat.winrate === 50);
    const vsWarriorStat = st.byOpponentClass.find((o) => o.oppClassZh === "战士");
    assert.ok(vsWarriorStat && vsWarriorStat.wins === 2 && vsWarriorStat.winrate === 100);
    assert.strictEqual(st.recent.length, 4);

    // Single delete
    const delRes = reloaded.deleteMatch(r1.match.id);
    assert.strictEqual(delRes.deleted, true);
    assert.strictEqual(reloaded.getStats(now).today.wins, 1);

    // clearToday preserves yesterday's record
    const clearTodayRes = reloaded.clearToday(now);
    assert.strictEqual(clearTodayRes.removedCount, 2);
    const afterClearToday = reloaded.getStats(now);
    assert.strictEqual(afterClearToday.today.total, 0);
    assert.strictEqual(afterClearToday.overall.total, 1);
    assert.strictEqual(afterClearToday.overall.ties, 1);

    // clearAll empties everything
    assert.strictEqual(reloaded.clearAll().removedCount, 1);
    assert.strictEqual(reloaded.getStats(now).overall.total, 0);

    // Corrupt JSON fallback recovery
    fs.writeFileSync(historyPath, "{broken-json", "utf8");
    const recovered = new MatchHistoryStore(historyPath);
    assert.strictEqual(recovered.getStats(now).overall.total, 0);
  } finally {
    fs.rmSync(statsTmpDir, { recursive: true, force: true });
  }
  console.log("  [PASS] PLAYSTATE 胜负解析 + 战绩原子读写/去重/删除 + 今日/总计/先后手/卡组/对阵胜率聚合");

  console.log("\n=== 8. TacticalEngine 斩杀与盘面计算断言 (Plan A) ===");
  const makeHero = (id, hp, armor = 0, atk = 0, extra = {}) => ({
    id,
    cardType: "HERO",
    health: hp,
    damage: 0,
    armor,
    atk,
    ...extra,
  });
  const makeMinion = (id, atk, health, extra = {}) => ({
    id,
    cardType: "MINION",
    atk,
    health,
    damage: 0,
    ...extra,
  });

  // 8A: Ordinary board lethal (2 minions + hero attack >= opp HP + armor)
  const tac8A = evaluateBoard({
    active: true,
    isMyTurn: true,
    availableMana: 0,
    spellPower: 0,
    friendlyHero: makeHero(64, 30, 0, 3),
    opponentHero: makeHero(66, 10, 4, 0),
    friendlyMinions: [makeMinion(101, 5, 4), makeMinion(102, 6, 3)],
    opponentMinions: [],
    friendlyHand: [],
    handCount: 0,
  });
  assert.strictEqual(tac8A.oppEffectiveHp, 14);
  assert.strictEqual(tac8A.boardFaceDamage, 14);
  assert.strictEqual(tac8A.hasLethal, true, "普通随从+英雄场攻应刚好斩杀 14 有效血甲");

  // 8B: Divine Shield Taunt clearing + leftover face lethal
  const tac8B = evaluateBoard({
    active: true,
    isMyTurn: true,
    availableMana: 0,
    spellPower: 0,
    friendlyHero: makeHero(64, 30, 0, 0),
    opponentHero: makeHero(66, 7, 0, 0),
    friendlyMinions: [
      makeMinion(101, 1, 1, { entityName: "小精灵" }),
      makeMinion(102, 3, 2, { entityName: "迅猛龙" }),
      makeMinion(103, 7, 7, { entityName: "作战傀儡" }),
    ],
    opponentMinions: [
      makeMinion(201, 4, 3, { entityName: "圣盾嘲讽", taunt: true, divineShield: true }),
    ],
    friendlyHand: [],
    handCount: 0,
  });
  assert.strictEqual(tac8B.tauntsCleared, true);
  assert.strictEqual(tac8B.boardFaceDamage, 7, "1/1破盾 + 3/2击杀3血嘲讽 + 7/7打脸应保留7点最大场攻");
  assert.strictEqual(tac8B.hasLethal, true);
  assert.ok(tac8B.lethalSteps.some((s) => s.includes("圣盾")));

  // 8C: Windfury double attack + Windfury dying on 1st attack loses 2nd swing
  const tac8C1 = evaluateBoard({
    active: true,
    isMyTurn: true,
    availableMana: 0,
    spellPower: 0,
    friendlyHero: makeHero(64, 30, 0, 0),
    opponentHero: makeHero(66, 10, 0, 0),
    friendlyMinions: [makeMinion(101, 5, 5, { windfury: 1 })],
    opponentMinions: [],
    friendlyHand: [],
    handCount: 0,
  });
  assert.strictEqual(tac8C1.boardFaceDamage, 10);
  assert.strictEqual(tac8C1.hasLethal, true, "5攻风怒打两次应计为10点伤害");

  const tac8C2 = evaluateBoard({
    active: true,
    isMyTurn: true,
    availableMana: 0,
    spellPower: 0,
    friendlyHero: makeHero(64, 30, 0, 0),
    opponentHero: makeHero(66, 5, 0, 0),
    friendlyMinions: [makeMinion(101, 5, 5, { windfury: 1 })],
    opponentMinions: [makeMinion(201, 5, 5, { taunt: true })],
    friendlyHand: [],
    handCount: 0,
  });
  assert.strictEqual(tac8C2.boardFaceDamage, 0, "风怒随从第一击撞5/5嘲讽阵亡后不应再计入第二次攻击");
  assert.strictEqual(tac8C2.hasLethal, false);

  // 8D: Rush minion (justPlayed=true, rush=true) clears taunt but cannot hit face
  const tac8D1 = evaluateBoard({
    active: true,
    isMyTurn: true,
    availableMana: 0,
    spellPower: 0,
    friendlyHero: makeHero(64, 30, 0, 0),
    opponentHero: makeHero(66, 6, 0, 0),
    friendlyMinions: [
      makeMinion(101, 4, 4, { entityName: "突袭随从", rush: true, justPlayed: true }),
      makeMinion(102, 6, 6, { entityName: "主力随从" }),
    ],
    opponentMinions: [makeMinion(201, 2, 4, { entityName: "低攻嘲讽", taunt: true })],
    friendlyHand: [],
    handCount: 0,
  });
  assert.strictEqual(tac8D1.boardFaceDamage, 6, "突袭随从应无损换掉嘲讽并保留6/6打脸");
  assert.strictEqual(tac8D1.hasLethal, true);

  const tac8D2 = evaluateBoard({
    active: true,
    isMyTurn: true,
    availableMana: 0,
    spellPower: 0,
    friendlyHero: makeHero(64, 30, 0, 0),
    opponentHero: makeHero(66, 4, 0, 0),
    friendlyMinions: [makeMinion(101, 4, 4, { rush: true, justPlayed: true })],
    opponentMinions: [],
    friendlyHand: [],
    handCount: 0,
  });
  assert.strictEqual(tac8D2.boardFaceDamage, 0, "纯突袭随从在空场时不可打脸");
  assert.strictEqual(tac8D2.hasLethal, false);

  // 8E: Spell Power (+1) + Fireball (7) + Mage Hero Power (1) within availableMana=6 + bypass taunt
  const tac8E = evaluateBoard(
    {
      active: true,
      isMyTurn: true,
      availableMana: 6,
      spellPower: 1,
      friendlyHero: makeHero(64, 30, 0, 0),
      opponentHero: makeHero(66, 8, 0, 0),
      friendlyHeroPower: { id: 69, cardId: "HERO_08bp", cost: 2, exhausted: false },
      friendlyMinions: [makeMinion(101, 2, 2, { spellPower: 1, exhausted: true, justPlayed: true })],
      opponentMinions: [makeMinion(201, 5, 10, { taunt: true })],
      friendlyHand: [{ id: 301, cardId: "CORE_CS2_029", cost: 4, entityName: "火球术" }],
      handCount: 1,
    },
    { cardIdIndex: offlineCardIdx }
  );
  assert.strictEqual(tac8E.maxTotalDamage, 8, "法强+1火球术(7)+火焰冲击(1)应无视嘲讽凑齐8伤");
  assert.strictEqual(tac8E.hasLethal, true);

  // 8F: 9-card and 10-card mill warnings
  const tac8F9 = evaluateBoard({
    active: true,
    isMyTurn: true,
    availableMana: 0,
    friendlyHero: makeHero(64, 30),
    opponentHero: makeHero(66, 30),
    friendlyMinions: [],
    opponentMinions: [],
    friendlyHand: new Array(9).fill({ id: 1, cardId: "BE_558" }),
    handCount: 9,
  });
  assert.ok(tac8F9.warnings.some((w) => w.label.includes("9张防爆牌")));
  const tac8F10 = evaluateBoard({
    active: true,
    isMyTurn: true,
    availableMana: 0,
    friendlyHero: makeHero(64, 30),
    opponentHero: makeHero(66, 30),
    friendlyMinions: [],
    opponentMinions: [],
    friendlyHand: new Array(10).fill({ id: 1, cardId: "BE_558" }),
    handCount: 10,
  });
  assert.ok(tac8F10.warnings.some((w) => w.label.includes("10张满手爆牌")));

  // 8G: Integration with PowerLogParser.getBoardState() including OVERLOAD_LOCKED
  const boardParser = new PowerLogParser();
  boardParser.feedText([
    "D 13:30:00.0000000 GameState.DebugPrintPower() - CREATE_GAME",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     Player EntityID=2 PlayerID=1 GameAccountId=[hi=0 lo=0]",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=64",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -         tag=FIRST_PLAYER value=1",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     Player EntityID=3 PlayerID=2 GameAccountId=[hi=0 lo=0]",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=66",
    "D 13:30:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=64 CardID=HERO_08aj",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=HEALTH value=30",
    "D 13:30:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=66 CardID=HERO_01",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=HEALTH value=30",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=DAMAGE value=19",
    "D 13:30:00.0000000 GameState.DebugPrintGame() - PlayerID=1, PlayerName=PlayerOne#1234",
    "D 13:30:00.0000000 GameState.DebugPrintGame() - PlayerID=2, PlayerName=OpponentAI",
    "D 13:30:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=80 CardID=CORE_CS2_029",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=SPELL",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
    "D 13:30:00.0000000 GameState.DebugPrintPower() -     tag=COST value=4",
    "D 13:30:00.0000000 GameState.DebugPrintEntityChoices() - id=1 Player=PlayerOne#1234 TaskList=1 ChoiceType=MULLIGAN CountMin=0 CountMax=3",
    "D 13:30:00.0000000 GameState.DebugPrintEntityChoices() -     Source=GameEntity",
    "D 13:30:00.0000000 GameState.DebugPrintEntityChoices() -     Entities[0]=[entityName=火球术 id=80 zone=HAND zonePos=1 cardId=CORE_CS2_029 player=1]",
    "D 13:30:00.0000000 GameState.SendChoices() - id=1 ChoiceType=MULLIGAN",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_READY",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=PlayerOne#1234 tag=CURRENT_PLAYER value=1",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=PlayerOne#1234 tag=RESOURCES value=7",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=PlayerOne#1234 tag=RESOURCES_USED value=1",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=PlayerOne#1234 tag=OVERLOAD_LOCKED value=2",
    "D 13:30:01.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=81 CardID=BE_855",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=MINION",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=ATK value=4",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=HEALTH value=4",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=SPELLPOWER value=1",
    "D 13:30:01.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=82 CardID=BE_572",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=MINION",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=ATK value=3",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=HEALTH value=2",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=RUSH value=1",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=JUST_PLAYED value=1",
    "D 13:30:01.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=83 CardID=BE_558",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=MINION",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=ATK value=1",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=HEALTH value=3",
    "D 13:30:01.0000000 GameState.DebugPrintPower() -     tag=TAUNT value=1",
  ].join("\n"));
  const liveBoard = boardParser.getBoardState();
  assert.strictEqual(liveBoard.availableMana, 4, "availableMana 应扣除 OVERLOAD_LOCKED (7 - 1 - 2 = 4)");
  assert.strictEqual(liveBoard.spellPower, 1);
  assert.strictEqual(liveBoard.isMyTurn, true);
  const liveTac = evaluateBoard(liveBoard, { cardIdIndex: offlineCardIdx });
  assert.strictEqual(liveTac.oppEffectiveHp, 11);
  assert.strictEqual(liveTac.boardFaceDamage, 4, "3/2突袭清1/3嘲讽，4/4法强随从打脸4");
  assert.strictEqual(liveTac.maxTotalDamage, 11, "4场攻 + 法强+1火球术7 = 11刚好斩杀");
  assert.strictEqual(liveTac.hasLethal, true);
  console.log("  [PASS] 普通斩杀 + 圣盾嘲讽破盾 + 风怒双打与阵亡 + 突袭不打脸 + 法强直伤 + 过载扣费 + 防爆牌预警");

  // 8H: Quest-first priority in non-lethal playSuggestion
  const tac8H = evaluateBoard(
    {
      active: true,
      isMyTurn: true,
      availableMana: 1,
      hasActiveQuest: false,
      friendlyHero: makeHero(64, 30, 0, 0),
      opponentHero: makeHero(66, 30, 0, 0),
      friendlyHeroPower: { id: 69, cardId: "HERO_08bp", cost: 2, exhausted: false },
      friendlyMinions: [],
      opponentMinions: [],
      friendlyHand: [
        { id: 301, cardId: "BE_558", cost: 1, cardType: "MINION" },
        { id: 302, cardId: "TLC_460", cost: 1, cardType: "SPELL", isQuest: true },
      ],
      handCount: 2,
    },
    { cardIdIndex: offlineCardIdx }
  );
  assert.strictEqual(tac8H.hasLethal, false);
  assert.ok(tac8H.playSuggestion && tac8H.playSuggestion.summary.includes("挂任务：禁忌序列"));
  assert.ok(tac8H.playSuggestion.steps[0].includes("挂任务：禁忌序列"));

  // 8I: Coin tempo (1 mana + Coin + 2-drop -> Coin into 2-drop) vs Coin discipline (has 1-drop / no card >=2)
  const tac8ICoin = evaluateBoard(
    {
      active: true,
      isMyTurn: true,
      availableMana: 1,
      friendlyHero: makeHero(64, 30, 0, 0),
      opponentHero: makeHero(66, 30, 0, 0),
      friendlyHeroPower: { id: 69, cardId: "HERO_08bp", cost: 2, exhausted: false },
      friendlyMinions: [],
      opponentMinions: [],
      friendlyHand: [
        { id: 301, cardId: "GAME_005", isCoinCard: true, cost: 0 },
        { id: 302, cardId: "BE_150", cost: 2, cardType: "MINION" },
      ],
      handCount: 2,
    },
    { cardIdIndex: offlineCardIdx }
  );
  assert.ok(
    tac8ICoin.playSuggestion &&
      tac8ICoin.playSuggestion.summary.includes("跳币") &&
      tac8ICoin.playSuggestion.summary.includes("线圈携载机"),
    "无1费随从时应推荐跳币拍2费线圈携载机"
  );

  const tac8INoCoin = evaluateBoard(
    {
      active: true,
      isMyTurn: true,
      availableMana: 1,
      friendlyHero: makeHero(64, 30, 0, 0),
      opponentHero: makeHero(66, 30, 0, 0),
      friendlyHeroPower: { id: 69, cardId: "HERO_08bp", cost: 2, exhausted: false },
      friendlyMinions: [],
      opponentMinions: [],
      friendlyHand: [
        { id: 301, cardId: "GAME_005", isCoinCard: true, cost: 0 },
        { id: 302, cardId: "BE_558", cost: 1, cardType: "MINION" },
        { id: 303, cardId: "BE_150", cost: 2, cardType: "MINION" },
      ],
      handCount: 3,
    },
    { cardIdIndex: offlineCardIdx }
  );
  assert.ok(
    tac8INoCoin.playSuggestion &&
      !tac8INoCoin.playSuggestion.summary.includes("跳币") &&
      tac8INoCoin.playSuggestion.summary.includes("石头护手"),
    "已有合适1费牌时不应无意义交幸运币"
  );

  const tac8INoCoinHpOnly = evaluateBoard(
    {
      active: true,
      isMyTurn: true,
      availableMana: 1,
      friendlyHero: makeHero(64, 30, 0, 0),
      opponentHero: makeHero(66, 30, 0, 0),
      friendlyHeroPower: { id: 69, cardId: "HERO_08bp", cost: 2, exhausted: false },
      friendlyMinions: [],
      opponentMinions: [],
      friendlyHand: [
        { id: 301, cardId: "GAME_005", isCoinCard: true, cost: 0 },
        { id: 302, cardId: "CORE_CS2_029", cost: 4, cardType: "SPELL" },
      ],
      handCount: 2,
    },
    { cardIdIndex: offlineCardIdx }
  );
  assert.strictEqual(
    tac8INoCoinHpOnly.playSuggestion.summary,
    "空过 / 结束回合",
    "1费不应为了按2费英雄技能而浪费幸运币"
  );

  // 8J: Full mana combo + Hero Power (5 mana: 3-drop + 2-cost Hero Power)
  const tac8J = evaluateBoard(
    {
      active: true,
      isMyTurn: true,
      availableMana: 5,
      friendlyHero: makeHero(64, 30, 0, 0),
      opponentHero: makeHero(66, 30, 0, 0),
      friendlyHeroPower: { id: 69, cardId: "HERO_08bp", cost: 2, exhausted: false },
      friendlyMinions: [],
      opponentMinions: [],
      friendlyHand: [{ id: 301, cardId: "CORE_EDR_004_2026", cost: 3, cardType: "MINION" }],
      handCount: 1,
    },
    { cardIdIndex: offlineCardIdx }
  );
  assert.ok(
    tac8J.playSuggestion &&
      tac8J.playSuggestion.steps.some((s) => s.includes("迅猛龙先锋")) &&
      tac8J.playSuggestion.steps.some((s) => s.includes("英雄技能")),
    "5费应打出3费随从并补满2费英雄技能"
  );

  // 8K: Board value trade / threat removal + empty pass fallback
  const tac8KTrade = evaluateBoard({
    active: true,
    isMyTurn: true,
    availableMana: 0,
    friendlyHero: makeHero(64, 30, 0, 0),
    opponentHero: makeHero(66, 30, 0, 0),
    friendlyHeroPower: { id: 69, cardId: "HERO_08bp", cost: 2, exhausted: true },
    friendlyMinions: [makeMinion(101, 4, 5, { entityName: "我方4/5" })],
    opponentMinions: [makeMinion(201, 3, 4, { entityName: "敌方3/4" })],
    friendlyHand: [],
    handCount: 0,
  });
  assert.ok(
    tac8KTrade.playSuggestion &&
      tac8KTrade.playSuggestion.steps.some((s) => s.includes("白吃") && s.includes("敌方3/4"))
  );

  const tac8KPass = evaluateBoard(
    {
      active: true,
      isMyTurn: true,
      availableMana: 0,
      friendlyHero: makeHero(64, 30, 0, 0),
      opponentHero: makeHero(66, 30, 0, 0),
      friendlyHeroPower: { id: 69, cardId: "HERO_08bp", cost: 2, exhausted: false },
      friendlyMinions: [],
      opponentMinions: [],
      friendlyHand: [{ id: 301, cardId: "CORE_CS2_029", cost: 4, cardType: "SPELL" }],
      handCount: 1,
    },
    { cardIdIndex: offlineCardIdx }
  );
  assert.strictEqual(tac8KPass.playSuggestion.summary, "空过 / 结束回合");

  // 8L: When hasLethal is true, playSuggestion stays null and lethal takes priority
  const tac8L = evaluateBoard(
    {
      active: true,
      isMyTurn: true,
      availableMana: 1,
      hasActiveQuest: false,
      friendlyHero: makeHero(64, 30, 0, 0),
      opponentHero: makeHero(66, 5, 0, 0),
      friendlyMinions: [makeMinion(101, 6, 6)],
      opponentMinions: [],
      friendlyHand: [{ id: 302, cardId: "TLC_460", cost: 1, cardType: "SPELL", isQuest: true }],
      handCount: 1,
    },
    { cardIdIndex: offlineCardIdx }
  );
  assert.strictEqual(tac8L.hasLethal, true);
  assert.strictEqual(tac8L.playSuggestion, null, "可斩杀时应维持斩杀最高优先级，playSuggestion 置空");

  // 8M: Quest / Sidequest anti-rehang & same-turn duplicate quest prevention
  const questBoardParser = new PowerLogParser();
  questBoardParser.feedText([
    "D 23:05:01.0000000 GameState.DebugPrintPower() - CREATE_GAME",
    "D 23:05:01.0000001 GameState.DebugPrintPower() -     GameEntity EntityID=1",
    "D 23:05:01.0000002 GameState.DebugPrintPower() -         tag=ZONE value=PLAY",
    "D 23:05:01.0000003 GameState.DebugPrintPower() -     Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]",
    "D 23:05:01.0000004 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=64",
    "D 23:05:01.0000005 GameState.DebugPrintPower() -         tag=FIRST_PLAYER value=1",
    "D 23:05:01.0000006 GameState.DebugPrintPower() -     Player EntityID=3 PlayerID=2 GameAccountId=[hi=1 lo=2]",
    "D 23:05:01.0000007 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=66",
    "D 23:05:01.0000008 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=64 CardID=HERO_05",
    "D 23:05:01.0000009 GameState.DebugPrintPower() -         tag=CONTROLLER value=1",
    "D 23:05:01.0000010 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO",
    "D 23:05:01.0000011 GameState.DebugPrintPower() -         tag=CLASS value=HUNTER",
    "D 23:05:01.0000012 GameState.DebugPrintPower() -         tag=HEALTH value=30",
    "D 23:05:01.0000013 GameState.DebugPrintPower() -         tag=ZONE value=PLAY",
    "D 23:05:01.0000014 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=66 CardID=HERO_08",
    "D 23:05:01.0000015 GameState.DebugPrintPower() -         tag=CONTROLLER value=2",
    "D 23:05:01.0000016 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO",
    "D 23:05:01.0000017 GameState.DebugPrintPower() -         tag=CLASS value=MAGE",
    "D 23:05:01.0000018 GameState.DebugPrintPower() -         tag=HEALTH value=30",
    "D 23:05:01.0000019 GameState.DebugPrintPower() -         tag=ZONE value=PLAY",
    "D 23:05:01.0000020 GameState.DebugPrintPower() -     SHOW_ENTITY - Updating Entity=201 CardID=TLC_EVENT_400",
    "D 23:05:01.0000021 GameState.DebugPrintPower() -         tag=CONTROLLER value=1",
    "D 23:05:01.0000022 GameState.DebugPrintPower() -         tag=CARDTYPE value=SPELL",
    "D 23:05:01.0000023 GameState.DebugPrintPower() -         tag=ZONE value=HAND",
    "D 23:05:01.0000024 GameState.DebugPrintPower() -         tag=COST value=1",
    "D 23:05:01.0000025 GameState.DebugPrintPower() -         tag=SIDEQUEST value=1",
    "D 23:05:01.0000026 GameState.DebugPrintPower() -     SHOW_ENTITY - Updating Entity=202 CardID=TLC_EVENT_400",
    "D 23:05:01.0000027 GameState.DebugPrintPower() -         tag=CONTROLLER value=1",
    "D 23:05:01.0000028 GameState.DebugPrintPower() -         tag=CARDTYPE value=SPELL",
    "D 23:05:01.0000029 GameState.DebugPrintPower() -         tag=ZONE value=HAND",
    "D 23:05:01.0000030 GameState.DebugPrintPower() -         tag=COST value=1",
    "D 23:05:01.0000031 GameState.DebugPrintPower() -         tag=SIDEQUEST value=1",
    "D 23:05:01.0000032 GameState.DebugPrintPower() -     TAG_CHANGE Entity=1 tag=STEP value=BEGIN_MULLIGAN",
    "D 23:05:01.0000033 GameState.DebugPrintEntityChoices() - id=1 Player=QuestTester TaskList= ChoiceType=MULLIGAN CountMin=0 CountMax=2",
    "D 23:05:01.0000034 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=围攻城门 id=201 zone=HAND zonePos=1 cardId=TLC_EVENT_400 player=1]",
    "D 23:05:01.0000035 GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=围攻城门 id=202 zone=HAND zonePos=2 cardId=TLC_EVENT_400 player=1]",
    "D 23:05:01.0000036 GameState.DebugPrintPower() -     TAG_CHANGE Entity=1 tag=STEP value=MAIN_ACTION",
    "D 23:05:01.0000037 GameState.DebugPrintPower() -     TAG_CHANGE Entity=201 tag=ZONE value=SECRET",
    "D 23:05:01.0000038 GameState.DebugPrintPower() -     TAG_CHANGE Entity=2 tag=CURRENT_PLAYER value=1",
    "D 23:05:01.0000039 GameState.DebugPrintPower() -     TAG_CHANGE Entity=2 tag=RESOURCES value=3",
  ].join("\n"));
  const questBs = questBoardParser.getBoardState();
  assert.ok(
    Array.isArray(questBs.activeQuestCardIds) &&
      questBs.activeQuestCardIds.includes("TLC_EVENT_400"),
    "getBoardState().activeQuestCardIds 应收录已挂出的支线任务"
  );
  const tac8MActive = evaluateBoard(questBs, { cardIdIndex: offlineCardIdx });
  assert.strictEqual(
    tac8MActive.playSuggestion.plan.plays.filter((p) => p.cardId === "TLC_EVENT_400").length,
    0,
    "场上已挂同名支线任务《围攻城门》时绝不推荐重挂"
  );
  assert.ok(
    !tac8MActive.playSuggestion.steps.some((s) => s.includes("围攻城门")),
    "场上已挂同名支线任务时 steps 不得包含重挂建议"
  );

  const tac8MDoubleHand = evaluateBoard(
    {
      active: true,
      isMyTurn: true,
      availableMana: 3,
      hasActiveQuest: false,
      activeQuestCardIds: [],
      friendlyHero: makeHero(64, 30, 0, 0),
      opponentHero: makeHero(66, 30, 0, 0),
      friendlyMinions: [],
      opponentMinions: [],
      friendlyHand: [
        { id: 401, cardId: "TLC_EVENT_400", cost: 1, cardType: "SPELL", isSideQuest: true },
        { id: 402, cardId: "TLC_EVENT_400", cost: 1, cardType: "SPELL", isSideQuest: true },
        { id: 403, cardId: "BE_572", cost: 2, cardType: "MINION" },
        { id: 404, cardId: "GAME_005", cost: 0, cardType: "SPELL", isCoinCard: true },
      ],
      handCount: 4,
    },
    { cardIdIndex: offlineCardIdx }
  );
  assert.strictEqual(
    tac8MDoubleHand.playSuggestion.plan.plays.filter((p) => p.cardId === "TLC_EVENT_400").length,
    1,
    "手牌有两张同名支线任务时同回合至多挂 1 张，禁止同回合连挂两张"
  );

  // Zero base mana + Coin path must also forbid double sidequest via searchBestCombo
  const tac8MDoubleCoinOnly = evaluateBoard(
    {
      active: true,
      isMyTurn: true,
      availableMana: 0,
      hasActiveQuest: false,
      activeQuestCardIds: [],
      friendlyHero: makeHero(64, 30, 0, 0),
      opponentHero: makeHero(66, 30, 0, 0),
      friendlyMinions: [],
      opponentMinions: [],
      friendlyHand: [
        { id: 401, cardId: "TLC_EVENT_400", cost: 1, cardType: "SPELL", isSideQuest: true },
        { id: 402, cardId: "TLC_EVENT_400", cost: 1, cardType: "SPELL", isSideQuest: true },
        { id: 404, cardId: "GAME_005", cost: 0, cardType: "SPELL", isCoinCard: true },
      ],
      handCount: 3,
    },
    { cardIdIndex: offlineCardIdx }
  );
  assert.ok(
    tac8MDoubleCoinOnly.playSuggestion.plan.plays.filter((p) => p.cardId === "TLC_EVENT_400").length <= 1,
    "跳币组合搜索分支也不得同回合连挂两张同名任务/支线任务"
  );
  console.log("  [PASS] 每回合常规出牌建议 (任务优先 + 跳币节奏与克制 + 费用打满 + 优势交换 + 斩杀优先 + 同名任务防重挂)");

  console.log("\n=== 9. 回放匹配结果预览 (先手 vs 萨满祭司) ===");
  for (const c of liveEval.cards) {
    const imp = c.baseImpact != null ? `${c.baseImpact > 0 ? "+" : ""}${c.baseImpact.toFixed(1)}pp` : "—";
    const opp = c.oppOverride ? ` | ${c.oppOverride.label} (${c.oppOverride.impact > 0 ? "+" : ""}${c.oppOverride.impact.toFixed(1)}pp)` : "";
    console.log(`  #${c.slot} [${c.cost}费] ${c.name} (${c.cardId}) => 【${c.verdict.label}】 基准=${imp}${opp}`);
  }

  console.log("\n=== 10. 出牌事件与回合偏差对齐断言 (Plan D) ===");

  // 10A: parser 只把「本地玩家 HAND->PLAY/SECRET」认定为打出
  const devFixturePath = path.join(FIXTURES_DIR, "sample_play_deviation.log");
  const devLines = fs.readFileSync(devFixturePath, "utf8").split(/\r?\n/).filter(Boolean);
  const devParser = new PowerLogParser();
  const playedEvents = [];
  devParser.on("card:played", (p) => playedEvents.push(p));
  for (const line of devLines) devParser.feedLine(line);

  assert.deepStrictEqual(
    playedEvents.map((p) => p.cardId),
    ["CS2_029", "CS2_032"],
    "只有本地玩家 HAND->PLAY 才算打出：弃牌(HAND->GRAVE)与对手出牌必须排除"
  );
  assert.strictEqual(playedEvents[0].cost, 4, "打出事件必须带已知费用，供偏差判定区分真实 0 费与未上报");
  assert.strictEqual(playedEvents[0].turn, 1, "打出事件应记录 displayTurn");
  assert.strictEqual(playedEvents[1].turn, 2, "第二回合的出牌应归到 displayTurn=2");

  // 10B: 回合对齐 + 关键决策点偏差判定
  const devTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-dev-"));
  const devLogPath = path.join(devTmpDir, "deviation-log.jsonl");
  const mkDevBoard = (over = {}) => ({
    active: true,
    isMyTurn: true,
    turn: 2,
    displayTurn: 1,
    availableMana: 3,
    friendlyMinions: [],
    opponentMinions: [],
    friendlyHand: [],
    handCount: 1,
    ...over,
  });
  const mkDevTactical = (plan, hasLethal = false) => ({
    active: true,
    isMyTurn: true,
    hasLethal,
    playSuggestion: hasLethal ? null : { summary: "", steps: [], reason: "", plan },
  });

  const devTracker = new DeviationTracker({ filePath: devLogPath });
  devTracker.reset();
  devTracker.onState({
    board: mkDevBoard(),
    tactical: mkDevTactical({
      plays: [{ cardId: "CS2_029", name: "火球术", cost: 4, isHeroPower: false }],
      useCoin: false,
      tradeSteps: [],
    }),
  });
  devTracker.onState({ board: mkDevBoard({ isMyTurn: false }), tactical: null });
  const devGame1 = devTracker.endGame({ result: "loss", turns: 2, fingerprint: "seed:dev1" });
  assert.strictEqual(devGame1.added, true, "有可评估回合的对局应落盘");
  assert.strictEqual(devGame1.record.evaluatedTurns, 1);
  assert.strictEqual(devGame1.record.deviatedTurns, 1);
  assert.deepStrictEqual(
    devGame1.record.deviations[0].kinds,
    ["pass"],
    "有牌可打却完全不动 → 判为空过"
  );
  assert.deepStrictEqual(
    devGame1.record.deviations[0].missed,
    ["火球术"],
    "建议未采纳只作参考数据保留，不再计入偏差类型"
  );

  // 打满费用、按建议出牌 → 不应产生任何偏差
  devTracker.reset();
  devTracker.onState({
    board: mkDevBoard({ turn: 4, displayTurn: 2 }),
    tactical: mkDevTactical({
      plays: [{ cardId: "CS2_029", name: "火球术", cost: 4, isHeroPower: false }],
      useCoin: false,
      tradeSteps: [],
    }),
  });
  devTracker.onCardPlayed({ cardId: "CS2_029", name: "火球术", cost: 4, isCoinCard: false });
  devTracker.onState({
    board: mkDevBoard({ turn: 5, displayTurn: 3, isMyTurn: false, availableMana: 0 }),
    tactical: null,
  });
  const devGame2 = devTracker.endGame({ result: "win", turns: 6, fingerprint: "seed:dev2" });
  assert.strictEqual(devGame2.record.evaluatedTurns, 1);
  assert.strictEqual(devGame2.record.deviatedTurns, 0, "打满费用且按建议出牌不应记录偏差");

  const devReport = devTracker.getReport();
  assert.strictEqual(devReport.games, 2);
  assert.strictEqual(devReport.evaluatedTurns, 2);
  assert.strictEqual(devReport.deviatedTurns, 1);
  assert.strictEqual(devReport.deviationRate, 50);
  assert.strictEqual(devReport.byKind.pass, 1);
  assert.strictEqual(
    devReport.byKind.wasted_mana,
    undefined,
    "『剩法力没打完』已降级为风格标记，不得再出现在偏差统计里"
  );
  assert.strictEqual(
    devReport.byKind.missed,
    undefined,
    "已废弃的 missed/off_plan 类型不得再出现在统计中"
  );
  assert.strictEqual(devReport.byKind.off_plan, undefined);
  assert.strictEqual(devReport.winrate.withDev.winrate, 0, "有偏差场次胜率应按胜负单独聚合");
  assert.strictEqual(devReport.winrate.withoutDev.winrate, 100);
  assert.deepStrictEqual(devReport.topMissed[0], { name: "火球术", count: 1 });

  // 「回合结束时还剩法力」不再算偏差，只记为风格标记 heldManaTurns。
  // 实战：10 费只花 6 费剩 4（引擎自己的方案也只花 6 费）→ 未过半，不算留手。
  const devHalf = new DeviationTracker({ filePath: null });
  devHalf.reset();
  devHalf.onState({
    board: mkDevBoard({ turn: 12, displayTurn: 6, availableMana: 10, handCount: 2 }),
    tactical: mkDevTactical({
      plays: [
        { cardId: "CS2_029", name: "火球术", cost: 4, isHeroPower: false },
        { cardId: "CS2_032", name: "烈焰风暴", cost: 2, isHeroPower: false },
      ],
      useCoin: false,
      tradeSteps: [],
    }),
  });
  devHalf.onCardPlayed({ cardId: "CS2_029", name: "火球术", cost: 4, isCoinCard: false });
  devHalf.onCardPlayed({ cardId: "CS2_032", name: "烈焰风暴", cost: 2, isCoinCard: false });
  devHalf.onState({
    board: mkDevBoard({ turn: 13, displayTurn: 6, isMyTurn: false, availableMana: 4 }),
    tactical: null,
  });
  const halfGame = devHalf.endGame({ result: "loss" });
  assert.strictEqual(halfGame.record.evaluatedTurns, 1);
  assert.strictEqual(halfGame.record.deviatedTurns, 0, "剩 4/10 费不得判成偏差");
  assert.strictEqual(halfGame.record.heldManaTurns.length, 0, "剩 4/10 费（未过半）不算留手");

  // 只用英雄技能、剩 8/10 费 → 记为留手回合（不计偏差），
  // 且必须记下英雄技能已使用，否则"只点技能"与"什么都没做"在下游无法区分。
  const devHp = new DeviationTracker({ filePath: null });
  devHp.reset();
  devHp.onState({
    board: mkDevBoard({ turn: 18, displayTurn: 9, availableMana: 10, handCount: 1 }),
    tactical: mkDevTactical({
      plays: [
        { cardId: "BE_855", name: "始生怪熊", cost: 3, isHeroPower: false },
        { cardId: "HERO_06bp", name: "变形", cost: 2, isHeroPower: true },
      ],
      useCoin: false,
      tradeSteps: [],
    }),
  });
  devHp.onHeroPowerUsed();
  devHp.onState({
    board: mkDevBoard({ turn: 19, displayTurn: 9, isMyTurn: false, availableMana: 8 }),
    tactical: null,
  });
  const hpGame = devHp.endGame({ result: "loss" });
  assert.strictEqual(hpGame.record.deviatedTurns, 0, "留手是选择，不是偏差");
  assert.strictEqual(hpGame.record.heldManaTurns.length, 1, "剩 8/10 费应记为留手回合");
  assert.strictEqual(
    hpGame.record.heldManaTurns[0].heroPowerUsed,
    true,
    "英雄技能使用情况必须落盘，否则无法区分『只点技能』和『空过』"
  );

  // 空手牌 + 无英雄技能可点 → 没有可执行动作，既不算空过也不算留手
  const devEmpty = new DeviationTracker({ filePath: null });
  devEmpty.reset();
  devEmpty.onState({
    board: mkDevBoard({ availableMana: 5, handCount: 0 }),
    tactical: mkDevTactical({
      plays: [{ cardId: "CS2_029", name: "火球术", cost: 4, isHeroPower: false }],
      useCoin: false,
      tradeSteps: [],
    }),
  });
  devEmpty.onState({ board: mkDevBoard({ isMyTurn: false, availableMana: 5 }), tactical: null });
  const emptyGame = devEmpty.endGame({ result: "loss" });
  assert.strictEqual(emptyGame.record.evaluatedTurns, 1);
  assert.strictEqual(emptyGame.record.deviatedTurns, 0, "空手牌时无可执行动作，不得判成空过");
  assert.strictEqual(emptyGame.record.heldManaTurns.length, 0, "空手牌留费不算留手");

  // 留手必须在报表里单独成一栏，且与偏差率完全分开
  const hpReport = devHp.getReport();
  assert.strictEqual(hpReport.heldMana.turns, 1, "留手回合数应进入报表");
  assert.strictEqual(hpReport.heldMana.winrateWithHold, 0, "留手场次胜率按胜负单独聚合");
  assert.strictEqual(hpReport.heldMana.winrateWithoutHold, null, "没有非留手场次时胜率应为 null");
  assert.strictEqual(hpReport.deviationRate, 0, "留手不得影响偏差率");

  // 赢在自己回合：没有"对手回合开始"那一跳来关回合，只能由 endGame 关；
  // 而最后一次法力变化可能比 100ms 节流推送更晚。真实对局（任务法 seed:1936374491）：
  // 12 法力 → 花 1（已推送）→ 花 5（未推送）→ 59ms 后获胜，manaLeft 记成 11，实际 7。
  const devFinalBoard = new DeviationTracker({ filePath: null });
  devFinalBoard.reset();
  devFinalBoard.onState({
    board: mkDevBoard({ availableMana: 12, handCount: 5 }),
    tactical: mkDevTactical({
      plays: [{ cardId: "CS2_032", name: "烈焰风暴", cost: 7, isHeroPower: false }],
      useCoin: false,
      tradeSteps: [],
    }),
  });
  devFinalBoard.onCardPlayed({ cardId: "CS2_029", name: "火球术", cost: 4, isCoinCard: false });
  devFinalBoard.onState({
    board: mkDevBoard({ availableMana: 11, handCount: 4 }),
    tactical: null,
  });
  devFinalBoard.onCardPlayed({ cardId: "CS2_032", name: "烈焰风暴", cost: 7, isCoinCard: false });
  const finalBoardGame = devFinalBoard.endGame({
    result: "win",
    finalBoard: mkDevBoard({ availableMana: 7, handCount: 2, isMyTurn: true }),
  });
  assert.strictEqual(finalBoardGame.record.heldManaTurns.length, 1, "剩 7/12 仍应记为留手回合");
  assert.strictEqual(finalBoardGame.record.heldManaTurns[0].mana, 12, "回合开始法力应为 12");
  assert.strictEqual(
    finalBoardGame.record.heldManaTurns[0].manaLeft,
    7,
    "赢在自己回合时必须用最终盘面关闭回合，不得沿用上一次推送的旧盘面（真实对局误记成 11）"
  );
  // 落盘证据：这次关回合确实比上一次推送更新，事后可统计误伤次数
  assert.deepStrictEqual(
    finalBoardGame.record.boardRefresh,
    { used: true, manaFrom: 11, manaTo: 7, changed: true },
    "关回合的盘面刷新情况必须落盘"
  );
  // 正常结束（对手回合开始前就关掉）的对局没有旧盘面对比，字段应为 null
  assert.strictEqual(devGame1.record.boardRefresh, null, "非自回合结束的对局不得写入 boardRefresh");

  // 空过偏差：有可打动作却结束回合
  const devPass = new DeviationTracker({ filePath: null });
  devPass.reset();
  devPass.onState({
    board: mkDevBoard(),
    tactical: mkDevTactical({
      plays: [{ cardId: "CS2_029", name: "火球术", cost: 4, isHeroPower: false }],
      useCoin: false,
      tradeSteps: [],
    }),
  });
  devPass.onState({ board: mkDevBoard({ isMyTurn: false }), tactical: null });
  const passGame = devPass.endGame({ result: "loss" });
  assert.deepStrictEqual(
    passGame.record.deviations[0].kinds,
    ["pass"],
    "有牌可打却完全不动 → 只记空过一次，不应同时记空费"
  );

  // 换怪偏差：存在合法攻击者，却没换掉任何敌方随从
  const devTrade = new DeviationTracker({ filePath: null });
  devTrade.reset();
  const tradeBoard = mkDevBoard({
    opponentMinions: [{ id: 55, health: 2, damage: 0 }],
    friendlyMinions: [
      { id: 77, atk: 3, health: 3, justPlayed: false, exhausted: false, numAttacksThisTurn: 0 },
    ],
  });
  devTrade.onState({
    board: tradeBoard,
    tactical: mkDevTactical({
      plays: [{ cardId: "CS2_029", name: "火球术", cost: 4, isHeroPower: false }],
      useCoin: false,
      tradeSteps: ["换掉 55"],
    }),
  });
  devTrade.onCardPlayed({ cardId: "CS2_029", name: "火球术", cost: 4, isCoinCard: false });
  devTrade.onState({
    board: { ...tradeBoard, isMyTurn: false, availableMana: 0 },
    tactical: null,
  });
  const tradeGame = devTrade.endGame({ result: "loss" });
  assert.ok(
    tradeGame.record.deviations[0].kinds.includes("trade"),
    "有合法攻击者却没换怪应记为该换没换"
  );
  assert.strictEqual(tradeGame.record.deviations[0].eligibleAttackers, 1);
  assert.strictEqual(tradeGame.record.deviations[0].enemyMinionsKilled, 0);

  // 召唤失调：随从当回合打出且无冲锋/突袭 → 物理上无法攻击，绝不能判「该换没换」
  const devSick = new DeviationTracker({ filePath: null });
  devSick.reset();
  const sickBoard = mkDevBoard({
    opponentMinions: [{ id: 55, health: 2, damage: 0 }],
    friendlyMinions: [
      { id: 77, atk: 3, health: 3, justPlayed: true, exhausted: true, numAttacksThisTurn: 0 },
    ],
  });
  devSick.onState({
    board: sickBoard,
    tactical: mkDevTactical({
      plays: [{ cardId: "CS2_029", name: "火球术", cost: 4, isHeroPower: false }],
      useCoin: false,
      tradeSteps: ["换掉 55"],
    }),
  });
  devSick.onCardPlayed({ cardId: "CS2_029", name: "火球术", cost: 4, isCoinCard: false });
  devSick.onState({
    board: { ...sickBoard, isMyTurn: false, availableMana: 0 },
    tactical: null,
  });
  const sickGame = devSick.endGame({ result: "loss" });
  assert.strictEqual(
    sickGame.record.deviatedTurns,
    0,
    "召唤失调的随从不得被判为该换没换（这是真实对局里踩过的误判）"
  );
  assert.strictEqual(sickGame.record.evaluatedTurns, 1, "该回合仍应计入可评估回合数");

  // 突袭随从当回合可攻击随从，但打不了脸 —— 有合法攻击者，因此仍可判换怪
  const devRush = new DeviationTracker({ filePath: null });
  devRush.reset();
  const rushBoard = mkDevBoard({
    opponentMinions: [{ id: 55, health: 2, damage: 0 }],
    friendlyMinions: [
      { id: 88, atk: 2, health: 2, justPlayed: true, exhausted: true, rush: true, numAttacksThisTurn: 0 },
    ],
  });
  devRush.onState({
    board: rushBoard,
    tactical: mkDevTactical({
      plays: [{ cardId: "CS2_029", name: "火球术", cost: 4, isHeroPower: false }],
      useCoin: false,
      tradeSteps: ["换掉 55"],
    }),
  });
  devRush.onCardPlayed({ cardId: "CS2_029", name: "火球术", cost: 4, isCoinCard: false });
  devRush.onState({ board: { ...rushBoard, isMyTurn: false, availableMana: 0 }, tactical: null });
  const rushGame = devRush.endGame({ result: "loss" });
  assert.ok(
    rushGame.record.deviations[0].kinds.includes("trade"),
    "突袭随从当回合就能攻击，该换没换必须判出来"
  );

  // 跳币偏差：只有"跳了币却还有法力没用完"才算浪费。
  // 引擎没建议跳币 ≠ 跳币是错的——用它打出引擎没考虑到的更贵线路，是另一条方案。
  const devCoinWaste = new DeviationTracker({ filePath: null });
  devCoinWaste.reset();
  devCoinWaste.onState({
    board: mkDevBoard({ availableMana: 4, handCount: 2 }),
    tactical: mkDevTactical({
      plays: [{ cardId: "CS2_029", name: "火球术", cost: 4, isHeroPower: false }],
      useCoin: false,
      tradeSteps: [],
    }),
  });
  devCoinWaste.onCardPlayed({ cardId: "GAME_005", name: "幸运币", cost: 0, isCoinCard: true });
  devCoinWaste.onCardPlayed({ cardId: "CS2_032", name: "烈焰风暴", cost: 4, isCoinCard: false });
  devCoinWaste.onState({
    board: mkDevBoard({ isMyTurn: false, availableMana: 1 }),
    tactical: null,
  });
  const coinWasteGame = devCoinWaste.endGame({ result: "win" });
  assert.deepStrictEqual(
    coinWasteGame.record.deviations[0].kinds,
    ["coin"],
    "跳币后还剩 1 费 → 幸运币白跳"
  );
  assert.ok(
    !coinWasteGame.record.deviations[0].offPlan.includes("幸运币"),
    "幸运币不得被当成计划外卡牌"
  );
  assert.deepStrictEqual(
    coinWasteGame.record.deviations[0].offPlan,
    ["烈焰风暴"],
    "引擎没建议过的牌才算计划外"
  );

  // 实战回归：10 费 + 2 枚幸运币打出 3 费 + 9 费，剩 0 费 —— 两枚币都吃干净了，
  // 旧规则（"引擎不建议跳币"）把它误判成跳币偏差。
  const devCoinOk = new DeviationTracker({ filePath: null });
  devCoinOk.reset();
  devCoinOk.onState({
    board: mkDevBoard({ availableMana: 10, handCount: 3 }),
    tactical: mkDevTactical({
      plays: [{ cardId: "BE_855", name: "始生怪熊", cost: 3, isHeroPower: false }],
      useCoin: false,
      tradeSteps: [],
    }),
  });
  devCoinOk.onCardPlayed({ cardId: "GAME_005", name: "幸运币", cost: 0, isCoinCard: true });
  devCoinOk.onCardPlayed({ cardId: "GAME_005", name: "幸运币", cost: 0, isCoinCard: true });
  devCoinOk.onCardPlayed({ cardId: "JAIL_866", name: "致命配方", cost: 3, isCoinCard: false });
  devCoinOk.onCardPlayed({ cardId: "EDR_480", name: "戈德林", cost: 9, isCoinCard: false });
  devCoinOk.onState({
    board: mkDevBoard({ isMyTurn: false, availableMana: 0 }),
    tactical: null,
  });
  const coinOkGame = devCoinOk.endGame({ result: "loss" });
  assert.strictEqual(
    coinOkGame.record.deviatedTurns,
    0,
    "跳币把法力吃干净（12 费打满）不得判成跳币浪费"
  );

  // 漏斩杀：本回合出现斩杀机会却没赢下 → 记录
  const devLethal = new DeviationTracker({ filePath: null });
  devLethal.reset();
  devLethal.onState({ board: mkDevBoard(), tactical: mkDevTactical(null, true) });
  devLethal.onState({ board: mkDevBoard({ isMyTurn: false }), tactical: null });
  const lethalLoss = devLethal.endGame({ result: "loss" });
  assert.strictEqual(lethalLoss.added, true, "错失斩杀应被记录");
  assert.deepStrictEqual(lethalLoss.record.deviations[0].kinds, ["missed_lethal"]);

  // 本回合赢下的斩杀不算漏斩杀
  const devLethalWin = new DeviationTracker({ filePath: null });
  devLethalWin.reset();
  devLethalWin.onState({ board: mkDevBoard(), tactical: mkDevTactical(null, true) });
  const lethalWin = devLethalWin.endGame({ result: "win" });
  assert.strictEqual(lethalWin.added, false, "本回合赢下的斩杀不应记成漏斩杀");
  assert.strictEqual(lethalWin.reason, "no_evaluated_turns");

  // 旧 schema（单方案对照模型）记录必须被忽略，不得污染统计
  const legacyPath = path.join(devTmpDir, "legacy.jsonl");
  fs.writeFileSync(
    legacyPath,
    `${JSON.stringify({ fingerprint: "old", deviations: [{ turn: 1, kinds: ["missed"] }] })}\n`,
    "utf8"
  );
  const legacyTracker = new DeviationTracker({ filePath: legacyPath });
  assert.strictEqual(legacyTracker.records.length, 0, "无 schema 的旧记录不得进入统计");

  // 落盘为 JSONL 并可重新加载
  const devReload = new DeviationTracker({ filePath: devLogPath });
  assert.strictEqual(devReload.records.length, 2, "偏差记录应以 JSONL 持久化并可重载");
  assert.strictEqual(devReload.getReport().games, 2);

  // 留手胜率必须带样本门槛：两侧各 5 局才给结论。
  // 反例（3 局全输 → 0% vs 0%）在真实数据上出现过，那种数字不能当结论展示。
  assert.strictEqual(hpReport.heldMana.minGamesPerSide, 5, "样本门槛必须是 5 局");
  assert.strictEqual(
    hpReport.heldMana.sampleSufficient,
    false,
    "1 局留手样本远不够，不得声称有结论"
  );
  assert.strictEqual(hpReport.heldMana.gamesWithoutHold, 0);

  const heldSamplePath = path.join(devTmpDir, "held-sample.jsonl");
  const mkHeldRec = (i, withHold, result) =>
    JSON.stringify({
      schema: 2,
      fingerprint: `seed:held-${i}`,
      dateKey: "2026-12-08",
      timestamp: 1796700000000 + i,
      deckName: "样本测试",
      result,
      evaluatedTurns: 5,
      deviatedTurns: 0,
      deviations: [],
      heldManaTurns: withHold
        ? [{ turn: 3, mana: 10, manaLeft: 6, suggested: [], played: [], heroPowerUsed: false }]
        : [],
    });
  const heldLines = [];
  for (let i = 0; i < 5; i++) heldLines.push(mkHeldRec(i, true, "win"));
  for (let i = 5; i < 10; i++) heldLines.push(mkHeldRec(i, false, "loss"));
  fs.writeFileSync(heldSamplePath, `${heldLines.join("\n")}\n`, "utf8");
  const heldSampleReport = new DeviationTracker({ filePath: heldSamplePath }).getReport();
  assert.strictEqual(heldSampleReport.heldMana.gamesWithHold, 5);
  assert.strictEqual(heldSampleReport.heldMana.gamesWithoutHold, 5);
  assert.strictEqual(
    heldSampleReport.heldMana.sampleSufficient,
    true,
    "两侧各 5 局应判定样本足够"
  );
  assert.strictEqual(heldSampleReport.heldMana.winrateWithHold, 100, "5 胜 0 负 → 100%");
  assert.strictEqual(heldSampleReport.heldMana.winrateWithoutHold, 0, "0 胜 5 负 → 0%");
  fs.rmSync(devTmpDir, { recursive: true, force: true });

  // 10C: planTurnPlay 必须回传结构化 plan 供对齐使用
  const planBoard = {
    active: true,
    isMyTurn: true,
    availableMana: 4,
    friendlyHero: makeHero(64, 30, 0, 0),
    opponentHero: makeHero(66, 30, 0, 0),
    friendlyHeroPower: { id: 69, cardId: "HERO_08bp", cost: 2, exhausted: true },
    friendlyMinions: [],
    opponentMinions: [],
    friendlyHand: [{ id: 401, cardId: "CORE_CS2_029", cost: 4, cardType: "SPELL" }],
    handCount: 1,
  };
  const planTactical = evaluateBoard(planBoard, { cardIdIndex: offlineCardIdx });
  const structuredPlan = planTactical.playSuggestion.plan;
  assert.ok(Array.isArray(structuredPlan.plays), "playSuggestion.plan.plays 必须是数组");
  assert.strictEqual(structuredPlan.plays[0].cardId, "CORE_CS2_029");
  assert.strictEqual(structuredPlan.plays[0].cost, 4);
  assert.strictEqual(structuredPlan.useCoin, false);
  assert.ok(Array.isArray(structuredPlan.tradeSteps));
  assert.ok(
    planTactical.playSuggestion.summary && planTactical.playSuggestion.steps.length > 0,
    "结构化 plan 不能破坏原有 summary/steps 文案输出"
  );
  console.log("  [PASS] 出牌事件过滤 + 四类偏差 + 留手风格标记 + 召唤失调豁免 + 漏斩杀 + JSONL 持久化 + 结构化 plan");

  // 11: 本地兄弟仓库数据源（双源自动选新 + 抓取完自动刷新）
  await testLocalDataSource();
  testAoeSpec();

  console.log("\n=== ALL REPLAY TESTS PASSED ===");
}

async function testLocalDataSource() {
  console.log("\n=== 11. 本地兄弟仓库数据源断言 ===");

  // 11A: 解析 window.FIRESTONE_MULLIGAN_DATA —— 必须能扛住卡牌文本里的花括号与转义引号
  const tricky = {
    数据更新时间: "2026-12-04T02:59:59.000Z",
    自动同步时间: "2026-12-04T12:57:04.902Z",
    总对局样本: 1395246,
    卡组列表: [
      {
        卡组代码: "AAA",
        卡组原型: "大厨德",
        卡组原型英文: "chef-druid",
        先后手留牌: { 先手: [{ 牌: "石头护手", 影响: "+3.0" }], 后手: [] },
        备注: "描述里带 {花括号} 和 \"引号\" 也不能截断",
      },
    ],
  };
  const jsText = `window.FIRESTONE_MULLIGAN_DATA = ${JSON.stringify(tricky)};`;
  const parsed = parseMulliganDataJs(jsText);
  assert.strictEqual(parsed["卡组列表"][0]["卡组原型"], "大厨德");
  assert.strictEqual(parsed["卡组列表"].length, 1, "字符串内的花括号不得提前结束解析");
  assert.throws(() => parseMulliganDataJs("var x = 1;"), /missing FIRESTONE_MULLIGAN_DATA/);

  // 11B: 时间比较 —— 新旧/相等/不可解析
  assert.ok(compareTimestamps("2026-12-08T00:00:00.000Z", "2026-12-04T00:00:00.000Z") > 0);
  assert.ok(compareTimestamps("2026-12-04T00:00:00.000Z", "2026-12-08T00:00:00.000Z") < 0);
  assert.strictEqual(compareTimestamps("2026-12-08T00:00:00.000Z", "2026-12-08T00:00:00.000Z"), 0);
  assert.ok(compareTimestamps("2026-12-08T00:00:00.000Z", null) > 0, "可解析时间应胜过缺失时间");
  assert.ok(compareTimestamps(null, "2026-12-08T00:00:00.000Z") < 0);

  // 11C: 目录探测与读取（临时目录，绝不碰真实兄弟仓库）
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hs-local-src-"));
  const outDir = path.join(tmpRoot, "deploy", "output");
  fs.mkdirSync(outDir, { recursive: true });
  const payloadPath = path.join(outDir, "mulligan_data.js");
  fs.writeFileSync(payloadPath, jsText, "utf8");

  const found = resolveLocalPayload([path.join(tmpRoot, "deploy", "output")]);
  assert.ok(found && found.filePath === payloadPath, "应能在 deploy/output 下找到 mulligan_data.js");
  // 指向 deploy 而不是 deploy/output 时也要能命中
  const foundParent = resolveLocalPayload([path.join(tmpRoot, "deploy")]);
  assert.ok(foundParent && foundParent.filePath === payloadPath, "指向 deploy 目录时应自动下探 output");

  const localRead = readLocalPayload([path.join(tmpRoot, "deploy", "output")]);
  assert.strictEqual(localRead.deckCount, 1);
  assert.strictEqual(localRead.dataUpdatedAt, "2026-12-04T02:59:59.000Z");
  assert.ok(readLocalPayload([path.join(tmpRoot, "nope")]) === null, "目录不存在时必须返回 null 而不是抛错");

  // 文件损坏 → 返回 null（回退远端），不得中断启动
  const brokenDir = path.join(tmpRoot, "broken");
  fs.mkdirSync(brokenDir, { recursive: true });
  fs.writeFileSync(path.join(brokenDir, "mulligan_data.js"), "window.FIRESTONE_MULLIGAN_DATA = {坏掉的};", "utf8");
  assert.strictEqual(readLocalPayload([brokenDir]), null, "损坏的本地文件必须静默降级");

  // 11D: 双源选新 —— 本地旧 / 远端新 → 选远端
  const mkRemoteFetch = (payload, { fail = false } = {}) => async (url) => {
    if (fail) throw new Error("network down");
    const body = `window.FIRESTONE_MULLIGAN_DATA = ${JSON.stringify(payload)};`;
    return {
      ok: true,
      status: 200,
      text: async () => body,
      headers: { get: () => null },
      __url: url,
    };
  };
  const remoteNewer = {
    数据更新时间: "2026-12-08T02:59:59.000Z",
    自动同步时间: "2026-12-08T10:00:00.000Z",
    总对局样本: 999,
    卡组列表: [{ 卡组代码: "REMOTE", 卡组原型英文: "remote-arch" }],
  };
  const clientRemoteWins = new DataClient({
    origin: "https://example.invalid",
    cacheDir: null,
    fetchImpl: mkRemoteFetch(remoteNewer),
    localSourceDirs: [outDir],
  });
  const rRemote = await clientRemoteWins.loadIndex({ force: true });
  assert.strictEqual(rRemote.source, "remote", "本地较旧时必须选远端");
  assert.strictEqual(rRemote.deckCount, 1);
  assert.strictEqual(clientRemoteWins.decks[0]["卡组代码"], "REMOTE");

  // 11E: 本地新 / 远端旧 → 选本地，且分片全部标记已加载（省掉所有 arch 请求）
  const remoteOlder = { ...remoteNewer, 数据更新时间: "2026-01-01T00:00:00.000Z" };
  const requested = [];
  const clientLocalWins = new DataClient({
    origin: "https://example.invalid",
    cacheDir: null,
    fetchImpl: async (url) => {
      requested.push(url);
      return mkRemoteFetch(remoteOlder)(url);
    },
    localSourceDirs: [outDir],
  });
  const rLocal = await clientLocalWins.loadIndex({ force: true });
  assert.strictEqual(rLocal.source, "local", "本地较新时必须选本地");
  assert.strictEqual(rLocal.deckCount, 1);
  assert.strictEqual(rLocal.localFile, payloadPath);
  assert.ok(clientLocalWins.loadedShards.has("chef-druid"), "本地 payload 自带留牌明细，分片应标记为已加载");

  // 本地胜出后，取卡组详情不得再发任何分片请求
  const requestsBefore = requested.length;
  const fullDeck = await clientLocalWins.getDeckFull("AAA");
  assert.ok(fullDeck && fullDeck["先后手留牌"], "本地 payload 应直接提供留牌明细");
  assert.strictEqual(
    requested.length,
    requestsBefore,
    "本地命中后不得再请求 arch 分片"
  );
  assert.ok(
    requested.every((u) => u.includes("mulligan_index.js")),
    "本地命中时只允许请求一次 index（用于比新旧）"
  );

  // 11F: 远端失败 → 回退本地
  const clientOffline = new DataClient({
    origin: "https://example.invalid",
    cacheDir: null,
    retries: 0,
    fetchImpl: mkRemoteFetch(null, { fail: true }),
    localSourceDirs: [outDir],
  });
  const rOffline = await clientOffline.loadIndex({ force: true });
  assert.strictEqual(rOffline.source, "local", "远端不可用时必须回退本地");
  assert.ok(rOffline.remoteError && rOffline.remoteError.includes("network down"));

  // 11G: 无本地源 → 行为与改动前一致（纯远端）
  const clientNoLocal = new DataClient({
    origin: "https://example.invalid",
    cacheDir: null,
    fetchImpl: mkRemoteFetch(remoteNewer),
    localSourceDirs: [],
  });
  const rNoLocal = await clientNoLocal.loadIndex({ force: true });
  assert.strictEqual(rNoLocal.source, "remote");
  assert.strictEqual(rNoLocal.localFile, null);
  assert.strictEqual(rNoLocal.localError, null, "未配置本地源时不应报告 localError");

  // 11G2: 本地源诊断 —— 「文件不存在」和「文件存在但解析失败」必须给出不同错误码。
  // 两者都回退远端，但修法完全不同：前者是抓取脚本没跑，后者是抓取结果坏了。
  const clientBrokenLocal = new DataClient({
    origin: "https://example.invalid",
    cacheDir: null,
    fetchImpl: mkRemoteFetch(remoteNewer),
    localSourceDirs: [brokenDir],
  });
  const rBrokenLocal = await clientBrokenLocal.loadIndex({ force: true });
  assert.strictEqual(rBrokenLocal.source, "remote", "本地损坏时必须降级到远端");
  assert.strictEqual(
    rBrokenLocal.localError,
    "local_payload_invalid",
    "文件在但解析失败，必须报 invalid 而不是 not_found"
  );

  const clientMissingLocal = new DataClient({
    origin: "https://example.invalid",
    cacheDir: null,
    fetchImpl: mkRemoteFetch(remoteNewer),
    localSourceDirs: [path.join(tmpRoot, "nope")],
  });
  const rMissingLocal = await clientMissingLocal.loadIndex({ force: true });
  assert.strictEqual(rMissingLocal.source, "remote");
  assert.strictEqual(
    rMissingLocal.localError,
    "local_payload_not_found",
    "目录不存在必须报 not_found"
  );

  // 11H: 抓取完自动刷新 —— mtime/size 签名必须能反映文件变化
  const sigBefore = statLocalPayload([outDir]).signature;
  const rewritten = { ...tricky, 数据更新时间: "2026-12-09T00:00:00.000Z", 总对局样本: 1 };
  fs.writeFileSync(
    payloadPath,
    `window.FIRESTONE_MULLIGAN_DATA = ${JSON.stringify(rewritten)};`,
    "utf8"
  );
  // 保证 mtime 真的变化（部分文件系统时间粒度较粗）
  const now = new Date();
  fs.utimesSync(payloadPath, now, new Date(now.getTime() + 2000));
  const sigAfter = statLocalPayload([outDir]).signature;
  assert.notStrictEqual(sigBefore, sigAfter, "文件重写后签名必须变化，否则监听不会触发刷新");

  const reread = readLocalPayload([outDir]);
  assert.strictEqual(reread.dataUpdatedAt, "2026-12-09T00:00:00.000Z", "重读应拿到新内容");
  assert.strictEqual(clientLocalWins.peekLocalSignature(), sigAfter, "peekLocalSignature 应与探测结果一致");

  fs.rmSync(tmpRoot, { recursive: true, force: true });

  console.log(
    "  [PASS] 本地 payload 解析（含花括号/转义） + 时间比较 + 目录探测 + 损坏降级 + 双源选新（本地新/远端新/远端失败） + 本地命中零分片请求 + mtime 签名变更 + 本地源错误码区分（invalid/not_found）"
  );
}

function testAoeSpec() {
  console.log("\n=== 12. AOE 规格表（生成器规则 + 生成数据）断言 ===");

  const { classifyClause, classifyCard } = require("./gen-aoe-spec");
  const { getAoeSpec, isAoeCard, describeAoe, CARD_COUNT } = require("../src/core/aoeSpec");

  // 12A: 生成结果不得退化 —— 生成器改坏时会产出空表或极少条目
  assert.ok(CARD_COUNT >= 300, `AOE 规格表条目过少（${CARD_COUNT}），生成器可能已损坏`);

  // 12B: 已知群体解牌必须命中，且范围/类型/伤害正确
  const cases = [
    ["CS2_032", "enemy_minions", "damage", 5, "烈焰风暴"],
    ["CS2_028", "enemy_minions", "damage", 2, "暴风雪"],
    ["CS2_093", "enemy_minions", "damage", 2, "奉献"],
    ["EX1_259", "enemy_minions", "damage", 3, "闪电风暴"],
    ["BOT_104", "all_minions", "damage", 5, "掷弹机器人（随机分配到所有非机械随从）"],
    ["EX1_407", "all_minions", "destroy", null, "绝命乱斗"],
    ["EX1_312", "all_minions", "destroy", null, "扭曲虚空"],
    ["BT_117", "all_minions", "damage", 1, "剑刃风暴"],
    ["AV_218", "all_minions", "variable", null, "群体变形"],
    ["NEW1_004", "all_minions", "variable", null, "消失"],
  ];
  for (const [id, scope, kind, damage, label] of cases) {
    const spec = getAoeSpec(id);
    assert.ok(spec, `${label}（${id}）应被识别为群体效果`);
    assert.strictEqual(spec.scope, scope, `${label} 的范围应为 ${scope}`);
    assert.strictEqual(spec.kind, kind, `${label} 的类型应为 ${kind}`);
    assert.strictEqual(spec.damage, damage, `${label} 的伤害应为 ${damage}`);
  }

  // 12C: 单体解牌绝不能进表 —— 这是上一版硬编码表之外的唯一新增风险
  for (const [id, label] of [
    ["CS2_029", "火球术"],
    ["CS2_024", "寒冰箭"],
    ["EX1_246", "妖术"],
    ["EX1_279", "炎爆术"],
  ]) {
    assert.strictEqual(getAoeSpec(id), null, `${label} 是单体，不得进群体规格表`);
    assert.strictEqual(isAoeCard(id), false);
  }

  // 12D: 版本变体（VAN_/CORE_）必须一并覆盖，否则实际对局会漏
  assert.ok(getAoeSpec("VAN_CS2_032"), "VAN_ 变体缺失");
  assert.ok(getAoeSpec("CORE_CS2_032"), "CORE_ 变体缺失");

  // 12E: 界面标签
  assert.strictEqual(describeAoe(getAoeSpec("CS2_032")), "群体 5伤");
  assert.strictEqual(describeAoe(getAoeSpec("EX1_407")), "全场 消灭");
  assert.strictEqual(describeAoe(null), "");

  // 12F: 分类规则反例 —— 用的都是真实卡牌文本，判错就会在牌桌上给错提醒
  assert.strictEqual(
    classifyClause("战吼：消灭所有其他友方随从"),
    null,
    "打自己人的群体效果不是对手威胁"
  );
  assert.strictEqual(
    classifyClause("随机对一个敌方随从造成$2点伤害"),
    null,
    "「随机对一个」是单体，不是 AOE"
  );
  assert.strictEqual(
    classifyClause("随机对两个敌方随从造成$2点伤害").scope,
    "random_enemy_minions",
    "「随机对两个」才是 AOE"
  );
  assert.strictEqual(
    classifyClause("随机将你的所有随从变形成为传说随从"),
    null,
    "变形自己的随从不是威胁"
  );
  const randomSplit = classifyClause("造成5点伤害，随机分配到所有敌人身上");
  assert.strictEqual(randomSplit.scope, "enemy_minions");
  assert.strictEqual(randomSplit.damage, 5);
  assert.strictEqual(
    classifyCard({ id: "T1", name: "测试", text: "对所有随从造成$3点伤害。", type: "SPELL", cost: 4 })
      .scope,
    "all_minions"
  );

  // 12G: 三类「非清除型」群体效果 —— 改属性 / 链式扩散 / 复制对撞
  //      它们都不是「对所有随从造成 N 点伤害」，旧规则全漏；判错会给错提醒
  for (const [id, scope, kind, label, tag] of [
    ["BOT_234", "all_minions", "stat", "全场 改属性", "萎缩射线（全场攻防变为1）"],
    ["EX1_619", "all_minions", "stat", "全场 改属性", "生而平等（全场生命值变为1）"],
    ["DRG_095", "enemy_minions", "stat", "群体 改属性", "维拉努斯（敌方生命值变为1）"],
    ["MIS_027", "chain", "variable", "链式 变量", "多米诺效应（沿场面左右扩散）"],
    ["BT_198", "enemy_minions", "copy", "群体 复制对撞", "灵魂之镜（复制敌方随从互撞）"],
  ]) {
    const spec = getAoeSpec(id);
    assert.ok(spec, `${tag}（${id}）应被识别为群体效果`);
    assert.strictEqual(spec.scope, scope, `${tag} 的范围应为 ${scope}`);
    assert.strictEqual(spec.kind, kind, `${tag} 的类型应为 ${kind}`);
    assert.strictEqual(describeAoe(spec), label, `${tag} 的标签应为「${label}」`);
  }

  // 12H: 非清除型群体的反例 —— 这些牌都不是「一次打到对面一片随从」，
  //      进表就会在牌桌上多一条假提醒。全部取自真实卡牌文本。
  for (const [id, label, why] of [
    ["AT_016", "迷乱", "攻防互换不是清除，不改变随从存活结论"],
    ["BOT_517", "引力翻转", "单体互换"],
    ["CFM_063", "化学怪人", "单体互换"],
    ["AV_256", "反射工程师", "打的是手牌不是场面"],
    ["DMF_534", "混乱套牌", "打的是牌库不是场面"],
    ["UNG_015", "守日者塔林姆", "「变为3」是增益，不是威胁"],
  ]) {
    assert.strictEqual(getAoeSpec(id), null, `${label}（${id}）不该进表：${why}`);
  }

  // 12I: 同一张牌多个分句命中时，威胁大的那个胜出
  //      巴罗夫领主 = 生命值变为1（stat）+ 对所有随从1伤（damage），必须报后者
  const barov = getAoeSpec("SCH_526");
  assert.ok(barov, "巴罗夫领主应被识别为群体效果");
  assert.strictEqual(barov.kind, "damage", "巴罗夫领主应报伤害而不是改属性");
  assert.strictEqual(describeAoe(barov), "全场 1伤");

  console.log(
    "  [PASS] AOE 规格表（10 类群体命中 + 5 类非清除型 + 4 类单体排除 + 6 类反例 + 版本变体 + 标签）"
  );
}

async function runStream(variant = "coin") {
  const filename =
    variant === "first" ? "sample_first_mulligan.log" : "sample_coin_mulligan.log";
  const srcPath = path.join(FIXTURES_DIR, filename);
  const lines = fs.readFileSync(srcPath, "utf8").split(/\r?\n/).filter(Boolean);

  const tmpPath = path.join(os.tmpdir(), "hs-mulligan-replay-Power.log");
  fs.writeFileSync(tmpPath, "", "utf8");

  console.log(`[REPLAY STREAM] 目标模拟日志: ${tmpPath}`);
  console.log(`[REPLAY STREAM] 请在另一个终端运行以下命令连接实时悬浮窗：`);
  console.log(`  npx electron . --watch-file "${tmpPath}"\n`);
  console.log("3 秒后开始逐行写入（创建对局 -> 弹出选牌 -> 停留 6 秒 -> 确认换牌自动收起）...");

  await new Promise((r) => setTimeout(r, 3000));

  for (const line of lines) {
    if (line.includes("SendChoices")) {
      console.log("  -> 选牌卡片已展示，6 秒后模拟点击「确认换牌」...");
      await new Promise((r) => setTimeout(r, 6000));
    }
    fs.appendFileSync(tmpPath, line + "\r\n", "utf8");
    if (line.includes("CREATE_GAME") || line.includes("ChoiceType=MULLIGAN") || line.includes("SendChoices")) {
      console.log(`  [WRITE] ${line.slice(0, 96)}`);
    }
    await new Promise((r) => setTimeout(r, 60));
  }

  console.log("[REPLAY STREAM] 回放写入完成。");
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--stream")) {
    const variant = args.includes("first") ? "first" : "coin";
    await runStream(variant);
    return;
  }
  await runTests();
}

main().catch((err) => {
  console.error("[REPLAY FAIL]", err && err.stack ? err.stack : err);
  process.exit(1);
});
