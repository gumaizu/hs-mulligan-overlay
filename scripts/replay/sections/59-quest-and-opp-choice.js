"use strict";

const fs = require("fs");
const path = require("path");
const { assert, PowerLogParser } = require("../helpers");
const { buildBoardSnapshot } = require("../../../src/core/boardSnapshot");
const { buildDiscoverPrompt, MAX_DISCOVER_PROMPT_CHARS } = require("../../../src/core/discoverCoach");
const { buildCoachPrompt } = require("../../../src/core/aiCoach");
const { buildFreePlanPrompt, MAX_FREE_PROMPT_CHARS } = require("../../../src/core/freePlan");

/**
 * 59. 任务牌进度/条件注入 + 任务法调优（防爆牌/减费/攻略纠偏）+ 对手发现过滤。
 */

const P = "D 03:28:08.0484335 GameState.DebugPrintPower() - ";
const C = "D 03:30:57.6386980 GameState.DebugPrintEntityChoices() - ";

function makeMatchBaseLines() {
  return [
    `${P}CREATE_GAME`,
    `${P}    GameEntity EntityID=1`,
    `${P}    Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]`,
    `${P}        tag=HERO_ENTITY value=6`,
    `${P}    Player EntityID=3 PlayerID=2 GameAccountId=[hi=2 lo=2]`,
    `${P}        tag=HERO_ENTITY value=7`,
    "D 03:24:33.0000000 GameState.DebugPrintGame() - PlayerID=1, PlayerName=PlayerOne#1234",
    "D 03:24:33.0000000 GameState.DebugPrintGame() - PlayerID=2, PlayerName=OpponentAI",
    `${P}FULL_ENTITY - Creating ID=6 CardID=HERO_08`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=HERO`,
    `${P}    tag=HEALTH value=30`,
    `${P}    tag=ZONE value=PLAY`,
    `${P}FULL_ENTITY - Creating ID=7 CardID=HERO_05`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}    tag=CARDTYPE value=HERO`,
    `${P}    tag=HEALTH value=30`,
    `${P}    tag=ZONE value=PLAY`,
    `${P}TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_READY`,
    `${P}TAG_CHANGE Entity=GameEntity tag=TURN value=6`,
    `${P}TAG_CHANGE Entity=PlayerOne#1234 tag=CURRENT_PLAYER value=1`,
    `${P}TAG_CHANGE Entity=PlayerOne#1234 tag=RESOURCES value=6`,
    `${P}TAG_CHANGE Entity=PlayerOne#1234 tag=RESOURCES_USED value=2`,
  ];
}

function testQuestProgressAndPrompts() {
  const parser = new PowerLogParser();
  for (const line of makeMatchBaseLines()) parser.feedLine(line);
  parser.localPlayerId = 1;
  parser.opponentPlayerId = 2;
  parser.phase = "IN_GAME";
  parser.mainGameStarted = true;

  // 主任务 TLC_460（禁忌序列 3/8）+ 支线 TLC_EVENT_400（围攻城门 1/3）同时在 SECRET 区
  const questLines = [
    `${P}FULL_ENTITY - Creating ID=40 CardID=TLC_EVENT_400`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=SPELL`,
    `${P}    tag=QUEST_PROGRESS_TOTAL value=3`,
    `${P}    tag=ZONE value=SECRET`,
    `${P}TAG_CHANGE Entity=40 tag=QUEST_PROGRESS value=1`,
    `${P}FULL_ENTITY - Creating ID=4 CardID=TLC_460`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=SPELL`,
    `${P}    tag=QUEST value=1`,
    `${P}    tag=QUEST_PROGRESS_TOTAL value=8`,
    `${P}    tag=ZONE value=SECRET`,
    `${P}TAG_CHANGE Entity=4 tag=QUEST_PROGRESS value=3`,
  ];
  for (const line of questLines) parser.feedLine(line);

  // 手牌放 9 张牌（含已减费的 乱翻库存 0费原3费 + 波涛形塑），触发防爆牌与减费联动提示
  const handCards = [
    { id: 101, cardId: "TIME_701", cost: 2 },
    { id: 102, cardId: "TLC_365", cost: 0 },
    { id: 103, cardId: "CS2_024", cost: 2 },
    { id: 104, cardId: "CS2_029", cost: 4 },
    { id: 105, cardId: "BE_150", cost: 2 },
    { id: 106, cardId: "TLC_435", cost: 1 },
    { id: 107, cardId: "EDR_872", cost: 1 },
    { id: 108, cardId: "TIME_857", cost: 4 },
    { id: 109, cardId: "TLC_461", cost: 2 },
  ];
  for (let i = 0; i < handCards.length; i++) {
    const h = handCards[i];
    parser.feedLine(`${P}FULL_ENTITY - Creating ID=${h.id} CardID=${h.cardId}`);
    parser.feedLine(`${P}    tag=CONTROLLER value=1`);
    parser.feedLine(`${P}    tag=CARDTYPE value=SPELL`);
    parser.feedLine(`${P}    tag=COST value=${h.cost}`);
    parser.feedLine(`${P}    tag=ZONE value=HAND`);
    parser.feedLine(`${P}    tag=ZONE_POSITION value=${i + 1}`);
  }

  const bs = parser.getBoardState();
  assert(
    Array.isArray(bs.activeQuestDetails) &&
      bs.activeQuestDetails.length === 2 &&
      bs.activeQuestDetails[0].cardId === "TLC_460" &&
      bs.activeQuestDetails[0].progress === 3 &&
      bs.activeQuestDetails[0].total === 8 &&
      bs.activeQuestDetails[1].cardId === "TLC_EVENT_400" &&
      bs.activeQuestDetails[1].progress === 1 &&
      bs.activeQuestDetails[1].isSideQuest === true,
    `任务细节与主/支线排序解析异常: ${JSON.stringify(bs.activeQuestDetails)}`
  );

  const cardIdIndex = new Map([
    ["TLC_460", { cardId: "TLC_460", name: "禁忌序列", cost: 1, type: "S" }],
    ["TLC_EVENT_400", { cardId: "TLC_EVENT_400", name: "围攻城门", cost: 1, type: "S" }],
    ["TIME_701", { cardId: "TIME_701", name: "波涛形塑", cost: 2, type: "S" }],
    ["TLC_365", { cardId: "TLC_365", name: "乱翻库存", cost: 3, type: "S" }],
    ["CS2_024", { cardId: "CS2_024", name: "寒冰箭", cost: 2, type: "S" }],
    ["CS2_029", { cardId: "CS2_029", name: "火球术", cost: 4, type: "S" }],
    ["BE_150", { cardId: "BE_150", name: "线圈携载机", cost: 2, type: "M" }],
    ["TLC_435", { cardId: "TLC_435", name: "地窟地图", cost: 1, type: "S" }],
    ["EDR_872", { cardId: "EDR_872", name: "生命火花", cost: 1, type: "S" }],
    ["TIME_857", { cardId: "TIME_857", name: "操控时间", cost: 4, type: "S" }],
    ["TLC_461", { cardId: "TLC_461", name: "拾荒清道夫", cost: 2, type: "M" }],
  ]);
  const cardTextIndex = new Map([
    ["TLC_460", "<b>任务：</b><b>发现</b>8张牌。<b>奖励：</b>源生之石。"],
    ["TLC_EVENT_400", "<b>支线任务：</b>消耗8点法力值。"],
    ["TIME_701", "从你的牌库中发现一张牌。将其余选项置于牌库底。"],
    ["TLC_365", "对一个随从造成3点伤害。如果你在本回合中发现过，则本牌的法力值消耗为（0）点。"],
    ["BE_150", "战吼：发现一张法术牌并置于你的牌库顶，其法力值消耗减少（2）点。"],
  ]);

  const snap = buildBoardSnapshot(bs, { cardIdIndex });
  assert(
    snap.me.activeQuestDetails[0].name === "禁忌序列" &&
      snap.me.activeQuestDetails[0].progress === 3 &&
      snap.me.activeQuestDetails[0].total === 8,
    "boardSnapshot 必须保留任务中文名与实时进度"
  );

  // 1) 发现 Prompt
  const discPrompt = buildDiscoverPrompt({
    boardSnapshot: snap,
    candidates: [
      { cost: 4, costLabel: "4费", name: "黑翼实验品", typeLabel: "随从", effect: "亡语：获取一张法力值消耗为(2)的法术" },
      { cost: 2, costLabel: "2费", name: "波涛形塑", typeLabel: "法术", effect: "从你的牌库中发现一张牌" },
      { cost: 3, costLabel: "3费", name: "冰冻药水", typeLabel: "法术", effect: "冻结一个随从" },
    ],
    deckName: "任务法",
    cardTextIndex,
  });
  assert(discPrompt.includes("【当前任务】禁忌序列 (3/8)：任务：发现8张牌。奖励：源生之石。"), `发现 Prompt 缺任务进度:\n${discPrompt}`);
  assert(discPrompt.includes("普通法术/随机衍生（如亡语给法术）均不计入"), "发现 Prompt 缺任务条件硬约束");
  assert(discPrompt.includes("【防爆牌】当前手牌 9/10"), "发现 Prompt 缺手牌 >= 8 防爆牌警告");
  assert(discPrompt.length <= MAX_DISCOVER_PROMPT_CHARS, `发现 Prompt 超预算: ${discPrompt.length}`);

  // 2) 主教练 Prompt
  const playPrompt = buildCoachPrompt({
    boardSnapshot: snap,
    tactical: { hasLethal: false, playSuggestion: { summary: "波涛形塑", steps: ["打出 波涛形塑"] } },
    deckName: "任务法",
    cardTextIndex,
  });
  assert(playPrompt.includes("【当前任务】禁忌序列 (3/8)"), "主教练 Prompt 必须注入任务进度");
  assert(playPrompt.includes("普通法术/随机衍生（如亡语给法术）均不计入"), "主教练 Prompt 必须注入任务条件硬约束");
  assert(playPrompt.includes("【防爆牌】当前手牌 9/10"), "主教练 Prompt 必须注入防爆牌提示");
  assert(playPrompt.includes("【减费联动】"), "主教练 Prompt 必须注入减费联动提示");

  // 3) 自由规划 Prompt
  const freePrompt = buildFreePlanPrompt({
    boardSnapshot: snap,
    deckName: "任务法",
    cardTextIndex,
  });
  assert(freePrompt.includes("【当前任务】禁忌序列 (3/8)"), "自由规划 Prompt 必须注入任务进度");
  assert(freePrompt.includes("手牌 9/10"), "自由规划【局面】必须显示手牌数");
  assert(freePrompt.includes("0费(原3费)"), "自由规划手牌必须标注减费差量");
  assert(freePrompt.includes("从你的牌库中发现一张牌。将其余选项置于牌库底。"), "波涛形塑完整效果不得截断");
  assert(freePrompt.includes("法力值消耗为（0）点"), "乱翻库存核心减费条件不得截断");
  assert(freePrompt.includes("【防爆牌】当前手牌 9/10"), "自由规划必须注入防爆牌提示");
  assert(freePrompt.length <= MAX_FREE_PROMPT_CHARS, `自由规划 Prompt 超预算: ${freePrompt.length}`);

  // 4) data/playbooks.json 任务法攻略去毒校验
  const playbooks = JSON.parse(fs.readFileSync(path.join(__dirname, "../../../data/playbooks.json"), "utf8"));
  const mageQuest = (playbooks.playbooks || []).find((x) => x && x.id === "mage-quest");
  assert(mageQuest && !JSON.stringify(mageQuest).includes("低费法术与发现做完"), "mage-quest 攻略不能再误导称低费法术做任务");
  assert(JSON.stringify(mageQuest).includes("普通法术不推进发现类任务"), "mage-quest 攻略应明确普通法术不推进发现任务");

  console.log("  [PASS] 任务进度注入 + 任务硬约束 + 防爆牌/减费联动 + 波涛形塑不截断 + playbooks 去毒");
}

function testOpponentDiscoverFiltered() {
  const parser = new PowerLogParser();
  const choiceStarts = [];
  const discoverStarts = [];
  parser.on("choice:start", (p) => choiceStarts.push(p));
  parser.on("discover:start", (s) => discoverStarts.push(s));

  for (const line of makeMatchBaseLines()) parser.feedLine(line);
  parser.localPlayerId = 1;
  parser.opponentPlayerId = 2;
  parser.phase = "IN_GAME";
  parser.mainGameStarted = true;

  // 真实 03:30 穿透案例：对手(player=2, OpponentAI) 发现前先通过 SHOW_ENTITY 揭露了 3 个选项的 cardId
  const oppRevealedDiscover = [
    `${P}FULL_ENTITY - Creating ID=161 CardID=`,
    `${P}    tag=ZONE value=SETASIDE`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}SHOW_ENTITY - Updating Entity=161 CardID=UNG_999t7`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}    tag=CARDTYPE value=SPELL`,
    `${P}    tag=ZONE value=SETASIDE`,
    `${P}FULL_ENTITY - Creating ID=160 CardID=`,
    `${P}    tag=ZONE value=SETASIDE`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}SHOW_ENTITY - Updating Entity=160 CardID=UNG_999t5`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}    tag=CARDTYPE value=SPELL`,
    `${P}    tag=ZONE value=SETASIDE`,
    `${P}FULL_ENTITY - Creating ID=159 CardID=`,
    `${P}    tag=ZONE value=SETASIDE`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}SHOW_ENTITY - Updating Entity=159 CardID=UNG_999t10`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}    tag=CARDTYPE value=SPELL`,
    `${P}    tag=ZONE value=SETASIDE`,
    `${C}id=15 Player=OpponentAI TaskList=389 ChoiceType=GENERAL CountMin=1 CountMax=1`,
    `${C}  Source=[entityName=UNKNOWN ENTITY [cardType=INVALID] id=141 zone=HAND zonePos=5 cardId= player=2]`,
    `${C}  Entities[0]=[entityName=UNKNOWN ENTITY [cardType=INVALID] id=161 zone=SETASIDE zonePos=0 cardId= player=2]`,
    `${C}  Entities[1]=[entityName=UNKNOWN ENTITY [cardType=INVALID] id=160 zone=SETASIDE zonePos=0 cardId= player=2]`,
    `${C}  Entities[2]=[entityName=UNKNOWN ENTITY [cardType=INVALID] id=159 zone=SETASIDE zonePos=0 cardId= player=2]`,
    "D 03:30:57.6386980 ChoiceCardMgr.WaitThenShowChoices() - id=15 WAIT for taskList 389",
  ];
  for (const line of oppRevealedDiscover) parser.feedLine(line);
  assert(choiceStarts.length === 0, "对手回合 REVEALED 发现绝不能触发 choice:start");
  assert(discoverStarts.length === 0, "对手回合 REVEALED 发现绝不能触发 discover:start");
  assert(parser.getState().discoverCards.length === 0, "对手发现后 discoverCards 必须为空");
  assert(parser.players.get(1).name === "PlayerOne#1234", "对手发现不得污染我方玩家名映射");

  // 即使极端日志在对手选择里带了明文 cardId，归属校验也必须拦下
  const oppInlineDiscover = [
    `${C}id=16 Player=OpponentAI TaskList=395 ChoiceType=GENERAL CountMin=1 CountMax=1`,
    `${C}  Source=[entityName=未知来源 id=142 zone=PLAY zonePos=0 cardId=TLC_246 player=2]`,
    `${C}  Entities[0]=[entityName=火球术 id=170 zone=SETASIDE zonePos=0 cardId=CS2_029 player=2]`,
    `${C}  Entities[1]=[entityName=寒冰箭 id=171 zone=SETASIDE zonePos=0 cardId=CS2_024 player=2]`,
    `${C}  Entities[2]=[entityName=奥术智慧 id=172 zone=SETASIDE zonePos=0 cardId=CS2_023 player=2]`,
    "D 03:31:02.0000000 ChoiceCardMgr.WaitThenShowChoices() - id=16 WAIT for taskList 395",
  ];
  for (const line of oppInlineDiscover) parser.feedLine(line);
  assert(choiceStarts.length === 0 && discoverStarts.length === 0, "归属为对手的明文发现也必须过滤");

  // 紧接着我方正常发现必须照常触发
  const localDiscover = [
    `${C}id=17 Player=PlayerOne#1234 TaskList=400 ChoiceType=GENERAL CountMin=1 CountMax=1`,
    `${C}  Source=[entityName=波涛形塑 id=101 zone=PLAY zonePos=0 cardId=TIME_701 player=1]`,
    `${C}  Entities[0]=[entityName=火球术 id=180 zone=SETASIDE zonePos=0 cardId=CS2_029 player=1]`,
    `${C}  Entities[1]=[entityName=寒冰箭 id=181 zone=SETASIDE zonePos=0 cardId=CS2_024 player=1]`,
    `${C}  Entities[2]=[entityName=奥术智慧 id=182 zone=SETASIDE zonePos=0 cardId=CS2_023 player=1]`,
    "D 03:31:05.0000000 ChoiceCardMgr.WaitThenShowChoices() - id=17 WAIT for taskList 400",
  ];
  for (const line of localDiscover) parser.feedLine(line);
  assert(choiceStarts.length === 1 && discoverStarts.length === 1, "过滤对手后，我方发现必须正常触发");
  console.log("  [PASS] 对手隐藏/明文发现严格过滤 + 我方发现零影响");
}

module.exports = async function testQuestAndOppChoice() {
  console.log("\n=== 59. 任务进度/硬约束注入 + 任务法调优 + 对手发现过滤 ===");
  testQuestProgressAndPrompts();
  testOpponentDiscoverFiltered();
};
