"use strict";

const { assert, fs, os, path } = require("../helpers");
const { parseMetaFeed } = require("../../../src/core/metaFeedClient");
const {
  MAX_GUIDE_FIELD_CHARS,
  MAX_OUTPUT_BYTES,
  extractWinningGamesFromLog,
  aggregateCombatInsights,
  hasBannedGuideText,
  parseAndValidateGuide,
  generateDeckGuide,
  buildCombatInsightsPayload,
} = require("../../../src/core/combatInsights");
const { parseArgs, exportCombatInsights } = require("../../export-combat-insights");

const SAMPLE_FEED = {
  updatedAt: "2026-12-15T05:59:55.000Z",
  decks: {
    "yogg-warrior": {
      name: "尤格战",
      hero: "战士",
      winRate: 56.54,
      games: 62016,
      mullKeep: [
        { name: "石头护手", gain: 4.94 },
        { name: "起源熔炉", gain: 4.19 },
        { name: "火炮长", gain: 3.59 },
        { name: "钩手拖曳", gain: 2.74 },
      ],
      mullDrop: [
        { name: "突牙", gain: -11.3 },
        { name: "破链灾星霍格", gain: -10.7 },
      ],
      favored: [{ hero: "猎人", winRate: 71.52 }],
      unfavored: { hero: "牧师", winRate: 50.84 },
    },
  },
};

const CARD_ID_INDEX = new Map([
  ["BE_558", { cardId: "BE_558", name: "石头护手" }],
  ["BE_561", { cardId: "BE_561", name: "起源熔炉" }],
  ["BE_572", { cardId: "BE_572", name: "火炮长" }],
  ["BE_573", { cardId: "BE_573", name: "钩手拖曳" }],
  ["BE_900", { cardId: "BE_900", name: "突牙" }],
  ["BE_901", { cardId: "BE_901", name: "破链灾星霍格" }],
  ["DERIVED_1", { cardId: "DERIVED_1", name: "衍生杂牌" }],
]);

function buildGameBlock({
  seed = 1001,
  result = "WON",
  complete = true,
  plays = [],
  includeCreated = false,
}) {
  const lines = [
    "D 11:40:00.0000000 GameState.DebugPrintPower() - CREATE_GAME",
    "D 11:40:00.0000000 GameState.DebugPrintPower() -     GameEntity EntityID=1",
    `D 11:40:00.0000000 GameState.DebugPrintPower() -         tag=GAME_SEED value=${seed}`,
    "D 11:40:00.0000000 GameState.DebugPrintPower() -     Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]",
    "D 11:40:00.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=1",
    "D 11:40:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=64",
    "D 11:40:00.0000000 GameState.DebugPrintPower() -         tag=FIRST_PLAYER value=1",
    "D 11:40:00.0000000 GameState.DebugPrintPower() -     Player EntityID=3 PlayerID=2 GameAccountId=[hi=2 lo=2]",
    "D 11:40:00.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2",
    "D 11:40:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=66",
    "D 11:40:00.0000000 GameState.DebugPrintGame() - PlayerID=1, PlayerName=LocalHero#5123",
    "D 11:40:00.0000000 GameState.DebugPrintGame() - PlayerID=2, PlayerName=OppHero#9988",
    "D 11:40:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=64 CardID=HERO_01",
    "D 11:40:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 11:40:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO",
    "D 11:40:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 11:40:00.0000000 GameState.DebugPrintPower() -     tag=CLASS value=WARRIOR",
    "D 11:40:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=66 CardID=HERO_05",
    "D 11:40:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
    "D 11:40:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO",
    "D 11:40:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
    "D 11:40:00.0000000 GameState.DebugPrintPower() -     tag=CLASS value=HUNTER",
  ];
  const cardEntities = plays.map((p, idx) => ({ eid: 100 + idx, ...p }));
  for (const ce of cardEntities) {
    lines.push(
      `D 11:40:00.0100000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=${ce.eid} CardID=`,
      "D 11:40:00.0100000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
      "D 11:40:00.0100000 GameState.DebugPrintPower() -     tag=ZONE value=DECK"
    );
  }
  lines.push(
    "D 11:40:00.0500000 GameState.DebugPrintPower() - TAG_CHANGE Entity=GameEntity tag=STEP value=BEGIN_MULLIGAN",
    "D 11:40:00.0600000 GameState.DebugPrintEntityChoices() - id=1 Player=LocalHero#5123 TaskList=1 ChoiceType=MULLIGAN CountMin=0 CountMax=3",
    "D 11:40:00.0601000 GameState.DebugPrintEntityChoices() -   Source=[entityName=LocalHero#5123 id=2 zone=PLAY zonePos=0 cardId= player=1]",
    "D 11:40:00.0602000 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=石头护手 id=14 zone=HAND zonePos=1 cardId=BE_558 player=1]",
    "D 11:40:00.0700000 GameState.SendChoices() - id=1 ChoiceType=MULLIGAN",
    "D 11:40:00.1000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_READY",
    // 硬币：即使由我方打出也必须被过滤
    "D 11:40:00.2000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=68 CardID=GAME_005",
    "D 11:40:00.2000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
    "D 11:40:00.2000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=SPELL",
    "D 11:40:00.2000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
    "D 11:40:01.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=1",
    "D 11:40:01.1000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=68 tag=ZONE value=PLAY"
  );

  let lastTurn = 1;
  if (includeCreated) {
    lines.push(
      "D 11:40:01.2000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=99 CardID=DERIVED_1",
      "D 11:40:01.2000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
      "D 11:40:01.2000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=SPELL",
      "D 11:40:01.2000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
      "D 11:40:01.2000000 GameState.DebugPrintPower() -     tag=CREATOR value=64",
      "D 11:40:01.3000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=99 tag=ZONE value=PLAY"
    );
  }

  for (const ce of cardEntities) {
    const rawTurn = ce.displayTurn * 2 - 1;
    if (rawTurn !== lastTurn) {
      lastTurn = rawTurn;
      lines.push(`D 11:40:02.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=${rawTurn}`);
    }
    lines.push(
      `D 11:40:02.1000000 GameState.DebugPrintPower() -     SHOW_ENTITY - Updating Entity=${ce.eid} CardID=${ce.cardId}`,
      "D 11:40:02.1000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=1",
      "D 11:40:02.1000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=MINION",
      "D 11:40:02.1000000 GameState.DebugPrintPower() -         tag=ZONE value=HAND",
      `D 11:40:02.2000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=${ce.eid} tag=ZONE value=PLAY`
    );
  }

  if (complete) {
    lines.push(
      `D 11:40:09.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=LocalHero#5123 tag=PLAYSTATE value=${result}`,
      "D 11:40:09.1000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STATE value=COMPLETE"
    );
  }
  return lines.join("\n");
}

module.exports = async function testCombatInsights() {
  console.log("\n=== 64. combat-insights 胜局聚合 / 黑话校验 / 导出脚本断言 ===");

  // 1) 胜局提取：过滤败局、未完成局、幸运币与衍生牌
  const multiGameLog = [
    buildGameBlock({
      seed: 1001,
      result: "WON",
      complete: true,
      includeCreated: true,
      plays: [
        { displayTurn: 1, cardId: "BE_558" }, // 石头护手 T1
        { displayTurn: 3, cardId: "BE_561" }, // 起源熔炉 T3
        { displayTurn: 3, cardId: "BE_558" }, // 石头护手 T3 -> 连招 起源熔炉->石头护手
        { displayTurn: 5, cardId: "BE_572" }, // 火炮长 T5
        { displayTurn: 5, cardId: "BE_572" }, // 同卡重复连打 -> 不得计入 combos
      ],
    }),
    buildGameBlock({
      seed: 1002,
      result: "WON",
      complete: true,
      plays: [
        { displayTurn: 2, cardId: "BE_558" }, // 石头护手 T2
        { displayTurn: 3, cardId: "BE_561" }, // 起源熔炉 T3
        { displayTurn: 3, cardId: "BE_558" }, // 石头护手 T3 -> 连招 起源熔炉->石头护手
        { displayTurn: 4, cardId: "BE_573" }, // 钩手拖曳 T4
      ],
    }),
    buildGameBlock({
      seed: 1003,
      result: "LOST",
      complete: true,
      plays: [{ displayTurn: 9, cardId: "BE_900" }],
    }),
    buildGameBlock({
      seed: 1004,
      result: "WON",
      complete: false,
      plays: [{ displayTurn: 8, cardId: "BE_901" }],
    }),
  ].join("\n");

  const wins = extractWinningGamesFromLog(multiGameLog, { cardIdIndex: CARD_ID_INDEX });
  assert(wins.length === 2, `应仅提取 2 场完整胜局，实际 ${wins.length}`);
  const allPlayedNames = wins.flatMap((w) => w.plays.map((p) => p.name));
  assert(!allPlayedNames.includes("衍生杂牌"), "衍生牌不得进入胜局统计");
  assert(!allPlayedNames.includes("幸运币"), "幸运币不得进入胜局统计");
  assert(!allPlayedNames.includes("突牙") && !allPlayedNames.includes("破链灾星霍格"), "败局与未完成局不得进入统计");

  // 2) 原型归因 + avgPlayTurn + combos Top 3
  const feed = parseMetaFeed(SAMPLE_FEED);
  const insights = aggregateCombatInsights(wins, feed);
  const yogg = insights["yogg-warrior"];
  assert(yogg, "胜局应通过 metaFeedClient 归因到 yogg-warrior");
  assert(yogg.avgPlayTurn["石头护手"] === 2.3, `石头护手平均回合应为 2.3，实际 ${yogg.avgPlayTurn["石头护手"]}`);
  assert(yogg.avgPlayTurn["起源熔炉"] === 3, `起源熔炉平均回合应为 3，实际 ${yogg.avgPlayTurn["起源熔炉"]}`);
  assert(yogg.avgPlayTurn["钩手拖曳"] === 4 && yogg.avgPlayTurn["火炮长"] === 5, "中后期卡平均回合应正确保留");
  assert(yogg.combos.length >= 1 && yogg.combos.length <= 3, "combos 应取前 3 组");
  assert(
    yogg.combos[0].cards[0] === "起源熔炉" && yogg.combos[0].cards[1] === "石头护手" && yogg.combos[0].count === 2,
    `最高频连招应为 起源熔炉->石头护手(2次)，实际 ${JSON.stringify(yogg.combos[0])}`
  );
  assert(!yogg.combos.some((c) => c.cards[0] === c.cards[1]), "combos 不得包含同卡重复");

  // 3) 黑话过滤、字数裁剪与自动重试（--with-guide 核心逻辑）
  {
    assert(hasBannedGuideText("留石头护手提升4.9pp胜率"), "pp 必须拦截");
    assert(hasBannedGuideText("标准误较大慎留，SE偏高"), "SE 与标准误必须拦截");
    assert(hasBannedGuideText("增益 Δ+3%"), "Δ 必须拦截");
    assert(hasBannedGuideText("有效解决前期场面"), "禁用书面套话必须拦截");

    const badCheck = parseAndValidateGuide('{"early":"留1费压+4.2pp","late":"拍终端","trap":"别留高费"}');
    assert(!badCheck.ok, "含黑话的 JSON 必须校验失败");

    let calls = 0;
    const guide = await generateDeckGuide(feed.decks[0], yogg, {
      requestText: async (prompt) => {
        calls += 1;
        if (calls === 1) {
          return '{"early":"1费留石头护手稳住+4pp","late":"中期拍大怪","trap":"别留突牙"}';
        }
        assert(prompt.includes("【上次不合格】"), "重试 Prompt 应带不合格原因");
        return JSON.stringify({
          early: "1到3费抢节奏站场，优先留石头护手和起源熔炉稳住前期血线不崩盘",
          late: "五费后靠高威胁生物与解场牌连续施压，逼对手交完解牌直接抢死",
          trap: "后手别贪高费大哥，起手卡手容易前三回合空过被快攻抢死",
        });
      },
    });
    assert(calls === 2 && guide, "首次含黑话应触发重试并在第二次通过");
    assert(
      guide.early.length <= MAX_GUIDE_FIELD_CHARS &&
        guide.late.length <= MAX_GUIDE_FIELD_CHARS &&
        guide.trap.length <= MAX_GUIDE_FIELD_CHARS,
      "guide 三字段均必须 <= 35 字"
    );

    const dropped = await generateDeckGuide(feed.decks[0], yogg, {
      requestText: async () => '{"early":"加3.2pp","late":"SE很低","trap":"看Δ"}',
    });
    assert(dropped === null, "重试仍含黑话必须整条剔除返回 null");
  }

  // 4) 产物体积预算门禁 (< 20,000 B) 与端到端 CLI 导出（临时目录，绝不碰真实目录/兄弟仓库）
  {
    const hugeInsights = {};
    for (let i = 0; i < 60; i++) {
      const avgPlayTurn = {};
      for (let j = 0; j < 25; j++) {
        avgPlayTurn[`超长测试卡牌名称_${i}_${j}`] = 1.5 + (j % 7);
      }
      hugeInsights[`deck-${i}`] = {
        avgPlayTurn,
        combos: [{ cards: [`牌A_${i}`, `牌B_${i}`], count: 3 }],
      };
    }
    const capped = buildCombatInsightsPayload({ insights: hugeInsights });
    const cappedBytes = Buffer.byteLength(JSON.stringify(capped), "utf8");
    assert(cappedBytes <= MAX_OUTPUT_BYTES && cappedBytes < 20000, `产物体积超标: ${cappedBytes} B`);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-combat-insights-"));
    try {
      const logPath = path.join(tmpDir, "Power.log");
      const cachePath = path.join(tmpDir, "meta-feed-cache.json");
      const outPath = path.join(tmpDir, "combat-insights.json");
      fs.writeFileSync(logPath, multiGameLog, "utf8");
      fs.writeFileSync(cachePath, JSON.stringify(SAMPLE_FEED), "utf8");

      const parsedCli = parseArgs(["node", "export-combat-insights.js", "--with-guide", "--out", outPath, logPath]);
      assert(parsedCli.withGuide === true && parsedCli.outPath === path.resolve(outPath), "CLI 参数解析应正确");

      const exported = await exportCombatInsights({
        outPath,
        metaCache: cachePath,
        logTargets: [logPath],
        cardIdIndex: CARD_ID_INDEX,
        withGuide: true,
        requestText: async () => '{"early":"前期稳扎稳打抢节奏","late":"中期连续铺场压死对面","trap":"起手别留高费终端"}',
      });
      assert(fs.existsSync(outPath), "导出文件应落盘");
      assert(exported.bytes < 20000 && exported.winningGames === 2, "导出体积与胜局计数应正确");
      const json = JSON.parse(fs.readFileSync(outPath, "utf8"));
      assert(
        typeof json.updatedAt === "string" &&
          typeof json.source === "string" &&
          json.insights &&
          json.insights["yogg-warrior"] &&
          json.insights["yogg-warrior"].avgPlayTurn["石头护手"] === 2.3 &&
          json.insights["yogg-warrior"].guide &&
          json.insights["yogg-warrior"].guide.early === "前期稳扎稳打抢节奏",
        "输出 JSON 结构应完整符合契约"
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  console.log("  [PASS] 胜局过滤 / 杂牌剔除 / 平均回合与连招 / 黑话拦截重试 / <20KB 导出结构");
};
