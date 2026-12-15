"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const { PowerLogParser } = require("../../../src/core/powerParser");
const { buildBoardSnapshot } = require("../../../src/core/boardSnapshot");
const { formatCardDynamicState } = require("../../../src/core/cardDynamicState");
const { enrichDiscoverCandidates, buildDiscoverPrompt } = require("../../../src/core/discoverCoach");
const { buildDiscoverSlots } = require("../../../src/core/slotAdvisor");
const { applyPlay } = require("../../../src/core/turnSettle");
const { tagCard, TAG_AOE, TAG_VALUE_CHAIN } = require("../../../src/core/cardRoleTagger");
const { orderPlays } = require("../../../src/core/turnOrderRules");
const { simulateFromTactical } = require("../../../src/core/turnSimulator");

const P = "D 04:38:40.6342119 GameState.DebugPrintPower() - ";
const C = "D 04:38:40.6405160 GameState.DebugPrintEntityChoices() - ";

function testDarkGiftAllLinksAndSlotStrip() {
  const parser = new PowerLogParser();
  const choices = [];
  parser.on("choice:start", (p) => choices.push(p));
  parser.feedLines([
    `${P}CREATE_GAME`,
    `${P}    Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]`,
    `${P}    Player EntityID=3 PlayerID=2 GameAccountId=[hi=1 lo=2]`,
    "D 04:36:39.950 GameState.DebugPrintGame() - PlayerID=1, PlayerName=Opp#1",
    "D 04:36:39.950 GameState.DebugPrintGame() - PlayerID=2, PlayerName=Me#2",
    `${P}FULL_ENTITY - Creating ID=69 CardID=HERO_07d`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=HERO`,
    `${P}    tag=HEALTH value=30`,
    `${P}FULL_ENTITY - Creating ID=57 CardID=HERO_02`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}    tag=CARDTYPE value=HERO`,
    `${P}    tag=HEALTH value=30`,
    `${P}TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_ACTION`,
    `${P}TAG_CHANGE Entity=GameEntity tag=TURN value=7`,
    `${P}TAG_CHANGE Entity=Me#2 tag=CURRENT_PLAYER value=1`,
    `${P}TAG_CHANGE Entity=Me#2 tag=RESOURCES value=4`,
    `${P}FULL_ENTITY - Creating ID=100 CardID=EDR_102t`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}    tag=CARDTYPE value=SPELL`,
    `${P}    tag=ZONE value=SETASIDE`,
    `${P}FULL_ENTITY - Creating ID=101 CardID=CORE_UNG_809`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}    tag=CARDTYPE value=MINION`,
    `${P}    tag=COST value=1`,
    `${P}    tag=ATK value=1`,
    `${P}    tag=HEALTH value=2`,
    `${P}    tag=ZONE value=SETASIDE`,
    `${P}FULL_ENTITY - Creating ID=102 CardID=CORE_DMF_067`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}    tag=CARDTYPE value=MINION`,
    `${P}    tag=COST value=2`,
    `${P}    tag=ATK value=2`,
    `${P}    tag=HEALTH value=3`,
    `${P}    tag=ZONE value=SETASIDE`,
    `${P}FULL_ENTITY - Creating ID=103 CardID=JAIL_457`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}    tag=CARDTYPE value=MINION`,
    `${P}    tag=COST value=4`,
    `${P}    tag=ATK value=3`,
    `${P}    tag=HEALTH value=3`,
    `${P}    tag=ZONE value=SETASIDE`,
    `${P}FULL_ENTITY - Creating ID=104 CardID=EDR_100t9`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}    tag=CARDTYPE value=SPELL`,
    `${P}    tag=IS_NIGHTMARE_BONUS value=1`,
    `${P}TAG_CHANGE Entity=101 tag=DARK_GIFT_ENTITY value=104`,
    `${P}FULL_ENTITY - Creating ID=105 CardID=EDR_100t6`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}    tag=CARDTYPE value=SPELL`,
    `${P}    tag=IS_NIGHTMARE_BONUS value=1`,
    `${P}TAG_CHANGE Entity=102 tag=DARK_GIFT_ENTITY value=105`,
    `${P}FULL_ENTITY - Creating ID=106 CardID=EDR_100t7`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}    tag=CARDTYPE value=SPELL`,
    `${P}    tag=IS_NIGHTMARE_BONUS value=1`,
    `${P}TAG_CHANGE Entity=103 tag=DARK_GIFT_ENTITY value=106`,
    `${C}id=3 Player=Me#2 TaskList=244 ChoiceType=GENERAL CountMin=1 CountMax=1`,
    `${C}  Source=[entityName=黑暗之赐 id=100 zone=SETASIDE zonePos=0 cardId=EDR_102t player=2]`,
    `${C}  Entities[0]=[entityName=火羽精灵 id=101 zone=SETASIDE zonePos=0 cardId=CORE_UNG_809 player=2]`,
    `${C}  Entities[1]=[entityName=奖品商贩 id=102 zone=SETASIDE zonePos=0 cardId=CORE_DMF_067 player=2]`,
    `${C}  Entities[2]=[entityName=被破解的安保机器人 id=103 zone=SETASIDE zonePos=0 cardId=JAIL_457 player=2]`,
    "D 04:38:42.693 ChoiceCardMgr.WaitThenShowChoices() - id=3 BEGIN",
  ]);
  parser.localPlayerId = 2;
  parser.phase = "IN_GAME";
  assert.strictEqual(choices.length, 1);

  const cardIdIndex = new Map([
    ["CORE_UNG_809", { cardId: "CORE_UNG_809", name: "火羽精灵", cost: 1, type: "M", atk: 1, hp: 2 }],
    ["CORE_DMF_067", { cardId: "CORE_DMF_067", name: "奖品商贩", cost: 2, type: "M", atk: 2, hp: 3 }],
    ["JAIL_457", { cardId: "JAIL_457", name: "被破解的安保机器人", cost: 4, type: "M", atk: 3, hp: 3 }],
  ]);
  const cardTextIndex = new Map([
    ["CORE_UNG_809", "战吼：将一张1/2的元素牌置入你的手牌。"],
    ["CORE_DMF_067", "战吼，亡语：每个玩家抽一张牌。"],
    ["JAIL_457", "预备。战吼：使你的其他随从获得+1/+1。"],
  ]);

  // cardIdIndex 与 cardTextIndex 故意不含 EDR_100t*，验证兜底字典自动透出具体词条。
  const enriched = enrichDiscoverCandidates(choices[0].cards, { cardIdIndex, entities: parser.entities, cardTextIndex });
  assert(enriched[0].bonusLabel.includes("回荡恐怖") && enriched[0].bonusLabel.includes("复生"));
  assert(enriched[1].bonusLabel.includes("梦境行者") && enriched[1].bonusLabel.includes("冲锋"));
  assert(enriched[2].bonusLabel.includes("粗暴唤醒") && enriched[2].bonusLabel.includes("两次"));

  const snapDiscover = buildBoardSnapshot(parser.getBoardState(), { cardIdIndex });
  const prompt = buildDiscoverPrompt({ boardSnapshot: snapDiscover, candidates: enriched, source: choices[0].source, cardTextIndex });
  assert(prompt.includes("黑暗之赐·粗暴唤醒") && prompt.includes("黑暗之赐·回荡恐怖"), "Prompt 必须含具体黑暗之赐内容");

  const slots = buildDiscoverSlots(choices[0].cards, { cardIdIndex, cardTextIndex, boardSnapshot: snapDiscover, entities: parser.entities });
  assert.strictEqual(slots[0].darkGiftTag, "满血复生");
  assert.strictEqual(slots[1].darkGiftTag, "冲锋");
  assert.strictEqual(slots[2].darkGiftTag, "双倍战吼");
  assert(slots[2].recommendScore > 0, "战吼+粗暴唤醒必须获得明显加分");

  // 验证 slotStrip.js 前端渲染出 .tag-dg
  const stripEl = { innerHTML: "", classList: { toggle() {} } };
  const sandbox = { document: { getElementById: () => stripEl }, window: {} };
  const stripCode = fs.readFileSync(path.join(process.cwd(), "src/renderer/slotStrip.js"), "utf8");
  vm.runInNewContext(`${stripCode}\nwindow.__render = render;`, sandbox);
  sandbox.window.__render({ kind: "discover", slots: slots.map((s, i) => ({ ...s, left: i * 100, width: 90 })) });
  assert(stripEl.innerHTML.includes("tag-dg") && stripEl.innerHTML.includes("双倍战吼"), "贴牌条应渲染黑暗之赐标签");

  // 选进手牌后挂载 EDR_100t7e 与 EXTRA_MINION_BATTLECRIES_BASE=1
  parser.feedLines([
    `${P}FULL_ENTITY - Creating ID=59 CardID=JAIL_457`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}    tag=CARDTYPE value=MINION`,
    `${P}    tag=COST value=4`,
    `${P}    tag=ATK value=3`,
    `${P}    tag=HEALTH value=3`,
    `${P}    tag=ZONE value=HAND`,
    `${P}    tag=HAS_DARK_GIFT value=1`,
    `${P}    tag=EXTRA_MINION_BATTLECRIES_BASE value=1`,
    `${P}FULL_ENTITY - Creating ID=107 CardID=EDR_100t7e`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}    tag=CARDTYPE value=ENCHANTMENT`,
    `${P}    tag=ATTACHED value=59`,
    `${P}    tag=IS_NIGHTMARE_BONUS value=1`,
    `${P}    tag=ZONE value=PLAY`,
  ]);
  const snapHand = buildBoardSnapshot(parser.getBoardState(), { cardIdIndex });
  const c59 = snapHand.me.hand.find((c) => c.id === 59);
  assert.strictEqual(c59.extraBattlecries, 1);
  const dyn = formatCardDynamicState(c59, c59.base, (id) => cardTextIndex.get(id) || "");
  assert(dyn.includes("黑暗之赐:粗暴唤醒/本随从的战吼会触发两次"), `手牌动态状态应含粗暴唤醒效果，实际: ${dyn}`);
  console.log("  [PASS] 黑暗之赐全链路字典/Prompt/贴牌条/EXTRA_MINION_BATTLECRIES_BASE");
}

function testSymmetricAoeAndOrder() {
  const ct = new Map([
    ["TIME_215", "对所有随从造成1点伤害。获取一张静电震击。"],
    ["BE_870", "战吼：发现一张元素牌。"],
  ]);
  const tagged = tagCard({ cardId: "TIME_215", cost: 2, type: "S", text: ct.get("TIME_215") });
  assert(tagged.tags.includes(TAG_AOE) && tagged.tags.includes(TAG_VALUE_CHAIN), "雷霆动地必须同时带 AOE 与 VALUE_CHAIN");

  const st = {
    mana: 5,
    spellPower: 0,
    locationsCount: 0,
    rightmostLocationPos: 0,
    _cardTextIndex: ct,
    me: { hp: 30, armor: 0, minions: [{ id: "m1", name: "哀嚎蒸汽", atk: 1, hp: 1 }, { id: "m2", name: "梦魇之王萨维斯", atk: 4, hp: 4 }] },
    opp: { hp: 30, armor: 0, minions: [{ id: "e1", name: "小鬼", atk: 2, hp: 1 }] },
    hand: [{ entityId: "h1", cardId: "TIME_215", name: "雷霆动地", cost: 2 }],
  };
  applyPlay(st, { cardId: "TIME_215", name: "雷霆动地", cost: 2, type: "S" });
  assert.strictEqual(st.me.minions.length, 1, "1/1友军必须被雷霆动地自伤致死");
  assert.strictEqual(st.me.minions[0].hp, 3, "4/4友军必须被雷霆动地扣成3血");
  assert.strictEqual(st.opp.minions.length, 0);

  const stAllChars = {
    mana: 5,
    spellPower: 0,
    locationsCount: 0,
    rightmostLocationPos: 0,
    me: { hp: 20, armor: 1, minions: [{ id: "m1", name: "随从", atk: 2, hp: 2 }] },
    opp: { hp: 20, armor: 0, minions: [] },
    hand: [],
  };
  applyPlay(stAllChars, { cardId: "CORE_CS2_062", name: "地狱烈焰", cost: 3, type: "S" });
  assert.strictEqual(stAllChars.me.armor, 0);
  assert.strictEqual(stAllChars.me.hp, 18, "all_characters AOE 必须伤及我方英雄");
  assert.strictEqual(stAllChars.opp.hp, 17);

  const ord1 = orderPlays(
    [{ cardId: "BE_870", name: "癫狂元素", cost: 3, type: "M" }, { cardId: "TIME_215", name: "雷霆动地", cost: 2, type: "S" }],
    { handSize: 7, cardTextIndex: ct }
  );
  assert.strictEqual(ord1[0].cardId, "TIME_215", "对称 AOE 必须排在癫狂元素之前");

  const ord2 = orderPlays(
    [{ cardId: "WISP", name: "小精灵", cost: 1, type: "M" }, { cardId: "TIME_215", name: "雷霆动地", cost: 2, type: "S" }],
    { handSize: 7, cardTextIndex: ct }
  );
  assert.strictEqual(ord2[0].cardId, "TIME_215", "对称 AOE 必须先于低费白板随从打出");

  const ord3 = orderPlays(
    [{ cardId: "SP", name: "狗头人地卜师", cost: 2, type: "M", spellPower: 1 }, { cardId: "TIME_215", name: "雷霆动地", cost: 2, type: "S" }],
    { handSize: 7, cardTextIndex: ct }
  );
  assert.strictEqual(ord3[0].cardId, "SP", "提供法强的随从可先下再放 AOE");
  console.log("  [PASS] 对称 AOE 自伤结算 + 获取一张补标 + 先清后下排序");
}

function testT5ZeeAndT9NoHold() {
  const ct = new Map([
    ["CATA_722", "战吼：兆示。"],
    ["BE_870", "战吼：发现一张元素牌。"],
    ["TIME_215", "对所有随从造成1点伤害。获取一张静电震击。"],
    ["CATA_153", "巨型+2 突袭。风怒。战吼：获取2张法力值消耗等同于本随从攻击力的随从牌。"],
    ["JAIL_850", "战吼：发现一张随从牌。"],
    ["CORE_KAR_061", "嘲讽。战吼：抽取野兽、龙牌和鱼人牌各一张。"],
  ]);

  const snap5 = {
    active: true,
    isMyTurn: true,
    mana: { avail: 5, max: 5, oppMax: 4 },
    me: {
      hp: 30,
      armor: 0,
      heroPower: { cardId: "JAIL_800hp2", name: "兹伊的力量", cost: 0, scriptDataNum1: 5 },
      minions: [{ id: "s1", name: "梦魇之王萨维斯", atk: 4, hp: 4, rem: 1 }, { id: "s2", name: "哀嚎蒸汽", atk: 1, hp: 1, rem: 1 }],
      hand: [
        { id: "h1", cardId: "CATA_722", name: "末世特使", cost: 5, type: "M", atk: 5, hp: 4, taunt: true },
        { id: "h2", cardId: "BE_870", name: "癫狂元素", cost: 3, type: "M", atk: 2, hp: 2 },
        { id: "h3", cardId: "TIME_215", name: "雷霆动地", cost: 2, type: "S" },
      ],
    },
    opp: { hp: 27, armor: 0, handCount: 5, minions: [{ id: "o1", name: "小鬼马仔", atk: 2, hp: 5, taunt: true }] },
  };
  const tac5 = {
    playSuggestion: {
      summary: "癫狂元素+雷霆动地",
      plan: { plays: [{ cardId: "BE_870", name: "癫狂元素", cost: 3, type: "M" }, { cardId: "TIME_215", name: "雷霆动地", cost: 2, type: "S" }] },
    },
  };
  const sim5 = simulateFromTactical(snap5, tac5, { cardTextIndex: ct, oppContext: { oppNextMana: 5, oppHandCount: 5 } });
  assert.strictEqual(sim5.bestLine.plays[0].cardId, "CATA_722", `T5 兹伊5/5 必须优先推荐末世特使，实际 ${JSON.stringify(sim5.bestLine.plays)}`);

  const snap9 = {
    active: true,
    isMyTurn: true,
    mana: { avail: 9, max: 9, oppMax: 8 },
    me: {
      hp: 24,
      armor: 0,
      heroPower: { cardId: "JAIL_800hp2", name: "兹伊的力量", cost: 0, scriptDataNum1: 5 },
      minions: [],
      hand: [
        { id: "a1", cardId: "CATA_153", name: "奥拉基尔，风暴之主", cost: 7, type: "M", atk: 2, hp: 8 },
        { id: "a2", cardId: "JAIL_850", name: "典狱官玛维", cost: 2, type: "M", atk: 1, hp: 3 },
        { id: "a3", cardId: "CORE_KAR_061", name: "馆长", cost: 5, type: "M", atk: 4, hp: 6, taunt: true },
        { id: "a4", cardId: "TIME_215", name: "雷霆动地", cost: 2, type: "S" },
      ],
    },
    opp: {
      hp: 20,
      armor: 0,
      handCount: 8,
      minions: [
        { id: "g1", name: "小鬼奶奶", atk: 8, hp: 8, taunt: true },
        { id: "g2", name: "小鬼奶奶", atk: 8, hp: 8, taunt: true },
      ],
    },
  };
  const tac9 = {
    playSuggestion: {
      summary: "玛维+雷霆动地+馆长",
      plan: {
        plays: [
          { cardId: "JAIL_850", name: "典狱官玛维", cost: 2, type: "M" },
          { cardId: "TIME_215", name: "雷霆动地", cost: 2, type: "S" },
          { cardId: "CORE_KAR_061", name: "馆长", cost: 5, type: "M" },
        ],
      },
    },
  };
  const sim9 = simulateFromTactical(snap9, tac9, { cardTextIndex: ct, oppContext: { oppNextMana: 9, oppHandCount: 8 } });
  assert(sim9 && sim9.bestLine.plays.length > 0, "T9 高压下严禁 hold 空过");
  assert(sim9.bestLine.plays.some((p) => p.cardId === "CATA_153"), "T9 应选出巨型奥拉基尔解大墙");
  console.log("  [PASS] T5 兹伊5/5 末世特使 + T9 禁空过选奥拉基尔");
}

async function run() {
  console.log("\n[70] 黑暗之赐全链路 / 对称AOE自伤牌序 / 高压禁空过与兹伊5/5");
  testDarkGiftAllLinksAndSlotStrip();
  testSymmetricAoeAndOrder();
  testT5ZeeAndT9NoHold();
}

module.exports = run;
