"use strict";
const { assert } = require("../helpers");
const {
  MAX_FREE_PROMPT_CHARS,
  MAX_THINK_CHARS,
  buildFreePlanPrompt,
  parseFreePlanResponse,
} = require("../../../src/core/freePlan");
const { HERO_POWER_BRIEF } = require("../../../src/core/heroPowerBrief");
const { validatePlan } = require("../../../src/core/planValidator");
/** 53c. 从 53b 拆出：PlanValidator 风怒/嘲讽规则 + D91/D91b 牌序喂饭与技能简表。 */
module.exports = async function testFreePlanRules({ snap, card, playStep }) {
  {
    const windfuryBoard = {
      active: true,
      isMyTurn: true,
      mana: { avail: 2, max: 6, oppMax: 5 },
      me: {
        hp: 25, armor: 0, handCount: 1,
        hand: [{ id: 501, cardId: "CS2_039", name: "风怒", cost: 2, type: "S" }],
        minions: [
          { id: 101, name: "森金持盾卫士", atk: 3, hp: 5, rem: 1 },
          { id: 102, name: "冰川裂片", atk: 2, hp: 1, rem: 1 },
        ],
      },
      opp: { hp: 20, armor: 0, minions: [] },
    };
    const ok2 = validatePlan({
      boardSnapshot: windfuryBoard,
      actions: [
        { kind: "play", entityId: 501, name: "风怒" },
        { kind: "attack", entityId: 101, name: "森金持盾卫士", target: "face" },
        { kind: "attack", entityId: 101, name: "森金持盾卫士", target: "face" },
      ],
    });
    assert(ok2.ok, `风怒应允许同一随从攻两次：${ok2.reason}`);
    const bad3 = validatePlan({
      boardSnapshot: windfuryBoard,
      actions: [
        { kind: "play", entityId: 501, name: "风怒" },
        { kind: "attack", entityId: 101, name: "森金持盾卫士", target: "face" },
        { kind: "attack", entityId: 101, name: "森金持盾卫士", target: "face" },
        { kind: "attack", entityId: 101, name: "森金持盾卫士", target: "face" },
      ],
    });
    assert(!bad3.ok && bad3.reason.includes("重复攻击"), "风怒随从第3次攻击应被拦截");
    const noShare = validatePlan({
      boardSnapshot: windfuryBoard,
      actions: [
        { kind: "play", entityId: 501, name: "风怒" },
        { kind: "attack", entityId: 101, name: "森金持盾卫士", target: "face" },
        { kind: "attack", entityId: 101, name: "森金持盾卫士", target: "face" },
        { kind: "attack", entityId: 102, name: "冰川裂片", target: "face" },
        { kind: "attack", entityId: 102, name: "冰川裂片", target: "face" },
      ],
    });
    assert(!noShare.ok && noShare.reason.includes("重复攻击"), "单体风怒被101消耗后不应让102也攻两次");
    console.log("  [PASS] PlanValidator：局内风怒双打放行与单目标绑定");
  }
  {
    const board = {
      active: true,
      isMyTurn: true,
      mana: { avail: 6, max: 10, oppMax: 6 },
      me: {
        hp: 13, armor: 1, handCount: 0, hand: [],
        minions: [
          { id: 601, name: "死亡之翼的后嗣", atk: 12, hp: 8, rem: 1 },
          { id: 602, name: "奥卓克希昂", atk: 10, hp: 3, rem: 1 },
          { id: 603, name: "奥拉基尔的士兵", atk: 4, hp: 4, rem: 1 },
        ],
      },
      opp: {
        hp: 18, armor: 0,
        minions: [
          { id: 36, name: "末世特使", atk: 9, health: 4, damage: 0, taunt: true },
          { id: 9, name: "女巫的学徒", atk: 4, health: 1, damage: 0, taunt: true },
        ],
      },
    };
    const before = JSON.stringify(board.opp.minions);
    const cleared = validatePlan({
      boardSnapshot: board,
      actions: [
        { kind: "attack", entityId: 601, name: "死亡之翼的后嗣", target: "36" },
        { kind: "attack", entityId: 602, name: "奥卓克希昂", target: "9" },
        { kind: "attack", entityId: 603, name: "奥拉基尔的士兵", target: "face" },
      ],
    });
    assert(cleared.ok, `解光两个嘲讽后打脸应通过：${cleared.reason}`);
    assert(JSON.stringify(board.opp.minions) === before, "校验不得污染原始快照");
    const half = validatePlan({
      boardSnapshot: board,
      actions: [
        { kind: "attack", entityId: 601, name: "死亡之翼的后嗣", target: "36" },
        { kind: "attack", entityId: 603, name: "奥拉基尔的士兵", target: "face" },
      ],
    });
    assert(!half.ok && half.reason.includes("嘲讽"), "只解一个嘲讽时打脸仍应拦截");
    const shielded = {
      ...board,
      opp: { hp: 18, armor: 0, minions: [{ id: 77, name: "圣盾嘲讽", atk: 3, health: 9, damage: 0, taunt: true, divineShield: true }] },
    };
    const shieldOnly = validatePlan({
      boardSnapshot: shielded,
      actions: [
        { kind: "attack", entityId: 601, name: "死亡之翼的后嗣", target: "77" },
        { kind: "attack", entityId: 603, name: "奥拉基尔的士兵", target: "face" },
      ],
    });
    assert(!shieldOnly.ok && shieldOnly.reason.includes("嘲讽"), "只破圣盾未击杀时打脸仍应拦截");
    const wounded = {
      ...board,
      opp: { hp: 18, armor: 0, minions: [{ id: 88, name: "高血嘲讽", atk: 3, health: 9, damage: 0, taunt: true }] },
    };
    const hurtOnly = validatePlan({
      boardSnapshot: wounded,
      actions: [
        { kind: "attack", entityId: 603, name: "奥拉基尔的士兵", target: "88" },
        { kind: "attack", entityId: 601, name: "死亡之翼的后嗣", target: "face" },
      ],
    });
    assert(!hurtOnly.ok && hurtOnly.reason.includes("嘲讽"), "打残未击杀时打脸仍应拦截");
    console.log("  [PASS] PlanValidator：解光嘲讽放行 / 半解·破盾·打残仍拦截");
  }
  {
    const board = snap({
      mana: 8,
      hand: [card(1, "奥术智慧", 2), card(2, "暴风雪", 6)],
      opp: [
        { id: 41, name: "末世特使", atk: 9, health: 4, damage: 0, taunt: true },
        { id: 42, name: "女巫的学徒", atk: 4, health: 1, damage: 0 },
      ],
    });
    board.opp.hp = 20;
    board.me.minions = [
      { id: 11, name: "奥拉基尔的士兵", atk: 4, hp: 4, rem: 1, canHitFace: false },
    ];
    const tactical = {
      maxTotalDamage: 18,
      boardFaceDamage: 12,
      handAndPowerDamage: 6,
      oppEffectiveHp: 20,
    };
    const withFeed = buildFreePlanPrompt({
      boardSnapshot: board,
      tactical,
      deckName: "控制法",
      oppArchetype: "快攻猎",
    });
    assert(withFeed.includes("【牌序】"), "协议段必须带牌序铁律");
    for (const keyword of ["先过牌", "先随机", "先Buff", "7格", "费用从低到高"]) {
      assert(withFeed.includes(keyword), `牌序铁律缺少「${keyword}」`);
    }
    assert(withFeed.includes("【算术】") && withFeed.includes("明面总伤18/敌20血，差2"),
      "算术行必须用本地算好的明面总伤与差血");
    assert(withFeed.includes("嘲讽1"), "算术行必须透出嘲讽数");
    assert(withFeed.includes("【交换参考】") && withFeed.includes("末世特使"),
      "交换参考行必须带本地白吃结论");
    assert(!withFeed.includes('"think":'), "瘦身模板不应再要求模型输出 think");
    assert(withFeed.length <= MAX_FREE_PROMPT_CHARS, `喂饭后 Prompt 超预算：${withFeed.length}`);
    const bareBoard = snap({ hand: [card(1, "奥术智慧", 2)] });
    const bare = buildFreePlanPrompt({ boardSnapshot: bareBoard });
    assert(!bare.includes("【算术】") && !bare.includes("【交换参考】"),
      "缺本地算术与可解交换时不得输出空壳行");
    assert(bare.includes("【牌序】"), "牌序铁律是静态规矩，任何回合都要带");
    const thought = parseFreePlanResponse(
      JSON.stringify({ think: "先比解场与抢脸两条线", steps: [playStep()], reason: "先过牌" })
    );
    assert(thought && thought.think === "先比解场与抢脸两条线", "think 字段必须原样透传");
    assert(thought.steps.length === 1 && thought.reason === "先过牌", "think 不得破坏 steps/reason");
    const longThink = parseFreePlanResponse(
      JSON.stringify({ think: "很长".repeat(80), steps: [playStep()], reason: "" })
    );
    assert(longThink && longThink.think.length <= MAX_THINK_CHARS, `think 必须截断到 ${MAX_THINK_CHARS} 字内`);
    const noThink = parseFreePlanResponse(
      JSON.stringify({ steps: [playStep()], reason: "" })
    );
    assert(noThink && noThink.think === "", "缺 think 时不得判废整份方案");
    console.log("  [PASS] D91：牌序铁律 / 算术·交换喂饭 / think 前置草稿解析");
  }
  {
    assert(HERO_POWER_BRIEF["兹伊的力量"] && HERO_POWER_BRIEF["兹伊的力量"].includes("第5张随从双倍战吼"),
      "HERO_POWER_BRIEF 必须收录兹伊的力量被动说明");
    const board = snap({ hand: [card(1, "哀嚎蒸汽", 1)] });
    board.me.heroPower = { cost: 2, ready: true, name: "兹伊的力量" };
    const p = buildFreePlanPrompt({ boardSnapshot: board });
    assert(p.includes('技能「兹伊的力量」2费(可用)：被动：第5张随从双倍战吼，注意留给强战吼怪'),
      "Prompt 必须透出变身技能名、费用与效果文本");
    board.me.heroPower.scriptDataNum1 = 5;
    const p5 = buildFreePlanPrompt({ boardSnapshot: board });
    assert(p5.includes("进度5/5，下张随从双倍战吼；无强战吼且不危及生存时，允许空费留给下回合，勿用杂毛"), "进度5必须提示留强战吼且允许空费");
    assert(p5.length <= MAX_FREE_PROMPT_CHARS, `进度提示后 Prompt 超预算：${p5.length}`);
    console.log("  [PASS] D91b：技能简表含兹伊的力量，名称/费用/效果全透出");
  }
};
