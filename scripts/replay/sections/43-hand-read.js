"use strict";

const { assert, TrackerEngine } = require("../helpers");
const { buildBoardSnapshot } = require("../../../src/core/boardSnapshot");
const {
  LONG_HELD_TURNS,
  readEntityRetention,
  retentionOf,
  syncHandRetention,
  summarizeHandRetention,
} = require("../../../src/core/handRetention");
const { buildOpponentHand } = require("../../../src/core/cardRowBuilder");
const {
  MIN_HELD_TURNS,
  ALERT_UNKNOWN,
  collectHeldCards,
  isOnNextCurve,
  buildHandRead,
  buildHandReadLine,
} = require("../../../src/core/handReadAdvisor");
const { scoreDiscoverOptions } = require("../../../src/core/discoverScorer");
const { buildDiscoverSlots } = require("../../../src/core/slotAdvisor");
const { buildCoachPrompt, NORMAL_PROMPT_BUDGET } = require("../../../src/core/aiCoach");

/**
 * 43. D76 对手手牌留存追踪与读牌预警。
 *
 *   ① 留存元数据（进入回合 / 起手 / 衍生 / 清理）；② 快照暴露摘要且非对局重置；
 *   ③ 已知原型命中长捏核心牌；④ 未知原型保守预警；⑤ 多张死捏组合技；
 *   ⑥ 无长捏静默；⑦ Prompt 顺序（定位 → 读牌 → 局面）；
 *   ⑧ expectBoardThreat 豁免「空场纯解 -15」并透传贴牌条。
 */

const COIN = "GAME_005";

/** 最小 parserState：只喂 TrackerEngine 真正会读的字段。 */
function mkParserState({ displayTurn = 6, phase = "IN_GAME", oppHand = [] } = {}) {
  const entities = new Map();
  for (const item of oppHand) {
    entities.set(item.id, {
      id: item.id,
      cardId: item.cardId,
      cardType: item.cardType || "MINION",
      controller: 2,
      initialController: 2,
      zone: "HAND",
      zonePos: item.zonePos || item.id,
      drawnTurn: item.drawnTurn || 0,
      drawnInMulligan: Boolean(item.drawnInMulligan),
      isCreated: Boolean(item.isCreated),
      creator: item.creator || 0,
      entityName: item.name || "",
    });
  }
  // 我方一张手牌：`_inferLocalPlayerId` 靠它兜底，同时也让快照有手牌数。
  entities.set(900, {
    id: 900,
    cardId: "LOCAL_001",
    cardType: "MINION",
    controller: 1,
    initialController: 1,
    zone: "HAND",
    zonePos: 1,
    entityName: "我方牌",
  });
  return {
    phase,
    ignoredMode: false,
    turn: displayTurn,
    displayTurn,
    localPlayerId: 1,
    players: new Map([
      [1, { playerId: 1, heroEntityId: null, isCurrentPlayer: true }],
      [2, { playerId: 2, heroEntityId: null, isCurrentPlayer: false }],
    ]),
    entities,
    friendlyClassZh: "德鲁伊",
    opponentClassZh: "法师",
    oppDiscardCount: 0,
  };
}

function mkBs({ mana = 5, oppResources = 5, hand = [], oppMinions = [], myHp = 30 } = {}) {
  return {
    active: true,
    phase: "IN_GAME",
    turn: 6,
    displayTurn: 6,
    isMyTurn: true,
    availableMana: mana,
    resources: mana,
    opponentResources: oppResources,
    friendlyHand: hand,
    friendlyHero: { health: myHp, damage: 0, armor: 0, atk: 0 },
    opponentHero: { health: 30, damage: 0, armor: 0 },
    opponentMinions: oppMinions,
  };
}

const snapOf = (bs) => buildBoardSnapshot(bs, { cardIdIndex: null });

/** 对手手牌槽位夹具（buildOpponentHand 的输入形态）。 */
const handItem = (id, cardId, extra = {}) => ({
  id,
  cardId,
  zonePos: extra.zonePos || id,
  drawnTurn: extra.drawnTurn || 0,
  drawnInMulligan: Boolean(extra.drawnInMulligan),
  isCreated: Boolean(extra.isCreated),
  creator: extra.creator || 0,
  ...extra,
});

module.exports = async function runSection43() {
  console.log("\n=== 43. D76 对手手牌留存与读牌预警断言 ===");

  // -------------------------------------------------------------------------
  // 1) 留存元数据：起手 / 抽到回合 / 衍生 / 无记录时按当前回合
  // -------------------------------------------------------------------------
  {
    const mulligan = readEntityRetention({ id: 1, cardId: "A", drawnTurn: 0, drawnInMulligan: true }, 6);
    assert(mulligan.enteredTurn === 0, `起手牌进入回合应为 0，实际 ${mulligan.enteredTurn}`);
    assert(mulligan.fromMulligan === true, "起手牌应标记 fromMulligan");

    const drawn = readEntityRetention({ id: 2, cardId: "B", drawnTurn: 3 }, 6);
    assert(drawn.enteredTurn === 3, `抽到的牌进入回合应为 3，实际 ${drawn.enteredTurn}`);
    assert(drawn.fromMulligan === false, "抽到的牌不应标起手");

    const created = readEntityRetention({ id: 3, cardId: "C", drawnTurn: 5, isCreated: true, creator: 77 }, 6);
    assert(created.isCreated === true && created.createdBy === 77, "衍生牌应带 isCreated 与 createdBy");

    // 既没 drawnTurn 也不是起手：按「当前回合进入」，宁可少报长捏也不误报。
    const unknown = readEntityRetention({ id: 4, cardId: "D" }, 6);
    assert(unknown.enteredTurn === 6, `无记录应按当前回合，实际 ${unknown.enteredTurn}`);

    const info = retentionOf(new Map([[2, drawn]]), 2, { id: 2, cardId: "B" }, 7);
    assert(info.turnsInHand === 4, `T3 抽到、T7 应留存 4 回合，实际 ${info.turnsInHand}`);
    const noRecord = retentionOf(null, 9, { id: 9, cardId: "E" }, 6);
    assert(noRecord.turnsInHand === 0, "无留存表时留存回合应为 0");
    assert(retentionOf(null, 9, { id: 9 }, -3).turnsInHand === 0, "负数回合不得算出负留存");
  }

  // -------------------------------------------------------------------------
  // 2) 清理与摘要：只保留当前 HAND，沿用旧 enteredTurn
  // -------------------------------------------------------------------------
  {
    const first = syncHandRetention({
      handEntities: [
        handItem(1, "A", { drawnInMulligan: true }),
        handItem(2, "B", { drawnTurn: 2 }),
        handItem(3, "C", { drawnTurn: 5, isCreated: true }),
      ],
      currentTurn: 6,
    });
    assert(first.size === 3, `首帧应记录 3 张，实际 ${first.size}`);

    // 第二帧：2 号被打出（不在 HAND 了），1 号仍在手且必须沿用 enteredTurn=0。
    const second = syncHandRetention({
      previous: first,
      handEntities: [handItem(1, "A", { drawnInMulligan: true }), handItem(3, "C", { drawnTurn: 5, isCreated: true })],
      currentTurn: 8,
    });
    assert(second.size === 2, `打出/弃掉后应只剩 2 张，实际 ${second.size}`);
    assert(!second.has(2), "离开 HAND 的实体必须从留存表里消失");
    assert(second.get(1).enteredTurn === 0, "重进 HAND 不得把 enteredTurn 重置成当前回合");

    const summary = summarizeHandRetention(second, 8);
    assert(summary.tracked === 2, `摘要张数应为 2，实际 ${summary.tracked}`);
    assert(summary.fromMulligan === 1, `起手牌数应为 1，实际 ${summary.fromMulligan}`);
    assert(summary.created === 1, `衍生牌数应为 1，实际 ${summary.created}`);
    assert(summary.longHeld === 1, `长捏张数应为 1（起手那张 8 回合，T5 抽的只 3 回合），实际 ${summary.longHeld}`);
    assert(summary.maxTurns === 8, `最长留存应为 8，实际 ${summary.maxTurns}`);
    assert(summarizeHandRetention(null, 5).tracked === 0, "空表摘要应为 0");
  }

  // -------------------------------------------------------------------------
  // 3) 快照透传：槽位带 turnsInHand，非对局重置
  // -------------------------------------------------------------------------
  {
    const engine = new TrackerEngine();
    const hand = [
      handItem(1, "OPP_A", { drawnInMulligan: true, name: "起手牌" }),
      handItem(2, "OPP_B", { drawnTurn: 4, name: "T4牌" }),
      handItem(3, COIN, { zonePos: 3 }),
    ];
    const snap1 = engine.buildSnapshot({ parserState: mkParserState({ displayTurn: 6, oppHand: hand }), cardIdIndex: null });
    assert(snap1.opponent.handRetention.tracked === 3, `快照应追踪 3 张，实际 ${snap1.opponent.handRetention.tracked}`);
    assert(snap1.opponent.handRetention.fromMulligan === 1, "快照摘要应统计起手牌");
    const slotA = snap1.opponent.hand.find((h) => h.cardId === "OPP_A");
    const slotB = snap1.opponent.hand.find((h) => h.cardId === "OPP_B");
    assert(slotA.turnsInHand === 6 && slotA.fromMulligan === true, `起手牌应留存 6 回合，实际 ${slotA.turnsInHand}`);
    assert(slotB.turnsInHand === 2, `T4 抽到、T6 应留存 2 回合，实际 ${slotB.turnsInHand}`);
    assert(snap1.opponent.handRetention.longHeld === 1, "只有起手那张算长捏");

    // 同一张牌在 T9 再看：沿用旧 enteredTurn（4），留存变成 5 回合。
    const snap2 = engine.buildSnapshot({ parserState: mkParserState({ displayTurn: 9, oppHand: hand }), cardIdIndex: null });
    const slotB2 = snap2.opponent.hand.find((h) => h.cardId === "OPP_B");
    assert(slotB2.turnsInHand === 5, `跨帧应沿用 enteredTurn，实际 ${slotB2.turnsInHand}`);

    // 非对局：快照摘要清零，且引擎内部留存表被清空。
    const idle = engine.buildSnapshot({ parserState: mkParserState({ displayTurn: 9, phase: "IDLE", oppHand: hand }) });
    assert(idle.active === false, "IDLE 应返回 inactive 快照");
    assert(idle.opponent.handRetention.tracked === 0, "IDLE 快照的留存摘要应为 0");

    // 重开一局：无 drawnTurn 的牌按当前回合进入，不得沿用上一局的 enteredTurn。
    const fresh = engine.buildSnapshot({
      parserState: mkParserState({ displayTurn: 9, oppHand: [handItem(2, "OPP_B", { name: "T4牌" })] }),
      cardIdIndex: null,
    });
    const freshSlot = fresh.opponent.hand.find((h) => h.cardId === "OPP_B");
    assert(freshSlot.turnsInHand === 0, `新局应从头算留存，实际 ${freshSlot.turnsInHand}`);
  }

  // -------------------------------------------------------------------------
  // 4) 长捏核心/返场牌命中（已知原型）
  // -------------------------------------------------------------------------
  {
    const boardSnapshot = snapOf(mkBs({ oppResources: 5 }));
    const trackerSnapshot = {
      opponent: {
        hand: [
          { entityId: 1, cardId: "OPP_FLAME", name: "烈焰风暴", cost: 7, turnsInHand: 5, fromMulligan: true, isCoin: false, isCreated: false },
        ],
      },
      boardSnapshot,
    };
    const read = buildHandRead({
      trackerSnapshot,
      oppArchetype: "控制法",
      oppDeckProfile: { speed: "control", topCards: [{ cardId: "OPP_FLAME", name: "烈焰风暴" }] },
      cardTextIndex: new Map([["OPP_FLAME", "对所有敌方随从造成4点伤害。"]]),
    });
    assert(read.speed === "control", `应识别控制，实际 ${read.speed}`);
    assert(read.alerts.length === 1, `应给 1 条预警，实际 ${read.alerts.length}`);
    assert(read.alerts[0].includes("烈焰风暴"), `预警应点名那张牌：${read.alerts[0]}`);
    assert(read.alerts[0].includes("捏了 5 回合"), `预警应带留存回合：${read.alerts[0]}`);
    assert(read.expectBoardThreat === true, "长捏群解必须标 expectBoardThreat");
    assert(read.expectAoeThreat === true, "长捏群解必须标 expectAoeThreat");
    assert(read.summaryLine === read.alerts[0], "summaryLine 应等于唯一条预警");
    assert(buildHandReadLine(read).startsWith("【读牌】"), "Prompt 行应带【读牌】前缀");
    assert(buildHandReadLine(null) === "", "无结果时应返回空串（不占字数）");

    // 到费加权：费用落在下回合法力或 -1 才算「下回合真能打」。
    assert(isOnNextCurve(6, 6) && isOnNextCurve(5, 6), "6 费与 5 费都在 6 费下回合窗口内");
    assert(!isOnNextCurve(7, 6) && !isOnNextCurve(4, 6), "7 费与 4 费都不该算到费");
    assert(!isOnNextCurve(null, 6), "未知费用不算到费");
  }

  // -------------------------------------------------------------------------
  // 5) 未知原型：保守预警，且不误开「返场豁免」
  // -------------------------------------------------------------------------
  {
    const read = buildHandRead({
      trackerSnapshot: {
        opponent: { hand: [{ entityId: 1, cardId: "OPP_X", name: "未知牌", cost: 5, turnsInHand: 4 }] },
      },
      boardSnapshot: snapOf(mkBs()),
    });
    assert(read.speed === "", `原型未知时速度应为空，实际 ${read.speed}`);
    assert(read.alerts.length === 1, `应给 1 条保守预警，实际 ${read.alerts.length}`);
    assert(read.alerts[0].includes("原型未识别"), `保守预警文案不符：${read.alerts[0]}`);
    assert(read.expectBoardThreat === false, "认不出原型时不得凭空开返场豁免");
    assert(ALERT_UNKNOWN === "unknown", "保守预警类型常量应稳定");
  }

  // -------------------------------------------------------------------------
  // 6) 多张死捏组合技（组合技/控制对手才触发）
  // -------------------------------------------------------------------------
  {
    const hand = [
      { entityId: 1, cardId: "OPP_C1", name: "组件一", cost: 1, turnsInHand: 6 },
      { entityId: 2, cardId: "OPP_C2", name: "组件二", cost: 2, turnsInHand: 4 },
    ];
    const combo = buildHandRead({
      trackerSnapshot: { opponent: { hand } },
      boardSnapshot: snapOf(mkBs({ oppResources: 4 })),
      oppArchetype: "奇迹贼",
    });
    assert(combo.speed === "combo", `应识别组合技，实际 ${combo.speed}`);
    assert(combo.alerts.length === 1, `应给 1 条组合技预警，实际 ${combo.alerts.length}`);
    assert(combo.alerts[0].includes("2 张牌"), `组合技预警文案不符：${combo.alerts[0]}`);
    assert(combo.expectBoardThreat === true, "组合技死捏应标 expectBoardThreat");

    // 同一把牌，快攻对手不算「攒 combo」（那是卡手）。
    const aggro = buildHandRead({
      trackerSnapshot: { opponent: { hand } },
      boardSnapshot: snapOf(mkBs()),
      oppArchetype: "快攻猎",
    });
    assert(aggro.alerts.length === 0, `快攻长捏低费牌不该报 combo，实际 ${aggro.alerts.join("/")}`);
    assert(aggro.expectBoardThreat === false, "快攻未命中时不标返场");
  }

  // -------------------------------------------------------------------------
  // 7) 静默：没有长捏牌就完全不出声
  // -------------------------------------------------------------------------
  {
    const read = buildHandRead({
      trackerSnapshot: {
        opponent: {
          hand: [
            { entityId: 1, cardId: "OPP_A", name: "新抽牌", cost: 7, turnsInHand: 1 },
            { entityId: 2, cardId: "OPP_B", name: "衍生牌", cost: 8, turnsInHand: 6, isCreated: true },
            { entityId: 3, cardId: COIN, name: "幸运币", cost: 0, turnsInHand: 9, isCoin: true },
          ],
        },
      },
      boardSnapshot: snapOf(mkBs()),
      oppArchetype: "控制法",
    });
    assert(read.alerts.length === 0, `短留存 / 衍生 / 幸运币都不该预警，实际 ${read.alerts.join("/")}`);
    assert(read.summaryLine === "", "无预警时 summaryLine 应为空");
    assert(read.expectBoardThreat === false && read.expectAoeThreat === false, "无预警时不得标任何威胁");
    assert(buildHandReadLine(read) === "", "无预警时 Prompt 行应为空串");
    assert(collectHeldCards(null).length === 0, "空手牌应返回空数组");
    assert(MIN_HELD_TURNS === LONG_HELD_TURNS && LONG_HELD_TURNS === 4, "长捏阈值应与留存摘要共用 4 回合");
  }

  // -------------------------------------------------------------------------
  // 8) Prompt 顺序：定位 → 读牌 → 局面；无读牌不多占字数
  // -------------------------------------------------------------------------
  {
    const boardSnapshot = snapOf(mkBs({ hand: [{ id: 1, cardId: "T_H", cost: 5, entityName: "适费牌" }] }));
    const base = { boardSnapshot, tactical: null, deckName: "控制法", oppArchetype: "快攻猎" };
    const beatdownLine = "【定位】我方防守方，优先活下来";
    const handReadLine = "【读牌】烈焰风暴 捏了 5 回合，手里揣着群解，铺场留后手";
    const withRead = buildCoachPrompt({ ...base, beatdownLine, handReadLine });
    const withoutRead = buildCoachPrompt({ ...base, beatdownLine });
    assert(withRead.includes(handReadLine), "Prompt 应包含读牌行");
    assert(withRead.indexOf(beatdownLine) < withRead.indexOf(handReadLine), "读牌必须紧跟定位之后");
    assert(withRead.indexOf(handReadLine) < withRead.indexOf("【局面】"), "读牌必须排在局面细节之前");
    assert(!withoutRead.includes("【读牌】"), "无预警时不得出现【读牌】空行");
    assert(
      withRead.length - withoutRead.length === handReadLine.length + 1,
      `读牌行应只多占自身长度+换行，实际 ${withRead.length - withoutRead.length}`
    );
    assert(withRead.length <= NORMAL_PROMPT_BUDGET, `Prompt 不得超 1200 字，实际 ${withRead.length}`);
  }

  // -------------------------------------------------------------------------
  // 9) expectBoardThreat 豁免「对面空场纯解 -15」
  // -------------------------------------------------------------------------
  {
    const boardSnapshot = snapOf(mkBs({ hand: [{ id: 1, cardId: "T_5", cost: 5, entityName: "五费" }] }));
    const candidates = [{ cardId: "T_AOE", name: "群解", cost: 4, type: "S", text: "对所有敌方随从造成4点伤害。" }];
    const strict = scoreDiscoverOptions({ candidates, boardSnapshot });
    const lenient = scoreDiscoverOptions({ candidates, boardSnapshot, expectBoardThreat: true });
    assert(strict.options[0].score === -15, `空场纯解应 -15，实际 ${strict.options[0].score}`);
    assert(lenient.options[0].score === 0, `返场豁免后应 0，实际 ${lenient.options[0].score}`);
    assert(lenient.expectBoardThreat === true, "结果应回显 expectBoardThreat");
  }

  // -------------------------------------------------------------------------
  // 10) 贴牌条透传：对手捏着群解时不再扣「空场纯解」
  // -------------------------------------------------------------------------
  {
    // 危急防守档：群解 40 + 例外 35 = 75，空场再扣 15 → 60；读牌命中后回到 75。
    const boardSnapshot = snapOf(mkBs({ mana: 5, hand: [{ id: 1, cardId: "T_5", cost: 5, entityName: "五费" }], myHp: 10 }));
    const cards = [
      { entityId: 1, cardId: "T_AOE", entityName: "群解" },
      { entityId: 2, cardId: "T_BLANK", entityName: "白板" },
      { entityId: 3, cardId: "T_VALUE", entityName: "资源" },
    ];
    const cardIdIndex = new Map([
      ["T_AOE", { name: "群解", cost: 4, type: "S" }],
      ["T_BLANK", { name: "白板", cost: 3, type: "M" }],
      ["T_VALUE", { name: "资源", cost: 2, type: "S" }],
    ]);
    const cardTextIndex = new Map([
      ["T_AOE", "对所有敌方随从造成4点伤害。"],
      ["T_BLANK", ""],
      ["T_VALUE", "抽一张牌。"],
    ]);
    const trackerSnapshot = {
      opponent: {
        hand: [{ entityId: 9, cardId: "OPP_FLAME", name: "烈焰风暴", cost: 7, turnsInHand: 5 }],
      },
      boardSnapshot,
    };
    const common = { cardIdIndex, cardTextIndex, boardSnapshot, oppArchetype: "控制法" };
    const withoutRead = buildDiscoverSlots(cards, common);
    const withRead = buildDiscoverSlots(cards, { ...common, trackerSnapshot });
    assert(withoutRead[0].recommendScore === 60, `未读牌时空场纯解应 75-15=60，实际 ${withoutRead[0].recommendScore}`);
    assert(withRead[0].recommendScore === 75, `读牌命中后应回到 75，实际 ${withRead[0].recommendScore}`);
    assert(withRead.length === 3, "贴牌条仍应保持 3 个槽位");
  }
};
