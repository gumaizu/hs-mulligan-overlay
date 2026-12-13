"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert, PowerLogParser } = require("../helpers");
const { buildBoardSnapshot } = require("../../../src/core/boardSnapshot");
const { formatCardDynamicState } = require("../../../src/core/cardDynamicState");
const {
  MAX_DISCOVER_PROMPT_CHARS,
  enrichDiscoverCandidates,
  buildDiscoverPrompt,
} = require("../../../src/core/discoverCoach");
const {
  CARD_TEXT_CACHE_FILE,
  loadCardTextIndex,
  loadCardTextIndexAsync,
} = require("../../../src/core/cardTextIndex");
const { createDataSync } = require("../../../src/main/dataSync");

/**
 * 58. 黑暗之赐 / 发现候选附加效果（Enchantments）解析、手牌强化与回溯防残留。
 */

const P = "D 02:23:14.3515028 GameState.DebugPrintPower() - ";
const C = "D 02:23:14.3573113 GameState.DebugPrintEntityChoices() - ";

function makeBaseGameLines() {
  return [
    `${P}CREATE_GAME`,
    `${P}    GameEntity EntityID=1`,
    `${P}    Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]`,
    `${P}        tag=HERO_ENTITY value=4`,
    `${P}    Player EntityID=3 PlayerID=2 GameAccountId=[hi=2 lo=2]`,
    `${P}        tag=HERO_ENTITY value=5`,
    "D 02:22:00.0000000 GameState.DebugPrintGame() - PlayerID=1, PlayerName=PlayerOne#1234",
    "D 02:22:00.0000000 GameState.DebugPrintGame() - PlayerID=2, PlayerName=OpponentAI",
    `${P}FULL_ENTITY - Creating ID=4 CardID=HERO_08`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=HERO`,
    `${P}    tag=HEALTH value=30`,
    `${P}    tag=ZONE value=PLAY`,
    `${P}FULL_ENTITY - Creating ID=5 CardID=HERO_05`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}    tag=CARDTYPE value=HERO`,
    `${P}    tag=HEALTH value=30`,
    `${P}    tag=ZONE value=PLAY`,
    `${P}TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_READY`,
    `${P}TAG_CHANGE Entity=GameEntity tag=TURN value=5`,
    `${P}TAG_CHANGE Entity=PlayerOne#1234 tag=CURRENT_PLAYER value=1`,
    `${P}TAG_CHANGE Entity=PlayerOne#1234 tag=RESOURCES value=5`,
    `${P}TAG_CHANGE Entity=PlayerOne#1234 tag=RESOURCES_USED value=2`,
  ];
}

function testDarkGiftDiscoverAndRewindCleanup() {
  const parser = new PowerLogParser();
  const choices = [];
  parser.on("choice:start", (p) => choices.push(p));

  for (const line of makeBaseGameLines()) parser.feedLine(line);
  parser.localPlayerId = 1;
  parser.phase = "IN_GAME";
  parser.mainGameStarted = true;

  // 第一轮：先给 id=102 鸭妈妈贴上旧时间线附魔 EDR_100te（起床怒气）和吸血，模拟即将触发回溯前的残留态。
  const preRewind = [
    `${P}FULL_ENTITY - Creating ID=101 CardID=EDR_102t`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=SPELL`,
    `${P}    tag=ZONE value=PLAY`,
    `${P}FULL_ENTITY - Creating ID=102 CardID=EDR_492`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=MINION`,
    `${P}    tag=COST value=4`,
    `${P}    tag=ATK value=5`,
    `${P}    tag=HEALTH value=3`,
    `${P}    tag=LIFESTEAL value=1`,
    `${P}    tag=HAS_DARK_GIFT value=1`,
    `${P}    tag=ZONE value=HAND`,
    `${P}    tag=ZONE_POSITION value=5`,
    `${P}FULL_ENTITY - Creating ID=108 CardID=EDR_100te`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=ENCHANTMENT`,
    `${P}    tag=ATTACHED value=102`,
    `${P}    tag=IS_NIGHTMARE_BONUS value=1`,
    `${P}    tag=ZONE value=PLAY`,
  ];
  for (const line of preRewind) parser.feedLine(line);
  assert(parser.entities.get(102).lifesteal === true, "回溯前旧实体应带吸血");
  assert(parser.entities.get(108).attachedTo === 102, "回溯前旧附魔应挂载在 102 上");

  // 回溯（Rewind）：复用 id=102/103/104 并分别通过 DARK_GIFT_ENTITY 挂载 105/106/107。
  const darkGiftLines = [
    `${P}FULL_ENTITY - Updating [entityName=鸭妈妈 id=102 zone=HAND zonePos=5 cardId=EDR_492 player=1] CardID=TIME_053`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=MINION`,
    `${P}    tag=COST value=3`,
    `${P}    tag=ATK value=7`,
    `${P}    tag=HEALTH value=2`,
    `${P}    tag=ZONE value=SETASIDE`,
    `${P}FULL_ENTITY - Creating ID=103 CardID=TLC_603`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=MINION`,
    `${P}    tag=COST value=1`,
    `${P}    tag=ATK value=1`,
    `${P}    tag=HEALTH value=2`,
    `${P}    tag=ZONE value=SETASIDE`,
    `${P}FULL_ENTITY - Creating ID=104 CardID=CORE_LOOT_413`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=MINION`,
    `${P}    tag=COST value=2`,
    `${P}    tag=ATK value=2`,
    `${P}    tag=HEALTH value=3`,
    `${P}    tag=ZONE value=SETASIDE`,
    `${P}FULL_ENTITY - Creating ID=105 CardID=EDR_100t6`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=SPELL`,
    `${P}    tag=IS_NIGHTMARE_BONUS value=1`,
    `${P}    tag=ZONE value=SETASIDE`,
    `${P}TAG_CHANGE Entity=102 tag=DARK_GIFT_ENTITY value=105`,
    `${P}FULL_ENTITY - Creating ID=106 CardID=EDR_100t13`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=SPELL`,
    `${P}    tag=IS_NIGHTMARE_BONUS value=1`,
    `${P}    tag=ZONE value=SETASIDE`,
    `${P}TAG_CHANGE Entity=103 tag=DARK_GIFT_ENTITY value=106`,
    `${P}FULL_ENTITY - Creating ID=107 CardID=EDR_100t9`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=SPELL`,
    `${P}    tag=IS_NIGHTMARE_BONUS value=1`,
    `${P}    tag=ZONE value=SETASIDE`,
    `${P}TAG_CHANGE Entity=104 tag=DARK_GIFT_ENTITY value=107`,
    // 兼测：非黑暗之赐的候选可见附魔保留 + 不可见/进墓地附魔过滤
    `${P}FULL_ENTITY - Creating ID=109 CardID=BUF_VIS`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=ENCHANTMENT`,
    `${P}    tag=ATTACHED value=104`,
    `${P}    tag=ZONE value=PLAY`,
    `${P}FULL_ENTITY - Creating ID=110 CardID=BUF_INV`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=ENCHANTMENT`,
    `${P}    tag=ATTACHED value=104`,
    `${P}    tag=ENCHANTMENT_INVISIBLE value=1`,
    `${P}    tag=ZONE value=PLAY`,
    `${P}FULL_ENTITY - Creating ID=111 CardID=BUF_DEAD`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=ENCHANTMENT`,
    `${P}    tag=ATTACHED value=104`,
    `${P}    tag=ZONE value=GRAVEYARD`,
    `${C}id=4 Player=PlayerOne#1234 TaskList=141 ChoiceType=GENERAL CountMin=1 CountMax=1`,
    `${C}  Source=[entityName=黑暗之赐 id=101 zone=SETASIDE zonePos=0 cardId=EDR_102t player=1]`,
    `${C}  Entities[0]=[entityName=鸭妈妈 id=102 zone=SETASIDE zonePos=0 cardId=EDR_492 player=1]`,
    `${C}  Entities[1]=[entityName=1费随从 id=103 zone=SETASIDE zonePos=0 cardId=TLC_603 player=1]`,
    `${C}  Entities[2]=[entityName=2费随从 id=104 zone=SETASIDE zonePos=0 cardId=CORE_LOOT_413 player=1]`,
    "D 02:23:14.3600000 ChoiceCardMgr.WaitThenShowChoices() - id=4 WAIT for taskList 141",
  ];
  for (const line of darkGiftLines) parser.feedLine(line);

  assert(choices.length === 1, "应触发 1 次 choice:start");
  assert(choices[0].cards[0].cardId === "TIME_053", "回溯后应切到新卡 TIME_053");
  assert(parser.entities.get(102).lifesteal === false, "回溯复用 ID 必须清空旧吸血词条");
  assert(parser.entities.get(108).attachedTo === 0, "回溯复用 ID 必须解绑旧附魔 EDR_100te");

  const cardIdIndex = new Map([
    ["TIME_053", { cardId: "TIME_053", name: "流沙巨口", cost: 3, type: "M", atk: 7, hp: 2 }],
    ["TLC_603", { cardId: "TLC_603", name: "火羽小兵", cost: 1, type: "M", atk: 1, hp: 2 }],
    ["CORE_LOOT_413", { cardId: "CORE_LOOT_413", name: "硬壳甲虫", cost: 2, type: "M", atk: 2, hp: 3 }],
    ["EDR_102t", { cardId: "EDR_102t", name: "黑暗之赐", cost: 0, type: "S" }],
    ["EDR_100t6", { cardId: "EDR_100t6", name: "梦境行者", cost: "-", type: "" }],
    ["EDR_100t13", { cardId: "EDR_100t13", name: "鹰身人之爪", cost: "-", type: "" }],
    ["EDR_100t9", { cardId: "EDR_100t9", name: "回荡恐怖", cost: "-", type: "" }],
    ["EDR_100te", { cardId: "EDR_100te", name: "起床怒气", cost: "-", type: "" }],
    ["BUF_VIS", { cardId: "BUF_VIS", name: "战斗祝福", cost: "-", type: "" }],
    ["BUF_INV", { cardId: "BUF_INV", name: "隐藏标记", cost: "-", type: "" }],
    ["BUF_DEAD", { cardId: "BUF_DEAD", name: "过期附魔", cost: "-", type: "" }],
    ["EDR_492", { cardId: "EDR_492", name: "鸭妈妈", cost: 4, type: "M", atk: 2, hp: 3 }],
  ]);
  const cardTextIndex = new Map([
    ["EDR_102t", "梦魇的恩赠"],
    ["TIME_053", "战吼：将一张法术牌置入你的手牌。"],
    ["TLC_603", "战吼：获得1点护甲值。"],
    ["CORE_LOOT_413", "亡语：获得3点护甲值。"],
    ["EDR_100t6", "冲锋"],
    ["EDR_100t13", "圣盾，风怒"],
    ["EDR_100t9", "复生。复生时会具有所有生命值和附加效果。"],
    ["EDR_100te", "+3攻击力和吸血。"],
    ["BUF_VIS", "+1/+1"],
    ["BUF_INV", "内部调试效果"],
    ["BUF_DEAD", "已进墓地效果"],
  ]);

  const candidates = enrichDiscoverCandidates(choices[0].cards, {
    cardIdIndex,
    entities: parser.entities,
    cardTextIndex,
  });
  assert(candidates[0].statsLabel === "7/2", `流沙巨口应带 7/2 身材，实际 ${candidates[0].statsLabel}`);
  assert(
    candidates[0].bonusLabel.includes("黑暗之赐·梦境行者：冲锋"),
    `流沙巨口必须带梦境行者冲锋，实际 ${candidates[0].bonusLabel}`
  );
  assert(!candidates[0].bonusLabel.includes("起床怒气"), "回溯后绝不能残留旧起床怒气附魔");
  assert(
    candidates[1].bonusLabel.includes("黑暗之赐·鹰身人之爪：圣盾，风怒"),
    `1费随从必须带鹰身人之爪圣盾风怒，实际 ${candidates[1].bonusLabel}`
  );
  assert(
    candidates[2].bonusLabel.includes("回荡恐怖") &&
      candidates[2].bonusLabel.includes("附魔·战斗祝福：+1/+1"),
    `候选3应兼收可见附魔，实际 ${candidates[2].bonusLabel}`
  );
  assert(
    !candidates[2].bonusLabel.includes("隐藏标记") && !candidates[2].bonusLabel.includes("过期附魔"),
    `不可见与进墓地附魔必须被过滤，实际 ${candidates[2].bonusLabel}`
  );

  // 加一张带黑暗之赐的在手随从（含不可见噪声附魔，应过滤不可见并保留黑暗之赐）。
  const handLines = [
    `${P}FULL_ENTITY - Creating ID=201 CardID=EDR_492`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=MINION`,
    `${P}    tag=COST value=4`,
    `${P}    tag=ATK value=5`,
    `${P}    tag=HEALTH value=3`,
    `${P}    tag=LIFESTEAL value=1`,
    `${P}    tag=HAS_DARK_GIFT value=1`,
    `${P}    tag=ZONE value=HAND`,
    `${P}    tag=ZONE_POSITION value=1`,
    `${P}FULL_ENTITY - Creating ID=202 CardID=BUF_INV`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=ENCHANTMENT`,
    `${P}    tag=ATTACHED value=201`,
    `${P}    tag=ENCHANTMENT_INVISIBLE value=1`,
    `${P}    tag=ZONE value=PLAY`,
    `${P}FULL_ENTITY - Creating ID=203 CardID=EDR_100te`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=ENCHANTMENT`,
    `${P}    tag=ATTACHED value=201`,
    `${P}    tag=IS_NIGHTMARE_BONUS value=1`,
    `${P}    tag=ZONE value=PLAY`,
  ];
  for (const line of handLines) parser.feedLine(line);

  const bs = parser.getBoardState();
  assert(
    bs.friendlyHand.length === 1 &&
      bs.friendlyHand[0].hasDarkGift === true &&
      bs.friendlyHand[0].enchantments[0].cardId === "EDR_100te" &&
      bs.friendlyHand[0].enchantments.length === 1,
    `手牌应优先挂载黑暗之赐并过滤不可见附魔，实际 ${JSON.stringify(bs.friendlyHand)}`
  );

  const snap = buildBoardSnapshot(bs, { cardIdIndex });
  const handCard = snap.me.hand[0];
  assert(handCard.hasDarkGift === true && handCard.enchantments[0].isDarkGift === true, "快照应保留黑暗之赐标记");
  const dynText = formatCardDynamicState(handCard, handCard.base, (id) => cardTextIndex.get(id) || "");
  assert(
    dynText.includes("5/3(原2/3)") && dynText.includes("黑暗之赐:起床怒气/+3攻击力和吸血"),
    `出牌动态状态应完整展示身材差量与黑暗之赐效果，实际 ${dynText}`
  );

  const prompt = buildDiscoverPrompt({
    boardSnapshot: snap,
    candidates,
    source: choices[0].source,
    cardTextIndex,
    deckName: "任务法",
  });
  assert(prompt.includes("流沙巨口(随从 7/2) [黑暗之赐·梦境行者：冲锋]"), `Prompt 应包含流沙巨口黑暗之赐，实际:\n${prompt}`);
  assert(prompt.includes("火羽小兵(随从 1/2) [黑暗之赐·鹰身人之爪：圣盾，风怒]"), "Prompt 应包含鹰身人之爪");
  assert(prompt.includes("鸭妈妈(4费 5/3 [黑暗之赐·起床怒气:+3攻击力和吸血"), `发现手牌清单应带黑暗之赐，实际:\n${prompt}`);
  assert(prompt.length <= MAX_DISCOVER_PROMPT_CHARS, `Prompt 不得超 ${MAX_DISCOVER_PROMPT_CHARS}，实际 ${prompt.length}`);
  console.log("  [PASS] 黑暗之赐 DARK_GIFT_ENTITY + 回溯清附魔 + 手牌强化标注 + Prompt 注入");
}

async function testExtraNamesAndCacheV2() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-dg-names-"));
  try {
    const dataDir = path.join(tmpDir, "cards");
    const cacheDir = path.join(tmpDir, "cache");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(
      path.join(dataDir, "cards.all.json"),
      JSON.stringify([
        { id: "CS2_029", name: "火球术", cost: 4, type: "SPELL", text: "造成6点伤害。", collectible: true },
        { id: "EDR_100t6", name: "梦境行者", type: "SPELL", text: "<b>冲锋</b>", collectible: false },
        { id: "EDR_100te", name: "起床怒气", type: "ENCHANTMENT", text: "+3攻击力和<b>吸血</b>。", collectible: false },
      ]),
      "utf8"
    );

    const syncIdx = loadCardTextIndex({ dirs: [dataDir] });
    assert(syncIdx.extraNames.get("EDR_100t6") === "梦境行者", "同步索引应提取衍生法术中文名");
    assert(syncIdx.extraNames.get("EDR_100te") === "起床怒气", "同步索引应提取附魔中文名");
    assert(!syncIdx.baseStats.has("EDR_100t6") && !syncIdx.baseStats.has("EDR_100te"), "非 collectible 不进 baseStats");

    // 写入旧版 v1 缓存（无 extraNames），验证升级到 v2 后自动重建并写回 extraNames。
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(
      path.join(cacheDir, CARD_TEXT_CACHE_FILE),
      JSON.stringify({ version: 1, signature: "old", maxChars: 58, texts: {}, baseStats: {} }),
      "utf8"
    );
    const first = await loadCardTextIndexAsync({ dirs: [dataDir], cacheDir });
    assert(first.fromCache === false && first.extraNames.get("EDR_100te") === "起床怒气", "v1 缓存应失效并重建 extraNames");
    const second = await loadCardTextIndexAsync({ dirs: [dataDir], cacheDir });
    assert(second.fromCache === true && second.extraNames.get("EDR_100t6") === "梦境行者", "v2 缓存应命中并还原 extraNames");

    const cardIdIndex = new Map([["CS2_029", { cardId: "CS2_029", name: "原火球", cost: 4, type: "S" }]]);
    const state = {
      parser: { getState: () => ({ phase: "IDLE", mulliganCards: [] }) },
      dataClient: { cardIdIndex, dbfIdIndex: new Map() },
      cardTextIndex: new Map(),
      cardBaseStats: new Map(),
      cardExtraNames: new Map(),
      selectedDeckFull: null,
      playbooks: [],
    };
    const ds = createDataSync({
      state,
      evaluateMulligan: () => null,
      getDeckOverviewTips: () => [],
      buildDeckProfile: () => ({}),
      findPlaybook: () => null,
      loadCardTextIndexAsync: () => Promise.resolve(second),
      pushPanelState: () => {},
      flushTrackerPush: () => {},
      applyDecksLogMatch: async () => false,
    });
    await ds.loadCardTextAsync({ dirs: [dataDir], cacheDir });
    assert(cardIdIndex.get("EDR_100te").name === "起床怒气", "dataSync 应把附魔名回填到 cardIdIndex");
    assert(cardIdIndex.get("CS2_029").name === "原火球", "dataSync 回填只补缺，绝不覆盖已有 dbf-map");
    console.log("  [PASS] cards.all.json extraNames 提取 + v2 缓存重建 + dataSync 只补缺回填");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

module.exports = async function testDarkGiftEnchantments() {
  console.log("\n=== 58. 黑暗之赐 / 发现附加效果解析与手牌强化 ===");
  testDarkGiftDiscoverAndRewindCleanup();
  await testExtraNamesAndCacheV2();
};
