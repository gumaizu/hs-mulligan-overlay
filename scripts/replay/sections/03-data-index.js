"use strict";

const H = require("../helpers");
const { DataClient, OFFLINE_DBF_MAP, OFFLINE_SAMPLE_DECK, PowerLogParser, assert, buildCardIdIndex, evaluateMulligan, fs, os, parseArchShardJs, parseMulliganIndexJs, path, seOfImpact } = H;

module.exports = async function (ctx) {
  const { firstStart, coinStart, realStarts } = ctx;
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

  Object.assign(ctx, { offlineCardIdx, deckToUse, liveEval });
};
