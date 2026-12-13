"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert, PowerLogParser } = require("../helpers");
const { buildBoardSnapshot, getCardCost } = require("../../../src/core/boardSnapshot");
const { buildCoachPrompt, MAX_PROMPT_CHARS_EXTREME } = require("../../../src/core/aiCoach");
const { buildFreePlanPrompt, MAX_FREE_PROMPT_CHARS } = require("../../../src/core/freePlan");
const {
  enrichDiscoverCandidates,
  buildDiscoverPrompt,
  MAX_DISCOVER_PROMPT_CHARS,
} = require("../../../src/core/discoverCoach");
const { buildMulliganPrompt, MAX_MULLIGAN_PROMPT_CHARS } = require("../../../src/core/planCoach");
const { GROUNDING_RULE, COIN_DISCIPLINE_RULE } = require("../../../src/core/questContext");
const { loadCardTextIndexAsync } = require("../../../src/core/cardTextIndex");
const { simulateTurnLines, simulateFromTactical } = require("../../../src/core/turnSimulator");
const { isPointlessCoinLine } = require("../../../src/core/tempoDiscipline");
const { validatePlan } = require("../../../src/core/planValidator");
const { planCostWithinBudget, parseCoachResponse } = require("../../../src/core/coachResponseParser");

/**
 * 60. 架构级一次性修复：全通道完整牌面原文透传 + 原文优先硬约束 + 0 费/皮肤幸运币防回退 + 无意义交币硬拦截。
 */

const BE870_TEXT =
  "战吼：发现一张法力值消耗等同于本随从攻击力的任意法术牌，在本回合中其法力值消耗为（0）点。";
const TIME701_TEXT = "从你的牌库中发现一张牌。将其余选项置于牌库底。";
const TLC460T_TEXT = "在你发现一张牌后，本武器会使用其余选项并失去1点耐久度。";
const WC042_TEXT = "在你使用一张元素牌后，获得+1攻击力。";
const LOC_TEXT = "使你的下一个法术法力值消耗减少（2）点。";

async function testFullTextPassthroughAndCacheV3() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-fulltext-"));
  try {
    const dataDir = path.join(tmpDir, "cards");
    const cacheDir = path.join(tmpDir, "cache");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(
      path.join(dataDir, "cards.all.json"),
      JSON.stringify([
        { id: "BE_870", name: "癫狂元素", cost: 3, attack: 2, health: 2, type: "MINION", text: `<b>战吼：</b><b>发现</b>一张法力值消耗等同于本随从攻击力的任意法术牌，在本回合中其法力值消耗为（0）点。`, collectible: true },
        { id: "TIME_701", name: "波涛形塑", cost: 1, type: "SPELL", text: `从你的牌库中<b>发现</b>一张牌。将其余选项置于牌库底。`, collectible: true },
        { id: "TLC_460t", name: "源生之石", cost: 3, type: "WEAPON", text: `在你<b>发现</b>一张牌后，本武器会使用其余选项并失去1点耐久度。`, collectible: false },
        { id: "CORE_WC_042", name: "哀嚎蒸汽", cost: 1, attack: 1, health: 3, type: "MINION", text: WC042_TEXT, collectible: true },
        { id: "LOC_TEST", name: "奥术地标", cost: 2, type: "LOCATION", text: LOC_TEXT, collectible: true },
        { id: "GIL_531", name: "女巫的学徒", cost: 0, attack: 0, health: 1, type: "MINION", text: "嘲讽，战吼：随机将一张萨满祭司法术牌置入你的手牌。", collectible: true },
      ]),
      "utf8"
    );

    const loaded = await loadCardTextIndexAsync({ dirs: [dataDir], cacheDir });
    const cardTextIndex = loaded.map;
    assert(cardTextIndex.get("BE_870") === BE870_TEXT, `癫狂元素 59 字原文不得在建库期被截断，实际: ${cardTextIndex.get("BE_870")}`);

    const loaded2 = await loadCardTextIndexAsync({ dirs: [dataDir], cacheDir });
    assert(loaded2.fromCache === true && loaded2.map.get("BE_870") === BE870_TEXT, "v3 缓存命中应完整保留 100 字内原文");

    const cardIdIndex = new Map([
      ["BE_870", { cardId: "BE_870", name: "癫狂元素", cost: 3, type: "M", atk: 2, hp: 2 }],
      ["TIME_701", { cardId: "TIME_701", name: "波涛形塑", cost: 1, type: "S" }],
      ["TLC_460t", { cardId: "TLC_460t", name: "源生之石", cost: 3, type: "W" }],
      ["WC_042", { cardId: "WC_042", name: "哀嚎蒸汽", cost: 1, type: "M", atk: 1, hp: 3 }],
      ["LOC_TEST", { cardId: "LOC_TEST", name: "奥术地标", cost: 2, type: "L" }],
      ["GIL_531", { cardId: "GIL_531", name: "女巫的学徒", cost: 0, type: "M", atk: 0, hp: 1 }],
    ]);

    const snap = {
      active: true,
      isMyTurn: true,
      turn: 4,
      displayTurn: 4,
      mana: { avail: 3, max: 4, oppMax: 4 },
      me: {
        hp: 26,
        armor: 0,
        handCount: 3,
        weapon: { cardId: "TLC_460t", name: "源生之石", atk: 1, durability: 3 },
        heroPower: { cost: 2, ready: true },
        locations: [{ id: 88, cardId: "LOC_TEST", name: "奥术地标", ready: true, cooldown: 0, charges: 2 }],
        minions: [{ id: 57, cardId: "CORE_WC_042", name: "哀嚎蒸汽", atk: 1, hp: 3, rem: 1 }],
        hand: [
          { id: 41, cardId: "BE_870", name: "癫狂元素", cost: 3, type: "M" },
          { id: 42, cardId: "TIME_701", name: "波涛形塑", cost: 1, type: "S" },
          { id: 69, cardId: "DINO_COIN1", name: "幸运币", cost: 0, type: "S", isCoin: true },
        ],
      },
      opp: { classZh: "法师", hp: 28, armor: 0, minions: [], locations: [], handCount: 4 },
    };

    // 1) 主教练 Prompt
    const coachPrompt = buildCoachPrompt({
      boardSnapshot: snap,
      tactical: { hasLethal: false, playSuggestion: { summary: "癫狂元素", steps: ["打出 癫狂元素"] } },
      cardTextIndex,
      deckName: "任务法",
    });
    assert(coachPrompt.includes(GROUNDING_RULE), "主教练 Prompt 必须带原文优先硬规则");
    assert(coachPrompt.includes(COIN_DISCIPLINE_RULE), "主教练 Prompt 必须带禁无意义交币规则");
    assert(coachPrompt.includes(BE870_TEXT), `主教练手牌必须完整透传癫狂元素原文:\n${coachPrompt}`);
    assert(coachPrompt.includes(TLC460T_TEXT), "主教练必须透传武器原文");
    assert(coachPrompt.includes(LOC_TEXT), "主教练必须透传地标原文");
    assert(coachPrompt.includes(WC042_TEXT), "主教练必须透传场上随从原文");
    assert(coachPrompt.length <= MAX_PROMPT_CHARS_EXTREME, `主教练超预算: ${coachPrompt.length}`);

    // 2) 自由规划 Prompt
    const freePrompt = buildFreePlanPrompt({
      boardSnapshot: snap,
      cardTextIndex,
      deckName: "任务法",
    });
    assert(freePrompt.includes(GROUNDING_RULE), "自由规划 Prompt 必须带原文优先硬规则");
    assert(freePrompt.includes(COIN_DISCIPLINE_RULE), "自由规划 Prompt 必须带禁无意义交币规则");
    assert(freePrompt.includes(BE870_TEXT), `自由规划必须完整透传癫狂元素 59 字原文:\n${freePrompt}`);
    assert(freePrompt.includes(WC042_TEXT), "自由规划场上随从必须带完整原文");
    assert(freePrompt.includes(TLC460T_TEXT), "自由规划必须透传武器原文");
    assert(freePrompt.includes(LOC_TEXT), "自由规划必须透传地标原文");
    assert(freePrompt.length <= MAX_FREE_PROMPT_CHARS, `自由规划超预算: ${freePrompt.length}`);

    // 3) 发现 Prompt
    const cands = enrichDiscoverCandidates(
      [
        { cardId: "BE_870", name: "癫狂元素" },
        { cardId: "TIME_701", name: "波涛形塑" },
        { cardId: "CORE_WC_042", name: "哀嚎蒸汽" },
      ],
      { cardIdIndex, cardTextIndex }
    );
    const discPrompt = buildDiscoverPrompt({
      boardSnapshot: snap,
      candidates: cands,
      source: { sourceCardId: "TIME_701", sourceEntityId: 42, sourceEntityName: "波涛形塑" },
      cardTextIndex,
      deckName: "任务法",
    });
    assert(discPrompt.includes(GROUNDING_RULE), "发现 Prompt 必须带原文优先硬规则");
    assert(discPrompt.includes(BE870_TEXT), "发现候选必须完整透传癫狂元素原文");
    assert(discPrompt.includes(TIME701_TEXT), "发现来源牌必须带完整原文");
    assert(discPrompt.length <= MAX_DISCOVER_PROMPT_CHARS, `发现超预算: ${discPrompt.length}`);

    // 4) 起手留牌 Prompt
    const mullPrompt = buildMulliganPrompt({
      cards: [{ cardId: "BE_870", entityName: "癫狂元素" }],
      deckName: "任务法",
      cardIdIndex,
      cardTextIndex,
    });
    assert(mullPrompt.includes(BE870_TEXT), "起手留牌 Prompt 也应透传完整原文");
    assert(mullPrompt.length <= MAX_MULLIGAN_PROMPT_CHARS, `留牌超预算: ${mullPrompt.length}`);

    console.log("  [PASS] 全通道（主教练/自由规划/发现/留牌 + 武器/地标/场上随从）100 字完整原文透传 + 原文优先硬约束");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function testZeroCostAndCosmeticCoin() {
  // 离线 buildCardIdIndexFromLocal 只存归一化键 GIL_531，而日志实体带 CORE_GIL_531 且省略 COST=0
  const normalizedCardIdIndex = new Map([
    ["GIL_531", { cardId: "GIL_531", name: "女巫的学徒", cost: 0, type: "M" }],
    ["WC_042", { cardId: "WC_042", name: "哀嚎蒸汽", cost: 1, type: "M" }],
  ]);
  const apprenticeCost = getCardCost(
    { cardId: "CORE_GIL_531", cost: null, lastKnownCost: null },
    null,
    normalizedCardIdIndex
  );
  assert(apprenticeCost === 0, `CORE_GIL_531 必须回退命中归一化 0 费，实际 ${apprenticeCost}`);

  const dinoCoinCost = getCardCost(
    { cardId: "DINO_COIN1", cost: null, lastKnownCost: null, isCoinCard: true },
    null,
    normalizedCardIdIndex
  );
  assert(dinoCoinCost === 0, `皮肤幸运币 DINO_COIN1 缺 COST 时必须返回 0 费，实际 ${dinoCoinCost}`);

  // 经 PowerLogParser + buildBoardSnapshot 验证手牌不再出现 ?费幸运币
  const parser = new PowerLogParser();
  const P = "D 03:57:17.8192786 GameState.DebugPrintPower() - ";
  const lines = [
    `${P}CREATE_GAME`,
    `${P}    GameEntity EntityID=1`,
    `${P}    Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]`,
    `${P}        tag=HERO_ENTITY value=6`,
    `${P}    Player EntityID=3 PlayerID=2 GameAccountId=[hi=2 lo=2]`,
    `${P}        tag=HERO_ENTITY value=7`,
    `${P}FULL_ENTITY - Creating ID=6 CardID=HERO_02`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=HERO`,
    `${P}    tag=ZONE value=PLAY`,
    `${P}FULL_ENTITY - Creating ID=7 CardID=HERO_08`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}    tag=CARDTYPE value=HERO`,
    `${P}    tag=ZONE value=PLAY`,
    `${P}FULL_ENTITY - Creating ID=46 CardID=CORE_GIL_531`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=MINION`,
    `${P}    tag=ZONE value=HAND`,
    `${P}FULL_ENTITY - Creating ID=69 CardID=DINO_COIN1`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=SPELL`,
    `${P}    tag=ZONE value=HAND`,
  ];
  for (const line of lines) parser.feedLine(line);
  parser.localPlayerId = 1;
  parser.phase = "IN_GAME";
  const snap = buildBoardSnapshot(parser.getBoardState(), { cardIdIndex: normalizedCardIdIndex });
  const c46 = snap.me.hand.find((c) => c.id === 46);
  const c69 = snap.me.hand.find((c) => c.id === 69);
  assert(c46 && c46.cost === 0, `手牌女巫的学徒必须为 0 费，实际 ${c46 && c46.cost}`);
  assert(c69 && c69.cost === 0 && c69.isCoin === true, `手牌皮肤幸运币必须为 0 费，实际 ${JSON.stringify(c69)}`);

  console.log("  [PASS] CORE_ 归一化 0 费与皮肤幸运币 DINO_COIN1 0 费保护（不再出现 ?费幸运币）");
}

function testPointlessCoinHardGuard() {
  const card = (id, cardId, name, cost, type = "M", extra = {}) => ({
    id,
    cardId,
    name,
    cost,
    type,
    ...extra,
  });
  const coin = card(69, "DINO_COIN1", "幸运币", 0, "S", { isCoin: true });
  const apprentice = card(46, "CORE_GIL_531", "女巫的学徒", 0, "M", { atk: 0, hp: 1, taunt: true });
  const steam = card(57, "CORE_WC_042", "哀嚎蒸汽", 1, "M", { atk: 1, hp: 3 });
  const twoDrop = card(70, "CS2_121", "霜狼步兵", 2, "M", { atk: 2, hp: 2 });
  const comboCard = card(71, "TEST_COMBO", "连击刺客", 1, "M", { atk: 2, hp: 1 });

  const cardTextIndex = new Map([
    ["TEST_COMBO", "连击：获得+2攻击力。"],
  ]);

  const snapT1 = {
    active: true,
    isMyTurn: true,
    turn: 1,
    displayTurn: 1,
    mana: { avail: 1, max: 1 },
    me: {
      hp: 30,
      armor: 0,
      handCount: 3,
      minions: [],
      locations: [],
      hand: [coin, apprentice, steam, twoDrop, comboCard],
    },
    opp: { hp: 30, armor: 0, minions: [] },
  };

  // 1) 1费回合：幸运币 + 0费女巫的学徒 + 1费哀嚎蒸汽 → 总非币费用 1 <= 1，无意义交币！
  assert(
    isPointlessCoinLine([coin, apprentice, steam], 1, { cardTextIndex, boardSnapshot: snapT1 }) === true,
    "1费出0+1费时交币必须判定为无意义交币"
  );

  // turnSimulator 必须剪枝无意义交币线，且 simulateFromTactical 自动派生并选中不交币线
  const tacWaste = {
    hasLethal: false,
    playSuggestion: {
      summary: "跳币站场",
      plan: {
        plays: [
          { id: 69, cardId: "DINO_COIN1", name: "幸运币", cost: 0, isTempMana: true, type: "S" },
          { id: 46, cardId: "CORE_GIL_531", name: "女巫的学徒", cost: 0, type: "M", atk: 0, hp: 1 },
          { id: 57, cardId: "CORE_WC_042", name: "哀嚎蒸汽", cost: 1, type: "M", atk: 1, hp: 3 },
        ],
      },
    },
  };
  const sim = simulateFromTactical(snapT1, tacWaste, { cardTextIndex });
  assert(sim && sim.bestLine, "应派生出不交币稳健线");
  assert(
    !sim.bestLine.plays.some((p) => p.name === "幸运币"),
    `turnSimulator 必须剪掉无意义交币并保留不交币线，实际 ${sim.bestLine.plays.map((p) => p.name).join("→")}`
  );
  assert(
    simulateTurnLines(
      snapT1,
      [{ id: "only-waste", plays: tacWaste.playSuggestion.plan.plays, attack: "trade" }],
      { cardTextIndex }
    ) === null,
    "仅有无意义交币线时 simulateTurnLines 必须直接剪枝"
  );

  // planValidator 必须拦截无意义交币
  const vWaste = validatePlan({
    boardSnapshot: snapT1,
    actions: [
      { kind: "play", entityId: "46", name: "女巫的学徒", useCoin: true },
      { kind: "play", entityId: "57", name: "哀嚎蒸汽" },
    ],
    cardTextIndex,
  });
  assert(
    vWaste.ok === false && vWaste.reason.includes("无意义交幸运币"),
    `planValidator 必须拦截无意义交币，实际 ${JSON.stringify(vWaste)}`
  );

  // coachResponseParser 必须拦截自主方案 C 的无意义交币
  const costC = planCostWithinBudget(["打出 幸运币", "打出 女巫的学徒", "打出 哀嚎蒸汽"], {
    boardSnapshot: snapT1,
    cardTextIndex,
  });
  assert(costC.ok === false && costC.pointlessCoin === true, `方案C 无意义交币必须判废: ${JSON.stringify(costC)}`);
  const parsedC = parseCoachResponse(
    JSON.stringify({ pick: "C", steps: ["打出 幸运币", "打出 女巫的学徒", "打出 哀嚎蒸汽"], reason: "多站怪" }),
    {
      boardSnapshot: snapT1,
      alternatives: [{ label: "A", summary: "不交币", steps: ["打出 女巫的学徒", "打出 哀嚎蒸汽"] }],
    }
  );
  assert(parsedC && parsedC.pick === "A", `方案C 无意义交币应回退到方案A，实际 ${JSON.stringify(parsedC)}`);

  // 2) 真实缺费场景：1费回合出 2费随从 → 必须放行
  const vNeedCoin = validatePlan({
    boardSnapshot: snapT1,
    actions: [{ kind: "play", entityId: "70", name: "霜狼步兵", useCoin: true }],
    cardTextIndex,
  });
  assert(vNeedCoin.ok === true, `真实缺费（2费>1费）交币必须放行，实际 ${vNeedCoin.reason}`);
  assert(
    isPointlessCoinLine([coin, twoDrop], 1, { cardTextIndex, boardSnapshot: snapT1 }) === false,
    "真实缺费场景不得误杀"
  );

  // 3) 连击豁免场景：1费回合出 幸运币 + 1费连击牌 → 必须放行
  const vCombo = validatePlan({
    boardSnapshot: snapT1,
    actions: [
      { kind: "play", entityId: "69", name: "幸运币" },
      { kind: "play", entityId: "71", name: "连击刺客" },
    ],
    cardTextIndex,
  });
  assert(vCombo.ok === true, `连击/法术迸发配合交币必须放行，实际 ${vCombo.reason}`);
  assert(
    isPointlessCoinLine([coin, comboCard], 1, { cardTextIndex, boardSnapshot: snapT1 }) === false,
    "连击配合不得误杀"
  );

  console.log("  [PASS] turnSimulator / planValidator / coachResponseParser 三层无意义交币硬拦截与缺费/连击豁免");
}

module.exports = async function testFullTextAndCoinGuard() {
  console.log("\n=== 60. 架构级全通道原文透传 + 0 费防回退 + 无意义交币硬拦截 ===");
  await testFullTextPassthroughAndCacheV3();
  testZeroCostAndCosmeticCoin();
  testPointlessCoinHardGuard();
};
