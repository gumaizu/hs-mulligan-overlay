"use strict";

const { assert } = require("../helpers");
const { buildBoardSnapshot } = require("../../../src/core/boardSnapshot");
const { tagCard } = require("../../../src/core/cardRoleTagger");
const {
  SITUATION_DEFEND,
  SITUATION_LETHAL,
  SITUATION_CONTROL,
  SITUATION_EVEN,
  WEIGHTS,
  LETHAL_SCORE,
  detectSituation,
  deathThreatOf,
  scoreVariant,
  scoreDiscoverOptions,
} = require("../../../src/core/discoverScorer");
const { buildDiscoverSlots, buildStripData } = require("../../../src/core/slotAdvisor");
const { buildCoachPrompt, NORMAL_PROMPT_BUDGET } = require("../../../src/core/aiCoach");

/**
 * 42. D75 跨职业发现情境打分。
 *
 *   ① 四档局势；② 多标签衰减与抉择单分支；③ 任务协同 + 死亡威胁；
 *   ④ 手牌时效与卡手；⑤ 三条硬红线；⑥ 跨职业 / 贴牌条 / Prompt 顶部。
 */

function mkBs({
  myHp = 30,
  oppHp = 30,
  minions = [],
  oppMinions = [],
  hand = [],
  mana = 5,
  handCount = null,
  active = true,
} = {}) {
  const bs = {
    active,
    phase: active ? "IN_GAME" : "IDLE",
    turn: 6,
    displayTurn: 6,
    isMyTurn: true,
    availableMana: mana,
    resources: mana,
    friendlyMinions: minions,
    friendlyHand: hand,
    friendlyHero: { health: myHp, damage: 0, armor: 0, atk: 0 },
    opponentMinions: oppMinions,
    opponentHero: { health: oppHp, damage: 0, armor: 0 },
  };
  if (handCount != null) bs.handCount = handCount;
  return bs;
}

const snapOf = (bs) => buildBoardSnapshot(bs, { cardIdIndex: null });
const minion = (id, atk, health) => ({ id, entityName: `随从${id}`, atk, health });
const card = (cardId, name, cost, type, text, flags = null) => ({ cardId, name, cost, type, text, flags });
const find = (result, index) => result.options[index - 1];

module.exports = async function runSection42() {
  console.log("\n=== 42. D75 跨职业发现情境打分断言 ===");

  // -------------------------------------------------------------------------
  // 1) 四档局势判定
  // -------------------------------------------------------------------------
  {
    const low = detectSituation({ boardSnapshot: snapOf(mkBs({ myHp: 10 })) });
    assert(low.code === SITUATION_DEFEND, `血 10 应判危急防守，实际 ${low.code}`);

    const half = detectSituation({ boardSnapshot: snapOf(mkBs({ myHp: 20, oppMinions: [minion(1, 10, 10)] })) });
    assert(half.code === SITUATION_DEFEND, `对面场攻过半血应判危急防守，实际 ${half.code}`);

    const swarm = detectSituation({ boardSnapshot: snapOf(mkBs({ oppMinions: [minion(1, 1, 1), minion(2, 1, 1), minion(3, 1, 1)] })) });
    assert(swarm.code === SITUATION_DEFEND, `对面 3 随从应判危急防守，实际 ${swarm.code}`);

    const lowOpp = detectSituation({ boardSnapshot: snapOf(mkBs({ oppHp: 14 })) });
    assert(lowOpp.code === SITUATION_LETHAL, `对面 14 血应判叫杀，实际 ${lowOpp.code}`);

    const byRole = detectSituation({ boardSnapshot: snapOf(mkBs()), role: "aggressor" });
    assert(byRole.code === SITUATION_LETHAL, `进攻方应判叫杀，实际 ${byRole.code}`);

    const control = detectSituation({ boardSnapshot: snapOf(mkBs()), role: "defender" });
    assert(control.code === SITUATION_CONTROL, `防守方且场面安全应判控场，实际 ${control.code}`);

    const even = detectSituation({ boardSnapshot: snapOf(mkBs()) });
    assert(even.code === SITUATION_EVEN, `默认应判均势，实际 ${even.code}`);
  }

  // -------------------------------------------------------------------------
  // 2) 危急防守权重：AOE > SURVIVE > TAUNT > REMOVAL（当回合可用再 +35）
  // -------------------------------------------------------------------------
  {
    const snap = snapOf(mkBs({ myHp: 10, oppMinions: [minion(1, 2, 2), minion(2, 2, 2)] }));
    const result = scoreDiscoverOptions({
      candidates: [
        card("T_AOE", "群解", 4, "S", "对所有敌方随从造成4点伤害。"),
        card("T_HEAL", "回血", 3, "S", "恢复8点生命。"),
        card("T_TAUNT", "墙", 2, "M", "", { taunt: true }),
        card("T_REM", "单解", 3, "S", "消灭一个随从。"),
      ],
      boardSnapshot: snap,
    });
    assert(result.situation === SITUATION_DEFEND, `局势应为危急防守，实际 ${result.situation}`);
    assert(find(result, 1).score === 75, `AOE 应 40+35=75，实际 ${find(result, 1).score}`);
    assert(find(result, 2).score === 70, `回血应 35+35=70，实际 ${find(result, 2).score}`);
    assert(find(result, 3).score === 65, `墙应 30+35=65，实际 ${find(result, 3).score}`);
    assert(find(result, 4).score === 45, `单解应 25+20=45，实际 ${find(result, 4).score}`);
    assert(result.bestIndex === 1, `推荐应落在 AOE，实际 ${result.bestIndex}`);
    assert(result.best.reason === "4费清场保血", `理由不符：${result.best.reason}`);
  }

  // -------------------------------------------------------------------------
  // 3) 多标签衰减公式：W1 + 0.35*W2 + min(5, 其余)
  // -------------------------------------------------------------------------
  {
    const text = "对所有敌方随从造成2点伤害，并使其获得嘲讽。恢复5点生命。";
    const variant = tagCard({ cardId: "T_MULTI", cost: 5, type: "S", text });
    assert(
      variant.tags.length === 3,
      `应同时命中群解/护脸/保命，实际 ${variant.tags.join(",")}`
    );
    const result = scoreVariant({
      variant,
      text,
      cost: 5,
      ctx: {
        situation: SITUATION_CONTROL,
        weights: WEIGHTS[SITUATION_DEFEND],
        avail: 5,
        nextMax: 6,
        onCurve: true,
        handCount: 3,
        oppMinions: 2,
        oppHp: 30,
        questActive: false,
        deathThreat: false,
        deficit: 0,
        hpSafe: false,
      },
    });
    // 40 + 0.35*35 + min(5, 30) = 57.25 → 57.3
    assert(result.score === 57.3, `多标签衰减应为 57.3，实际 ${result.score}`);
  }

  // -------------------------------------------------------------------------
  // 4) 抉择牌：只取最高单分支，不叠两分支标签
  // -------------------------------------------------------------------------
  {
    const snap = snapOf(mkBs({ myHp: 10, oppMinions: [minion(1, 2, 2)] }));
    const result = scoreDiscoverOptions({
      candidates: [
        card("T_CHOICE", "抉择牌", 4, "S", "抉择：对所有敌方随从造成4点伤害；或抽一张牌。"),
      ],
      boardSnapshot: snap,
    });
    const opt = result.options[0];
    assert(opt.chooseOne === true, "应识别为抉择牌");
    assert(opt.score === 75, `只取 AOE 分支应 75，实际 ${opt.score}`);
    assert(
      opt.tags.includes("AOE") && !opt.tags.includes("VALUE_CHAIN"),
      `标签只保留最高分支，实际 ${opt.tags.join(",")}`
    );
  }

  // -------------------------------------------------------------------------
  // 5) 任务协同：资源/低费法术独立 +20，不参与衰减
  // -------------------------------------------------------------------------
  {
    const snap = snapOf(mkBs({ hand: [{ id: 1, cardId: "T_H", cost: 5, entityName: "适费牌" }] }));
    const candidates = [card("T_DRAW", "抽牌", 3, "S", "抽一张牌。")];
    const withQuest = scoreDiscoverOptions({ candidates, boardSnapshot: snap, questActive: true });
    const noQuest = scoreDiscoverOptions({ candidates, boardSnapshot: snap, questActive: false });
    assert(noQuest.options[0].score === 25, `无任务资源牌应 25，实际 ${noQuest.options[0].score}`);
    assert(withQuest.options[0].score === 45, `任务协同应 +20 → 45，实际 ${withQuest.options[0].score}`);

    const cheap = [card("T_CHEAP", "低费", 2, "S", "造成2点伤害。")];
    const cheapQuest = scoreDiscoverOptions({ candidates: cheap, boardSnapshot: snap, questActive: true });
    assert(cheapQuest.options[0].score === 50, `低费法术任务协同应 30+20=50，实际 ${cheapQuest.options[0].score}`);
  }

  // -------------------------------------------------------------------------
  // 6) 死亡威胁：假保命不给分，真救命才拿高分
  // -------------------------------------------------------------------------
  {
    const snap = snapOf(mkBs({ myHp: 12, oppMinions: [minion(1, 20, 20)] }));
    const threat = deathThreatOf(snap, null);
    assert(threat.deadly, "20 场攻对 12 血应判死亡威胁");
    assert(threat.deficit === 8, `距斩杀线应为 8，实际 ${threat.deficit}`);

    const result = scoreDiscoverOptions({
      candidates: [
        card("T_SMALL", "小回血", 2, "S", "恢复3点生命。"),
        card("T_BIG", "大回血", 5, "S", "恢复8点生命。"),
      ],
      boardSnapshot: snap,
    });
    assert(find(result, 1).score === 0, `拉不出斩杀线的小回血应 0 分，实际 ${find(result, 1).score}`);
    assert(find(result, 2).score === 70, `真救命应 35+35=70，实际 ${find(result, 2).score}`);
    assert(result.bestIndex === 2, `推荐应落在大回血，实际 ${result.bestIndex}`);

    // 英雄技能也要算进死亡威胁：8 场攻 + 2 点技能 = 10，正好够杀 10 血。
    const withHp = snapOf(mkBs({ myHp: 10, oppMinions: [minion(1, 8, 8)] }));
    withHp.opp.heroPower = { cardId: "HERO_POWER_X", name: "技能", cost: 2, ready: true };
    const hpThreat = deathThreatOf(withHp, new Map([["HERO_POWER_X", "造成2点伤害。"]]));
    assert(hpThreat.deadly, "8 场攻 + 2 技能应够斩杀 10 血");
    assert(hpThreat.incoming === 10, `明面伤害应为 10，实际 ${hpThreat.incoming}`);
    assert(!deathThreatOf(snapOf(mkBs({ myHp: 10, oppMinions: [minion(1, 8, 8)] })), null).deadly, "无技能时 8 场攻不够杀 10 血");
  }

  // -------------------------------------------------------------------------
  // 7) 血量安全时 SURVIVE 权重归零
  // -------------------------------------------------------------------------
  {
    const snap = snapOf(mkBs({ hand: [{ id: 1, cardId: "T_H", cost: 5, entityName: "适费牌" }] }));
    const result = scoreDiscoverOptions({
      candidates: [card("T_HEAL", "回血", 3, "S", "恢复8点生命。")],
      boardSnapshot: snap,
    });
    assert(result.options[0].score === 0, `安全血量下回血应 0 分，实际 ${result.options[0].score}`);
  }

  // -------------------------------------------------------------------------
  // 8) 时效修正：缺适费牌 +20 / 有适费牌 +0 / 下回合适费 +15 / 例外 +35
  // -------------------------------------------------------------------------
  {
    const noCurve = snapOf(mkBs({ hand: [{ id: 1, cardId: "T_1", cost: 1, entityName: "一费" }] }));
    const r1 = scoreDiscoverOptions({
      candidates: [card("T_CHEAP", "低费", 2, "S", "造成2点伤害。")],
      boardSnapshot: noCurve,
    });
    assert(r1.options[0].score === 50, `缺适费牌应 30+20=50，实际 ${r1.options[0].score}`);

    const onCurve = snapOf(mkBs({ hand: [{ id: 1, cardId: "T_5", cost: 5, entityName: "五费" }] }));
    const r2 = scoreDiscoverOptions({
      candidates: [card("T_CHEAP", "低费", 2, "S", "造成2点伤害。")],
      boardSnapshot: onCurve,
    });
    assert(r2.options[0].score === 30, `已有适费牌应 30+0=30，实际 ${r2.options[0].score}`);

    const nextTurn = snapOf(mkBs({ mana: 3, hand: [{ id: 1, cardId: "T_0", cost: 0, entityName: "零费" }] }));
    const r3 = scoreDiscoverOptions({
      candidates: [card("T_VALUE", "资源", 4, "S", "抽一张牌。")],
      boardSnapshot: nextTurn,
    });
    assert(r3.options[0].score === 40, `下回合适费应 25+15=40，实际 ${r3.options[0].score}`);

    const defendOnCurve = snapOf(mkBs({ myHp: 10, oppMinions: [minion(1, 2, 2)], hand: [{ id: 1, cardId: "T_5", cost: 5, entityName: "五费" }] }));
    const r4 = scoreDiscoverOptions({
      candidates: [card("T_AOE", "群解", 4, "S", "对所有敌方随从造成4点伤害。")],
      boardSnapshot: defendOnCurve,
    });
    assert(r4.options[0].score === 75, `危急防守例外应无视手牌 +35 → 75，实际 ${r4.options[0].score}`);
  }

  // -------------------------------------------------------------------------
  // 9) 卡手惩罚：cost > nextMax+2 扣 20，控场/资源战除外
  // -------------------------------------------------------------------------
  {
    const snap = snapOf(mkBs({ mana: 2 }));
    const even = scoreDiscoverOptions({
      candidates: [card("T_BIG", "高费资源", 7, "S", "抽一张牌。")],
      boardSnapshot: snap,
    });
    assert(even.options[0].score === 5, `卡手应 25-20=5，实际 ${even.options[0].score}`);

    const control = scoreDiscoverOptions({
      candidates: [card("T_BIG", "高费资源", 7, "S", "抽一张牌。")],
      boardSnapshot: snap,
      beatdown: { role: "defender" },
    });
    assert(control.situation === SITUATION_CONTROL, `应为控场局势，实际 ${control.situation}`);
    assert(control.options[0].score === 30, `控场不罚卡手应 30，实际 ${control.options[0].score}`);
  }

  // -------------------------------------------------------------------------
  // 10) 红线①：直伤 >= 对手血量且当回合可用 → 999 置顶
  // -------------------------------------------------------------------------
  {
    const snap = snapOf(mkBs({ oppHp: 5 }));
    const result = scoreDiscoverOptions({
      candidates: [
        card("T_F3", "小直伤", 3, "S", "造成3点伤害。"),
        card("T_F6", "大火球", 4, "S", "造成6点伤害。"),
      ],
      boardSnapshot: snap,
    });
    assert(result.situation === SITUATION_LETHAL, `对面 5 血应为叫杀，实际 ${result.situation}`);
    assert(find(result, 2).score === LETHAL_SCORE, `6 伤应 999，实际 ${find(result, 2).score}`);
    assert(find(result, 2).reason === "直伤斩杀", `理由应为直伤斩杀，实际 ${find(result, 2).reason}`);
    assert(result.bestIndex === 2, `推荐应落在斩杀牌，实际 ${result.bestIndex}`);
  }

  // -------------------------------------------------------------------------
  // 11) 红线②：手牌 9 张时抽牌 -30
  // -------------------------------------------------------------------------
  {
    const many = scoreDiscoverOptions({
      candidates: [card("T_DRAW", "抽牌", 3, "S", "抽一张牌。")],
      boardSnapshot: snapOf(mkBs({ handCount: 9 })),
    });
    const few = scoreDiscoverOptions({
      candidates: [card("T_DRAW", "抽牌", 3, "S", "抽一张牌。")],
      boardSnapshot: snapOf(mkBs()),
    });
    assert(many.options[0].score === 15, `满手抽牌应 45-30=15，实际 ${many.options[0].score}`);
    assert(few.options[0].score === 45, `未满手应 45，实际 ${few.options[0].score}`);
  }

  // -------------------------------------------------------------------------
  // 12) 红线③：对面空场时纯解牌 -15
  // -------------------------------------------------------------------------
  {
    const empty = scoreDiscoverOptions({
      candidates: [card("T_REM", "单解", 3, "S", "消灭一个随从。")],
      boardSnapshot: snapOf(mkBs({ myHp: 10 })),
    });
    const hasBoard = scoreDiscoverOptions({
      candidates: [card("T_REM", "单解", 3, "S", "消灭一个随从。")],
      boardSnapshot: snapOf(mkBs({ myHp: 10, oppMinions: [minion(1, 2, 2)] })),
    });
    assert(empty.options[0].score === 30, `空场纯解应 45-15=30，实际 ${empty.options[0].score}`);
    assert(hasBoard.options[0].score === 45, `有随从应 45，实际 ${hasBoard.options[0].score}`);
  }

  // -------------------------------------------------------------------------
  // 13) 跨职业牌：不依赖本卡组统计，纯情境也能推荐
  // -------------------------------------------------------------------------
  {
    const result = scoreDiscoverOptions({
      candidates: [
        card("OTHER_CLASS_001", "外职业群解", 4, "S", "对所有敌方随从造成4点伤害。"),
        card("OTHER_CLASS_002", "外职业白板", 3, "M", ""),
        card("OTHER_CLASS_003", "外职业资源", 2, "S", "抽一张牌。"),
      ],
      boardSnapshot: snapOf(mkBs({ myHp: 10 })),
    });
    assert(result.bestIndex === 1, `跨职业群解应置顶，实际 ${result.bestIndex}`);
    assert(result.best.name === "外职业群解", "推荐名字不符");
  }

  // -------------------------------------------------------------------------
  // 14) 贴牌条接入：唯一推荐 + 中文理由 + 三槽位透传
  // -------------------------------------------------------------------------
  {
    const cards = [
      { entityId: 1, cardId: "OTHER_CLASS_001", entityName: "外职业群解" },
      { entityId: 2, cardId: "OTHER_CLASS_002", entityName: "外职业白板" },
      { entityId: 3, cardId: "OTHER_CLASS_003", entityName: "外职业资源" },
    ];
    const cardIdIndex = new Map([
      ["OTHER_CLASS_001", { name: "外职业群解", cost: 4, type: "S" }],
      ["OTHER_CLASS_002", { name: "外职业白板", cost: 3, type: "M" }],
      ["OTHER_CLASS_003", { name: "外职业资源", cost: 2, type: "S" }],
    ]);
    const cardTextIndex = new Map([
      ["OTHER_CLASS_001", "对所有敌方随从造成4点伤害。"],
      ["OTHER_CLASS_002", ""],
      ["OTHER_CLASS_003", "抽一张牌。"],
    ]);
    const boardSnapshot = snapOf(mkBs({ myHp: 10 }));
    const slots = buildDiscoverSlots(cards, {
      cardIdIndex,
      cardTextIndex,
      boardSnapshot,
      deckProfile: { speed: "control" },
      oppArchetype: "快攻猎",
    });
    const picked = slots.filter((s) => s.recommend);
    assert(slots.length === 3, `应有 3 个槽位，实际 ${slots.length}`);
    assert(picked.length === 1, `推荐应只有一张，实际 ${picked.length}`);
    assert(picked[0].slot === 1, `推荐应落在第一张，实际 ${picked[0].slot}`);
    assert(picked[0].recommendReason === "4费清场保血", `理由不符：${picked[0].recommendReason}`);
    assert(picked[0].situation === SITUATION_DEFEND, `槽位应带局势，实际 ${picked[0].situation}`);

    const strip = buildStripData({
      kind: "discover",
      discoverCards: cards,
      cardIdIndex,
      cardTextIndex,
      boardSnapshot,
      deckProfile: { speed: "control" },
      oppArchetype: "快攻猎",
    });
    assert(strip && strip.slots.length === 3, "贴牌条应透传 3 个槽位");
    assert(strip.slots[0].recommend === true, "贴牌条首槽应带推荐标记");

    // 局面未知（非对局中）不硬推荐：没有血线/法力，情境权重全是猜的。
    const idle = buildDiscoverSlots(cards, { cardIdIndex, cardTextIndex, boardSnapshot: null });
    assert(idle.every((s) => !s.recommend), "无盘面时不应给推荐");
  }

  // -------------------------------------------------------------------------
  // 15) 出牌 Prompt 顶部注入攻防定位
  // -------------------------------------------------------------------------
  {
    const line = "【定位】我方进攻方，优先抢节奏施压";
    const prompt = buildCoachPrompt({
      boardSnapshot: snapOf(mkBs({ minions: [minion(1, 5, 5)] })),
      tactical: null,
      deckName: "快攻猎",
      oppArchetype: "控制法",
      beatdownLine: line,
    });
    assert(prompt.includes(line), "Prompt 应包含攻防定位行");
    assert(prompt.indexOf(line) < prompt.indexOf("【局面】"), "定位必须排在局面细节之前");
    assert(prompt.length <= NORMAL_PROMPT_BUDGET, `Prompt 不得超 1200 字，实际 ${prompt.length}`);
  }
};
