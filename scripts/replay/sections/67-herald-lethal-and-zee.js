"use strict";

const { assert, fs, os, path } = require("../helpers");
const { evaluateBoard, buildBoardSnapshot } = require("../../../src/core/tacticalEngine");
const { simulateTurnLines, simulateFromTactical, LETHAL_SCORE } = require("../../../src/core/turnSimulator");
const { detectGameBlunder } = require("../../../src/core/blunderDetector");
const { buildFreePlanPrompt } = require("../../../src/core/freePlan");
const { getCardEffectText } = require("../../../src/core/cardTextIndex");
const { heroPowerBrief, isPassiveHeroPower } = require("../../../src/core/heroPowerBrief");
const { planTurnPlay } = require("../../../src/core/playAdvisor");
const {
  ZEE_WASTE_PENALTY,
  ZEE_OPP_DRAW_PENALTY,
  buildOrderContext,
  orderPlays,
  zeeDoubleBattlecryPenalty,
} = require("../../../src/core/turnOrderRules");
const { createBlunderLoop } = require("../../../src/main/blunderWiring");

function mkMinion(id, pos, cardId, name, atk, hp, extra = {}) {
  return {
    id,
    zonePos: pos,
    pos,
    cardId,
    entityName: name,
    name,
    atk,
    health: hp,
    damage: 0,
    exhausted: false,
    justPlayed: false,
    ...extra,
  };
}

module.exports = async function testHeraldLethalAndZee() {
  console.log("\n=== 67. 萨满兆示加攻斩杀 + 兹伊5/5修正 + 对称过牌避让 + 被动技能过滤 ===");

  const cardTextIndex = new Map([
    ["CATA_497", "战吼：兆示。随机对所有敌方随从造成伤害。"],
    ["CATA_565", "嘲讽。战吼：兆示。"],
    ["CATA_999", "兆示。"],
    ["CORE_DMF_067", "战吼，亡语：每个玩家抽一张牌。"],
    ["DINO_411", "战吼：将两张牌置入你的手牌。"],
  ]);
  const cardIdIndex = new Map([
    ["CATA_497", { name: "奥卓克希昂", cost: 6, type: "M" }],
    ["CATA_565", { name: "天空之墙哨兵", cost: 2, type: "M" }],
    ["CATA_565t", { name: "奥拉基尔的士兵", cost: 2, type: "M" }],
    ["CATA_999", { name: "狂风祈求", cost: 2, type: "S" }],
    ["JAIL_800hp2", { name: "兹伊的力量", cost: 0, type: "HP" }],
    ["CORE_DMF_067", { name: "奖品商贩", cost: 2, type: "M" }],
    ["DINO_411", { name: "神圣布蛋者", cost: 2, type: "M" }],
  ]);

  // 1) T6 脱敏现场：5 怪 13 攻、敌 15 血、已兆示 3 次士兵 +2 攻、手牌奥卓克希昂
  {
    const myMinions = [
      mkMinion(101, 1, "CATA_565", "天空之墙哨兵", 2, 1, { taunt: true }),
      mkMinion(102, 2, "CATA_565t", "奥拉基尔的士兵", 2, 4, {
        scriptDataNum1: 2,
        enchantments: [{ cardId: "CATA_153e", scriptDataNum1: 2 }],
      }),
      mkMinion(103, 3, "UNG_999", "末世特使", 7, 3),
      mkMinion(104, 4, "UNG_809t1", "烈焰元素", 1, 1),
      mkMinion(105, 5, "DINO_411", "神圣布蛋者", 1, 1),
    ];
    const hand = [
      { id: 201, cardId: "CATA_497", entityName: "奥卓克希昂", cost: 6, cardType: "MINION", atk: 6, health: 7 },
    ];
    const boardState = {
      active: true,
      isMyTurn: true,
      turn: 11,
      displayTurn: 6,
      availableMana: 6,
      resources: 6,
      spellPower: 0,
      heraldCount: 3,
      heraldAtkBonus: 2,
      friendlyHero: { id: 1, health: 22, damage: 0, armor: 0, atk: 0, classEnum: "SHAMAN" },
      opponentHero: { id: 2, health: 15, damage: 0, armor: 0, atk: 0 },
      friendlyHeroPower: { id: 3, cardId: "JAIL_800hp2", entityName: "兹伊的力量", cost: 0, scriptDataNum1: 5 },
      friendlyMinions: myMinions,
      opponentMinions: [],
      friendlyLocations: [],
      friendlyHand: hand,
    };

    const tac = evaluateBoard(boardState, { cardIdIndex, cardTextIndex });
    assert(tac.hasLethal === true, `T6 应判兆示斩杀，实际：${JSON.stringify(tac)}`);
    assert(tac.maxTotalDamage >= 15, `T6 总伤应 >= 15，实际：${tac.maxTotalDamage}`);
    assert(
      tac.lethalSteps.some((s) => s.includes("放在 天空之墙哨兵 左侧") && s.includes("+2攻")),
      `斩杀步骤应指明左侧站位与 +2 攻，实际：${JSON.stringify(tac.lethalSteps)}`
    );

    const snap = buildBoardSnapshot(boardState, { cardIdIndex });
    const sim = simulateTurnLines(
      snap,
      [{ id: "oz", label: "奥卓克希昂", plays: [{ id: 201, entityId: "201", cardId: "CATA_497", name: "奥卓克希昂", cost: 6, type: "M", atk: 6, hp: 7 }], attack: "face" }],
      { cardTextIndex }
    );
    assert(sim && sim.oppEffectiveHp <= 0 && sim.score >= LETHAL_SCORE, `模拟器应走出15伤斩杀，实际：${JSON.stringify(sim)}`);

    // blunderDetector 同源抓捕 missed_lethal
    const missed = detectGameBlunder(
      {
        matchKey: "t6-herald",
        mySlug: "cthun-shaman",
        oppSlug: "ramp-druid",
        oppCls: "德鲁伊",
        result: "loss",
        finalTurn: 7,
        turns: [{ turn: 6, boardSnapshot: snap, tactical: tac, actualPlays: [], oppSurvived: true }],
      },
      { cardTextIndex }
    );
    assert(missed && missed.kind === "missed_lethal", `T6 漏斩应被抓捕，实际：${JSON.stringify(missed)}`);

    // freePlan 动态透出 +2 攻、CATA_565t 本地文本兜底、算术行不再报差 2
    assert(getCardEffectText("CATA_565t", new Map()).includes("+1"), "CATA_565t 应有本地兜底文本");
    const prompt = buildFreePlanPrompt({ boardSnapshot: snap, tactical: tac, cardTextIndex });
    assert(prompt.includes("相邻随从+2攻"), `Prompt 应透出场上士兵+2攻：${prompt}`);
    assert(prompt.includes("相邻+2攻，兆示4次升级"), `Prompt 应动态透出兆示+2攻：${prompt}`);
    assert(!prompt.includes("差2"), `算术行不应误导差2：${prompt}`);
  }

  // 2) 空位边界（6 怪随从兆示不加攻 vs 6 怪法术兆示给最右随从加攻 + 风怒倍率）
  {
    const sixMinions = [1, 2, 3, 4, 5, 6].map((i) => mkMinion(100 + i, i, "UNG_001", `怪${i}`, 2, 2));
    const sixMinionBoard = {
      active: true,
      isMyTurn: true,
      availableMana: 6,
      resources: 6,
      heraldCount: 3,
      heraldAtkBonus: 2,
      friendlyHero: { id: 1, health: 25, damage: 0, armor: 0, classEnum: "SHAMAN" },
      opponentHero: { id: 2, health: 14, damage: 0, armor: 0 },
      friendlyMinions: sixMinions,
      opponentMinions: [],
      friendlyLocations: [],
      friendlyHand: [{ id: 201, cardId: "CATA_497", entityName: "奥卓克希昂", cost: 6, cardType: "MINION", atk: 6, health: 7 }],
    };
    const noRoomTac = evaluateBoard(sixMinionBoard, { cardIdIndex, cardTextIndex });
    assert(noRoomTac.hasLethal === false, "6 怪打随从兆示只能占第7格，召不出士兵不应判斩杀");

    // 6 怪时打法术兆示，最右风怒怪（rem=2）吃 +2 攻 => +4 伤：12 + 4 = 16 刚好斩 15 血
    const sixWithWindfury = sixMinions.map((m, idx) => (idx === 5 ? { ...m, windfury: 1 } : m));
    const spellBoard = {
      ...sixMinionBoard,
      opponentHero: { id: 2, health: 16, damage: 0, armor: 0 },
      friendlyMinions: sixWithWindfury,
      friendlyHand: [{ id: 202, cardId: "CATA_999", entityName: "狂风祈求", cost: 2, cardType: "SPELL" }],
    };
    const spellTac = evaluateBoard(spellBoard, { cardIdIndex, cardTextIndex });
    assert(spellTac.hasLethal === true && spellTac.maxTotalDamage === 18, `6怪法术兆示给最右风怒怪加攻应18伤斩杀（14基础+2×2风怒=18），实际 ${spellTac.maxTotalDamage}`);
  }

  // 3) 兹伊进度 5/5 触发、4/5 不误触发
  {
    const brief4 = heroPowerBrief({ name: "兹伊的力量", scriptDataNum1: 4 });
    const brief5 = heroPowerBrief({ name: "兹伊的力量", scriptDataNum1: 5 });
    assert(brief4.includes("进度4/5") && !brief4.includes("下张随从双倍战吼"), `4/5 不得发就绪警告：${brief4}`);
    assert(brief5.includes("进度5/5") && brief5.includes("下张随从双倍战吼"), `5/5 必须发就绪警告：${brief5}`);

    const snap4 = { me: { hp: 25, armor: 0, heroPower: { cardId: "JAIL_800hp2", scriptDataNum1: 4 } } };
    const snap5 = { me: { hp: 25, armor: 0, heroPower: { cardId: "JAIL_800hp2", scriptDataNum1: 5 } } };
    assert(zeeDoubleBattlecryPenalty([{ type: "M", cost: 2, cardId: "X1" }], snap4) === 0, "4/5 不得惩罚");
    assert(zeeDoubleBattlecryPenalty([{ type: "M", cost: 2, cardId: "X1" }], snap5) === ZEE_WASTE_PENALTY, "5/5 杂毛必须重罚");
  }

  // 4) 兹伊 5/5 同回合奖品商贩 + 神圣布蛋者：手牌 <8 优先布蛋者，>=8 允许爆牌
  {
    const vendor = { id: "v1", cardId: "CORE_DMF_067", name: "奖品商贩", cost: 2, type: "M" };
    const egg = { id: "e1", cardId: "DINO_411", name: "神圣布蛋者", cost: 2, type: "M" };
    const mkZeeSnap = (oppHandCount) => ({
      mana: { avail: 6, max: 6 },
      me: {
        hp: 25,
        armor: 0,
        hand: [vendor, egg],
        heroPower: { cardId: "JAIL_800hp2", scriptDataNum1: 5 },
      },
      opp: { hp: 25, armor: 0, handCount: oppHandCount, minions: [] },
    });

    const ctxLow = buildOrderContext(mkZeeSnap(5), { cardTextIndex });
    const orderedLow = orderPlays([vendor, egg], ctxLow);
    assert(orderedLow[0].name === "神圣布蛋者", `对手手牌5张时应优先出神圣布蛋者，实际：${orderedLow.map((x) => x.name)}`);
    assert(
      zeeDoubleBattlecryPenalty([vendor, egg], mkZeeSnap(5), { cardTextIndex }) === ZEE_OPP_DRAW_PENALTY,
      "对手手牌<8时先出奖品商贩吃双倍战吼应重罚"
    );
    assert(
      zeeDoubleBattlecryPenalty([egg, vendor], mkZeeSnap(5), { cardTextIndex }) === 0,
      "先出神圣布蛋者吃双倍战吼应0惩罚"
    );

    const ctxHigh = buildOrderContext(mkZeeSnap(8), { cardTextIndex });
    const orderedHigh = orderPlays([egg, vendor], ctxHigh);
    assert(orderedHigh[0].name === "奖品商贩", `对手手牌>=8时允许先出奖品商贩爆牌，实际：${orderedHigh.map((x) => x.name)}`);
    assert(
      zeeDoubleBattlecryPenalty([vendor, egg], mkZeeSnap(8), { cardTextIndex }) === 0,
      "对手手牌>=8爆牌时先出奖品商贩应0惩罚"
    );
  }

  // 5) playAdvisor 不把被动技能兹伊的力量当 2 费主动技能拼入方案与扣费
  {
    assert(isPassiveHeroPower({ cardId: "JAIL_800hp2", name: "兹伊的力量" }) === true, "JAIL_800hp2 应识别为被动技能");
    assert(isPassiveHeroPower({ cardId: "CUSTOM_PASSIVE", cantPlay: true, cost: 2 }) === true, "cantPlay 技能应识别为被动/不可用");
    assert(isPassiveHeroPower({ cardId: "CUSTOM_0", cost: 0 }) === true, "未知0费技能应识别为被动");
    assert(isPassiveHeroPower({ cardId: "HERO_05bp", name: "稳固射击", cost: 2 }) === false, "常规主动技能不得误过滤");

    const planRes = planTurnPlay(
      {
        availableMana: 6,
        handCount: 2,
        friendlyMinions: [],
        friendlyLocations: [],
        friendlyHeroPower: { id: 9, cardId: "JAIL_800hp2", entityName: "兹伊的力量", cost: 0, exhausted: false },
        opponentHero: { health: 25, damage: 0, armor: 0 },
        opponentMinions: [],
        friendlyHand: [
          { id: 11, cardId: "CORE_DMF_067", entityName: "奖品商贩", cost: 2, cardType: "MINION" },
          { id: 12, cardId: "DINO_411", entityName: "神圣布蛋者", cost: 2, cardType: "MINION" },
        ],
      },
      { cardIdIndex }
    );
    const hasHp = planRes.plan.plays.some((p) => p.isHeroPower);
    assert(!hasHp, `被动技能兹伊的力量绝不能混入出牌推荐：${JSON.stringify(planRes.steps)}`);
  }

  // 6) blunderWiring 轻量脱敏诊断日志
  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-blunder-log-"));
    try {
      const logs = [];
      const loop = createBlunderLoop({
        state: {
          selectedDeckFull: { 卡组原型英文: "cthun-shaman" },
          lastOppRadarSlug: "ramp-druid",
        },
        userDataDir: tmpDir,
        smokeTest: false,
        log: (m) => logs.push(m),
      });
      loop.onTrackerSnapshot(
        {
          active: true,
          phase: "IN_GAME",
          displayTurn: 6,
          boardSnapshot: { active: true, isMyTurn: true, mana: { avail: 6 }, me: { hp: 25, minions: [], hand: [] }, opp: { hp: 20, minions: [] } },
        },
        null
      );
      loop.onGameEnd({ result: "win", turns: 6, oppClassZh: "德鲁伊" });
      assert(
        logs.some((l) => l.includes("result=win") && l.includes("turns=6") && l.includes("skip:win_no_blunder")),
        `胜局无错斩应输出轻量诊断日志，实际：${JSON.stringify(logs)}`
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  console.log("  [PASS] 萨满兆示加攻斩杀 + 兹伊5/5 + 避让对手抽牌战吼 + 被动技能过滤 + 抓捕日志");
};
