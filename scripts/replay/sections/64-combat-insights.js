"use strict";

const { assert, fs, os, path } = require("../helpers");
const { parseMetaFeed } = require("../../../src/core/metaFeedClient");
const {
  MAX_GUIDE_FIELD_CHARS,
  MAX_OUTPUT_BYTES,
  buildCardNameIndex,
  extractWinningGamesFromLog,
  aggregateCombatInsights,
  hasBannedGuideText,
  buildDeckGuidePrompt,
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
  ["BE_558", { cardId: "BE_558", name: "石头护手", cost: 1, type: "S" }],
  ["BE_561", { cardId: "BE_561", name: "起源熔炉", cost: 3, type: "S" }],
  ["BE_572", { cardId: "BE_572", name: "火炮长", cost: 5, type: "M" }],
  ["BE_573", { cardId: "BE_573", name: "钩手拖曳", cost: 4, type: "M" }],
  ["BE_900", { cardId: "BE_900", name: "突牙", cost: 6, type: "M" }],
  ["BE_901", { cardId: "BE_901", name: "破链灾星霍格", cost: 7, type: "M" }],
  ["DERIVED_1", { cardId: "DERIVED_1", name: "衍生杂牌" }],
]);

function buildGameBlock({ seed = 1001, result = "WON", complete = true, plays = [], includeCreated = false }) {
  const P = "D 11:40:00.0000000 GameState.DebugPrintPower() - ";
  const lines = [
    `${P}CREATE_GAME`,
    `${P}    GameEntity EntityID=1`,
    `${P}        tag=GAME_SEED value=${seed}`,
    `${P}    Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]`,
    `${P}        tag=CONTROLLER value=1`,
    `${P}        tag=HERO_ENTITY value=64`,
    `${P}        tag=FIRST_PLAYER value=1`,
    `${P}    Player EntityID=3 PlayerID=2 GameAccountId=[hi=2 lo=2]`,
    `${P}        tag=CONTROLLER value=2`,
    `${P}        tag=HERO_ENTITY value=66`,
    "D 11:40:00.0000000 GameState.DebugPrintGame() - PlayerID=1, PlayerName=LocalHero#5123",
    "D 11:40:00.0000000 GameState.DebugPrintGame() - PlayerID=2, PlayerName=OppHero#9988",
    `${P}FULL_ENTITY - Creating ID=64 CardID=HERO_01`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=HERO`,
    `${P}    tag=ZONE value=PLAY`,
    `${P}    tag=CLASS value=WARRIOR`,
    `${P}FULL_ENTITY - Creating ID=66 CardID=HERO_05`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}    tag=CARDTYPE value=HERO`,
    `${P}    tag=ZONE value=PLAY`,
    `${P}    tag=CLASS value=HUNTER`,
  ];
  const cardEntities = plays.map((p, idx) => ({ eid: 100 + idx, ...p }));
  for (const ce of cardEntities) {
    lines.push(`${P}FULL_ENTITY - Creating ID=${ce.eid} CardID=`, `${P}    tag=CONTROLLER value=1`, `${P}    tag=ZONE value=DECK`);
  }
  lines.push(
    `${P}TAG_CHANGE Entity=GameEntity tag=STEP value=BEGIN_MULLIGAN`,
    "D 11:40:00.0600000 GameState.DebugPrintEntityChoices() - id=1 Player=LocalHero#5123 TaskList=1 ChoiceType=MULLIGAN CountMin=0 CountMax=3",
    "D 11:40:00.0601000 GameState.DebugPrintEntityChoices() -   Source=[entityName=LocalHero#5123 id=2 zone=PLAY zonePos=0 cardId= player=1]",
    "D 11:40:00.0602000 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=石头护手 id=14 zone=HAND zonePos=1 cardId=BE_558 player=1]",
    "D 11:40:00.0700000 GameState.SendChoices() - id=1 ChoiceType=MULLIGAN",
    `${P}    TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_READY`,
    `${P}FULL_ENTITY - Creating ID=68 CardID=GAME_005`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=SPELL`,
    `${P}    tag=ZONE value=HAND`,
    `${P}    TAG_CHANGE Entity=GameEntity tag=TURN value=1`,
    `${P}    TAG_CHANGE Entity=68 tag=ZONE value=PLAY`
  );
  let lastTurn = 1;
  if (includeCreated) {
    lines.push(
      `${P}FULL_ENTITY - Creating ID=99 CardID=DERIVED_1`,
      `${P}    tag=CONTROLLER value=1`,
      `${P}    tag=CARDTYPE value=SPELL`,
      `${P}    tag=ZONE value=HAND`,
      `${P}    tag=CREATOR value=64`,
      `${P}    TAG_CHANGE Entity=99 tag=ZONE value=PLAY`
    );
  }
  for (const ce of cardEntities) {
    const rawTurn = ce.displayTurn * 2 - 1;
    if (rawTurn !== lastTurn) {
      lastTurn = rawTurn;
      lines.push(`${P}    TAG_CHANGE Entity=GameEntity tag=TURN value=${rawTurn}`);
    }
    lines.push(
      `${P}    SHOW_ENTITY - Updating Entity=${ce.eid} CardID=${ce.cardId}`,
      `${P}        tag=CONTROLLER value=1`,
      `${P}        tag=CARDTYPE value=MINION`,
      `${P}        tag=ZONE value=HAND`,
      `${P}    TAG_CHANGE Entity=${ce.eid} tag=ZONE value=PLAY`
    );
  }
  if (complete) {
    lines.push(`${P}    TAG_CHANGE Entity=LocalHero#5123 tag=PLAYSTATE value=${result}`, `${P}    TAG_CHANGE Entity=GameEntity tag=STATE value=COMPLETE`);
  }
  return lines.join("\n");
}

module.exports = async function testCombatInsights() {
  console.log("\n=== 64. combat-insights 胜局聚合 / 机制上下文 / 反套话校验 ===");

  // 1) 胜局提取：过滤败局、未完成局、幸运币与衍生牌
  const multiGameLog = [
    buildGameBlock({
      seed: 1001,
      result: "WON",
      complete: true,
      includeCreated: true,
      plays: [
        { displayTurn: 1, cardId: "BE_558" },
        { displayTurn: 3, cardId: "BE_561" },
        { displayTurn: 3, cardId: "BE_558" },
        { displayTurn: 5, cardId: "BE_572" },
        { displayTurn: 5, cardId: "BE_572" },
      ],
    }),
    buildGameBlock({
      seed: 1002,
      result: "WON",
      complete: true,
      plays: [
        { displayTurn: 2, cardId: "BE_558" },
        { displayTurn: 3, cardId: "BE_561" },
        { displayTurn: 3, cardId: "BE_558" },
        { displayTurn: 4, cardId: "BE_573" },
      ],
    }),
    buildGameBlock({ seed: 1003, result: "LOST", complete: true, plays: [{ displayTurn: 9, cardId: "BE_900" }] }),
    buildGameBlock({ seed: 1004, result: "WON", complete: false, plays: [{ displayTurn: 8, cardId: "BE_901" }] }),
  ].join("\n");

  const wins = extractWinningGamesFromLog(multiGameLog, { cardIdIndex: CARD_ID_INDEX });
  assert(wins.length === 2, `应仅提取 2 场完整胜局，实际 ${wins.length}`);
  const allPlayedNames = wins.flatMap((w) => w.plays.map((p) => p.name));
  assert(!allPlayedNames.includes("衍生杂牌") && !allPlayedNames.includes("幸运币"), "衍生牌与硬币不得进入胜局");
  assert(!allPlayedNames.includes("突牙") && !allPlayedNames.includes("破链灾星霍格"), "败局与未完成局不得进入统计");

  // 2) 原型归因 + avgPlayTurn + combos Top 3
  const feed = parseMetaFeed(SAMPLE_FEED);
  const insights = aggregateCombatInsights(wins, feed);
  const yogg = insights["yogg-warrior"];
  assert(yogg && yogg.avgPlayTurn["石头护手"] === 2.3 && yogg.avgPlayTurn["起源熔炉"] === 3, "平均回合应正确");
  assert(yogg.avgPlayTurn["钩手拖曳"] === 4 && yogg.avgPlayTurn["火炮长"] === 5, "中后期卡平均回合应保留");
  assert(yogg.combos[0].cards.join("→") === "起源熔炉→石头护手" && yogg.combos[0].count === 2, "最高频连招应正确");
  assert(!yogg.combos.some((c) => c.cards[0] === c.cards[1]), "combos 不得包含同卡重复");

  // 3) 本地卡牌机制索引 + 克苏恩萨核心终端识别 + 完整节奏进 Prompt
  {
    const cthunIdIndex = new Map([
      ["HERO_02", { cardId: "HERO_02", name: "萨尔", cost: "-", type: "H" }],
      ["OG_280e", { cardId: "OG_280e", name: "克苏恩", cost: "-", type: "ENCHANTMENT" }],
      ["BG_OG_280", { cardId: "BG_OG_280", name: "克苏恩", cost: 0, type: "M" }],
      ["OG_280", { cardId: "OG_280", name: "克苏恩", cost: 10, type: "M" }],
      ["OG_281", { cardId: "OG_281", name: "邪灵召唤师", cost: 2, type: "M" }],
      ["OG_162", { cardId: "OG_162", name: "克苏恩的信徒", cost: 3, type: "M" }],
      ["OG_131", { cardId: "OG_131", name: "维克洛尔大帝", cost: 7, type: "M" }],
      ["EX1_246", { cardId: "EX1_246", name: "妖术", cost: 4, type: "S" }],
      ["EX1_259", { cardId: "EX1_259", name: "闪电风暴", cost: 3, type: "S" }],
    ]);
    const cthunTextIndex = {
      map: new Map([
        ["BG_OG_280", "酒馆衍生版"],
        ["OG_280", "战吼：造成等同于该随从攻击力的伤害，随机分配到所有敌人身上。"],
        ["OG_281", "战吼：使你的克苏恩获得+2/+2（无论它在哪里）。"],
        ["OG_162", "战吼：造成2点伤害。使你的克苏恩获得+2/+2。"],
        ["OG_131", "嘲讽，战吼：如果你的克苏恩至少具有10点攻击力，召唤一个复制。"],
        ["EX1_246", "使一个随从变形成为一个0/1并具有嘲讽的青蛙。"],
        ["EX1_259", "对所有敌方随从造成3点伤害。过载：（2）"],
      ]),
      baseStats: new Map([
        ["OG_280", { cost: 10, atk: 6, hp: 6 }],
        ["OG_281", { cost: 2, atk: 2, hp: 3 }],
        ["OG_162", { cost: 3, atk: 2, hp: 1 }],
        ["OG_131", { cost: 7, atk: 4, hp: 6 }],
      ]),
    };

    const catalog = buildCardNameIndex({ cardIdIndex: cthunIdIndex, cardTextIndex: cthunTextIndex });
    assert(!catalog.has("萨尔"), "无费用起始英雄不得进入索引");
    const cthunMeta = catalog.get("克苏恩");
    assert(cthunMeta && cthunMeta.cost === 10 && cthunMeta.text.includes("战吼"), "同名卡应优先选中可收藏构造版");

    const cthunDeck = {
      slug: "cthun-shaman",
      name: "克苏恩萨",
      hero: "萨满祭司",
      winRate: 55.2,
      mullKeep: [{ name: "邪灵召唤师", gain: 4.1 }, { name: "克苏恩的信徒", gain: 3.2 }],
      mullDrop: [{ name: "妖术", gain: -5.4 }, { name: "闪电风暴", gain: -4.8 }],
      favored: [{ hero: "战士" }],
      unfavored: [{ hero: "牧师" }],
    };
    const cthunInsight = {
      avgPlayTurn: { 邪灵召唤师: 2.1, 克苏恩的信徒: 3.2, 维克洛尔大帝: 4.2, 克苏恩: 9.8 },
      combos: [{ cards: ["邪灵召唤师", "克苏恩的信徒"], count: 3 }],
    };
    const prompt = buildDeckGuidePrompt(cthunDeck, cthunInsight, { cardCatalog: catalog });
    assert(prompt.includes("【核心终端】克苏恩(10费："), "应识别克苏恩为核心终端");
    assert(!prompt.includes("【核心终端】妖术") && !prompt.includes("【核心终端】闪电风暴"), "功能牌不得顶替终端");
    assert(prompt.includes("严禁将慎留牌直接误当成卡组制胜终端"), "应提醒慎留牌不等同终端");
    assert(prompt.includes("【关键牌机制与费用】") && prompt.includes("维克洛尔大帝(4.2回)"), "应保留3.6-4.9中期卡");
    assert(prompt.includes("【同回合高频连招】邪灵召唤师→克苏恩的信徒(3次)"), "连招上下文应进入 Prompt");
  }

  // 4) 黑话/万金油套话/超字截断/无卡名空话校验与宁缺毋滥
  {
    assert(hasBannedGuideText("留石头护手提升4.9pp胜率") && hasBannedGuideText("标准误较大，SE偏高"), "pp/SE必须拦截");
    assert(hasBannedGuideText("增益 Δ+3%") && hasBannedGuideText("有效解决前期场面"), "Δ与套话必须拦截");
    assert(hasBannedGuideText("打快攻别贪，稳住场面就行"), "万金油套话必须拦截");
    assert(hasBannedGuideText("打牧师记得防AOE别把怪全交了"), "泛泛防AOE套话必须拦截");
    assert(hasBannedGuideText("后手起手太卡手容易被快攻抢死"), "泛泛抢死套话必须拦截");

    assert(!parseAndValidateGuide('{"early":"留1费压+4.2pp","late":"拍终端","trap":"别留高费"}').ok, "黑话必拦");
    assert(!parseAndValidateGuide('{"early":"2费下邪灵召唤师…","late":"10费拍克苏恩","trap":"别留妖术"}').ok, "省略号必拦");
    assert(
      !parseAndValidateGuide(
        '{"early":"两费抢先下随从把对面直接按死在前期别让对面喘气顺便过牌拉开卡差建立起完全无法挽回的巨大场面压制优势","late":"克苏恩斩杀","trap":"别留妖术"}'
      ).ok,
      "超45字必须打回重精简，不可硬切片"
    );
    assert(
      !parseAndValidateGuide('{"early":"按节奏出牌抢先手","late":"慢慢打消耗战","trap":"别乱交资源"}', {
        knownCards: ["石头护手", "起源熔炉"],
      }).ok,
      "缺乏具体卡名或费用配合的空话必须拦截"
    );

    let calls = 0;
    const guide = await generateDeckGuide(feed.decks[0], yogg, {
      requestText: async (prompt) => {
        calls += 1;
        if (calls === 1) {
          return '{"early":"1费先找石头护手…接起源熔炉锻造过牌","late":"5费准时火炮长返场","trap":"别留突牙"}';
        }
        assert(prompt.includes("【上次不合格"), "重试 Prompt 应带原因");
        return JSON.stringify({
          early: "1费留石头护手接3费起源熔炉锻造",
          late: "4费钩手拖曳接5费火炮长抢场",
          trap: "后手别留7费破链灾星霍格防卡手",
        });
      },
    });
    assert(calls === 2 && guide && !guide.early.includes("…"), "省略号应触发重试并在第二次通过");
    assert(
      guide.early.length <= MAX_GUIDE_FIELD_CHARS &&
        guide.late.length <= MAX_GUIDE_FIELD_CHARS &&
        guide.trap.length <= MAX_GUIDE_FIELD_CHARS,
      "三字段必须均 <= 45 字"
    );

    const dropped = await generateDeckGuide(feed.decks[0], yogg, {
      requestText: async () => '{"early":"打快攻别贪，稳住场面就行","late":"SE很低","trap":"看Δ"}',
    });
    assert(dropped === null, "重试仍含套话/黑话必须返回 null");

    let emptyCtxCalls = 0;
    const skipped = await generateDeckGuide({ slug: "empty-deck", name: "未知杂牌", hero: "战士" }, null, {
      requestText: async () => {
        emptyCtxCalls += 1;
        return '{"early":"按节奏出牌","late":"拍大哥","trap":"别贪"}';
      },
    });
    assert(skipped === null && emptyCtxCalls === 0, "无任何已知卡牌依据时应直接跳过且零模型调用");

    const partial = await generateDeckGuide(feed.decks[0], yogg, {
      requestText: async () => '{"early":"1费留石头护手接起源熔炉","late":"","trap":"起手别留突牙防卡手"}',
    });
    assert(partial && partial.early && partial.trap && !("late" in partial), "留空字段应剔除、仅保留有效字段");

    const allEmpty = await generateDeckGuide(feed.decks[0], yogg, {
      requestText: async () => '{"early":"","late":"","trap":""}',
    });
    assert(allEmpty === null, "三项全空时整条跳过返回 null");
  }

  // 5) 体积门禁 (< 20,000 B) 与端到端 CLI 注入 cardTextIndex 透传验证（临时目录）
  {
    const hugeInsights = {};
    for (let i = 0; i < 60; i++) {
      const avgPlayTurn = {};
      for (let j = 0; j < 25; j++) avgPlayTurn[`超长测试卡牌名称_${i}_${j}`] = 1.5 + (j % 7);
      hugeInsights[`deck-${i}`] = { avgPlayTurn, combos: [{ cards: [`牌A_${i}`, `牌B_${i}`], count: 3 }] };
    }
    const capped = buildCombatInsightsPayload({ insights: hugeInsights });
    const cappedBytes = Buffer.byteLength(JSON.stringify(capped), "utf8");
    assert(cappedBytes <= MAX_OUTPUT_BYTES && cappedBytes < 20000, `产物体积超标: ${cappedBytes} B`);

    const prioGuides = {};
    const deckOrder = [];
    for (let i = 0; i < 35; i++) {
      const slug = `meta-deck-${i}`;
      deckOrder.push(slug);
      prioGuides[slug] = {
        early: `前期留牌节奏说明_${i}_保留核心组件打出配合`,
        late: `后期核心终端爆发方案_${i}_连续施压取胜`,
        trap: `起手误区提醒_${i}_不要留高费卡手牌`,
      };
    }
    const prioPayload = buildCombatInsightsPayload({
      insights: { "local-win-deck": { avgPlayTurn: { 石头护手: 1.5 }, combos: [] } },
      guides: {
        "local-win-deck": { early: "1费留石头护手", late: "5费火炮长抢场", trap: "别留突牙" },
        ...prioGuides,
      },
      deckOrder,
      maxBytes: 2400,
    });
    assert(
      prioPayload.insights["local-win-deck"] &&
        prioPayload.insights["meta-deck-0"] &&
        !prioPayload.insights["meta-deck-34"],
      "体积裁剪应优先保留含本地胜局及热度靠前的卡组"
    );

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-combat-insights-"));
    try {
      const logPath = path.join(tmpDir, "Power.log");
      const cachePath = path.join(tmpDir, "meta-feed-cache.json");
      const outPath = path.join(tmpDir, "combat-insights.json");
      fs.writeFileSync(logPath, multiGameLog, "utf8");
      fs.writeFileSync(cachePath, JSON.stringify(SAMPLE_FEED), "utf8");

      const parsedCli = parseArgs(["node", "export-combat-insights.js", "--with-guide", "--out", outPath, logPath]);
      assert(parsedCli.withGuide === true && parsedCli.outPath === path.resolve(outPath), "CLI 参数解析应正确");

      let seenPrompt = "";
      const exported = await exportCombatInsights({
        outPath,
        metaCache: cachePath,
        logTargets: [logPath],
        cardIdIndex: CARD_ID_INDEX,
        cardTextIndex: {
          map: new Map([
            ["BE_558", "抽一张嘲讽随从牌，使其获得+2/+2。"],
            ["BE_561", "锻造：抽两张牌并获得4点护甲值。"],
          ]),
          baseStats: new Map([["BE_558", { cost: 1 }], ["BE_561", { cost: 3 }]]),
        },
        withGuide: true,
        requestText: async (prompt) => {
          seenPrompt = prompt;
          return '{"early":"1费石头护手滤抽接起源熔炉","late":"5费火炮长连续铺场压血","trap":"起手别留7费破链灾星霍格"}';
        },
      });
      assert(fs.existsSync(outPath) && exported.bytes < 20000 && exported.winningGames === 2, "导出文件与体积应正确");
      assert(seenPrompt.includes("石头护手(1费：抽一张嘲讽随从牌"), "注入的 cardTextIndex 应透传进 Prompt");
      const json = JSON.parse(fs.readFileSync(outPath, "utf8"));
      assert(
        json.insights["yogg-warrior"].avgPlayTurn["石头护手"] === 2.3 &&
          json.insights["yogg-warrior"].guide.early === "1费石头护手滤抽接起源熔炉",
        "输出 JSON 结构应完整符合契约"
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  console.log("  [PASS] 胜局过滤 / 机制与终端上下文 / 反套话与宁缺毋滥 / <20KB 导出验证");
};
