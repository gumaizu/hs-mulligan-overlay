"use strict";

const { assert } = require("../helpers");
const { buildBoardSnapshot } = require("../../../src/core/boardSnapshot");
const {
  isNearLethal,
  buildLethalWatchLine,
  lethalSearchContext,
  boardAttackPotential,
  countOppTaunts,
  countTempMana,
  NEAR_LETHAL_HP,
  NEAR_LETHAL_GAP,
} = require("../../../src/core/coachContext");
const { buildCoachPrompt } = require("../../../src/core/aiCoach");
const { buildDiscoverPrompt, MAX_DISCOVER_PROMPT_CHARS } = require("../../../src/core/discoverCoach");

/**
 * 18h. D42 斩杀警戒 + 斩杀找牌闭环（Prompt 侧）。
 *
 *   ① `isNearLethal` 三类触发条件，且非斩杀区绝不误触发；
 *   ② 命中时出牌 Prompt 注入【斩杀警戒】，标明剩余有效血量 / 嘲讽数 / 差多少伤；
 *   ③ 命中时发现 Prompt 注入【斩杀找牌 · 剩 X 费】，费用闸含跳费，且带防坑底线。
 *
 * 搜索本体在 18g（单文件守 20KB 红线）。
 */

function mkBs({ minions = [], oppMinions = [], oppHp = 30, oppArmor = 0, hand = [], mana = 0 } = {}) {
  return {
    active: true,
    phase: "IN_GAME",
    turn: 8,
    displayTurn: 8,
    isMyTurn: true,
    availableMana: mana,
    resources: mana,
    friendlyMinions: minions,
    friendlyHand: hand,
    friendlyHero: { health: 30, damage: 0, armor: 0, atk: 0 },
    opponentMinions: oppMinions,
    opponentHero: { health: oppHp, damage: 0, armor: oppArmor },
  };
}

const attacker = (id, name, atk, health) => ({ id, entityName: name, atk, health });
const snapOf = (bs) => buildBoardSnapshot(bs, { cardIdIndex: null });

module.exports = async function runSection18h() {
  console.log("\n=== 18h. D42 斩杀警戒 + 斩杀找牌 Prompt 断言 ===");

  // -------------------------------------------------------------------------
  // 1) isNearLethal：三类触发 + 非斩杀区不误触发
  // -------------------------------------------------------------------------
  {
    // ① 敌方有效血量 ≤ 15（血 + 甲）
    const lowHp = mkBs({ oppHp: 12, oppArmor: 3 });
    assert(
      isNearLethal(snapOf(lowHp), { maxTotalDamage: 0 }) === true,
      `敌 12+3 血必须进斩杀警戒（阈值 ${NEAR_LETHAL_HP}）`
    );

    // ② 明面总伤 ≥ 敌方有效血量 - 4
    const closeGap = mkBs({ oppHp: 20, minions: [attacker(1, "甲", 3, 3)] });
    assert(
      isNearLethal(snapOf(closeGap), { maxTotalDamage: 20 - NEAR_LETHAL_GAP }) === true,
      "明面伤害只差 4 点时也必须进警戒"
    );

    // ③ 场攻本身够斩杀，但被嘲讽挡住
    const walled = mkBs({
      oppHp: 25,
      minions: [attacker(1, "甲", 9, 9), attacker(2, "乙", 9, 9), attacker(3, "丙", 9, 9)],
      oppMinions: [{ id: 90, entityName: "大墙", atk: 2, health: 12, taunt: true }],
    });
    assert(
      isNearLethal(snapOf(walled), { maxTotalDamage: 3 }) === true,
      "场攻够斩杀却被墙挡住，也必须进警戒"
    );

    // 非斩杀区：血厚、场攻小、没墙 → 不误触发
    const cold = mkBs({ oppHp: 30, minions: [attacker(1, "甲", 2, 2)] });
    assert(isNearLethal(snapOf(cold), { maxTotalDamage: 5 }) === false, "远未到斩杀线时不得误触发警戒");

    // 本地已经算出必斩 → 交给红卡短路，不再进警戒
    assert(isNearLethal(snapOf(lowHp), { hasLethal: true }) === false, "hasLethal 为真时不该再进警戒");

    // 不是我的回合 → 不算
    const notMyTurn = { ...mkBs({ oppHp: 10 }), isMyTurn: false };
    assert(isNearLethal(snapOf(notMyTurn), {}) === false, "对手回合不得触发斩杀警戒");

    // 对手已经死了 → 不算
    assert(isNearLethal(snapOf(mkBs({ oppHp: 0 })), {}) === false, "对手 0 血不是警戒区");

    // 文案：血量含甲、墙数、差多少伤
    const line = buildLethalWatchLine(snapOf(walled), { maxTotalDamage: 3 });
    assert(line.includes("敌 25 血(含甲)"), `警戒文案要标有效血量，实际 ${line}`);
    assert(line.includes("1 个嘲讽"), `警戒文案要标嘲讽数，实际 ${line}`);
    assert(/差 \d+|已够/.test(line), `警戒文案要说清差多少，实际 ${line}`);

    // 辅助函数
    const snapWalled = snapOf(walled);
    assert(countOppTaunts(snapWalled) === 1, "countOppTaunts 应数出 1 面墙");
    assert(
      boardAttackPotential(snapWalled) === 27,
      `场攻应为 27，实际 ${boardAttackPotential(snapWalled)}`
    );

    const coinSnap = snapOf(
      mkBs({
        hand: [
          { cardId: "GAME_005", entityName: "幸运币", cost: 0 },
          { cardId: "EX1_169", entityName: "激活", cost: 0 },
        ],
      })
    );
    assert(
      countTempMana(coinSnap) === 2,
      `幸运币 + 激活应算 2 张跳费，实际 ${countTempMana(coinSnap)}`
    );

    const killCtx = lethalSearchContext(snapOf(mkBs({ oppHp: 9, mana: 3 })), {});
    assert(
      killCtx.oppHp === 9 && killCtx.mana === 3 && killCtx.near === true,
      "lethalSearchContext 应带出血量/法力/是否警戒"
    );
  }

  // -------------------------------------------------------------------------
  // 2) 出牌 Prompt：【斩杀警戒】
  // -------------------------------------------------------------------------
  {
    // 敌 12 血 → 必须出现【斩杀警戒】
    const nearPrompt = buildCoachPrompt({
      boardSnapshot: snapOf(mkBs({ oppHp: 12, mana: 4 })),
      tactical: { active: true, hasLethal: false, maxTotalDamage: 6, oppEffectiveHp: 12 },
    });
    assert(nearPrompt.includes("【斩杀警戒】"), "进入斩杀射程时出牌 Prompt 必须带【斩杀警戒】");
    assert(nearPrompt.includes("敌 12 血(含甲)"), "警戒行要写清敌剩余有效血量");
    assert(
      nearPrompt.includes("过墙") && nearPrompt.includes("Buff/法强/跳费"),
      "警戒行必须点名过墙手段与 Buff/法强/跳费，否则 7B 只会上随从换怪"
    );

    // 敌 30 血、场攻 4 → 不得出现
    const farPrompt = buildCoachPrompt({
      boardSnapshot: snapOf(mkBs({ oppHp: 30, mana: 4 })),
      tactical: { active: true, hasLethal: false, maxTotalDamage: 4, oppEffectiveHp: 30 },
    });
    assert(!farPrompt.includes("【斩杀警戒】"), "远离斩杀线时不得注入斩杀警戒，否则 7B 会瞎冲脸");
  }

  // -------------------------------------------------------------------------
  // 3) 发现 Prompt：【斩杀找牌 · 剩 X 费】+ 费用硬闸
  // -------------------------------------------------------------------------
  {
    const candidates = [
      { cost: 1, name: "冰霜震击", typeLabel: "法术", effect: "造成 1 点伤害并冻结" },
      { cost: 5, name: "烈焰风暴", typeLabel: "法术", effect: "对所有敌方随从造成 4 点伤害" },
      { cost: 2, name: "寒冰箭", typeLabel: "法术", effect: "造成 3 点伤害并冻结" },
    ];

    // 3 费 + 手里幸运币 + 1 面墙 → 「剩 3 费 +1跳费」，费用闸按 4 费卡死
    const digPrompt = buildDiscoverPrompt({
      boardSnapshot: snapOf(
        mkBs({
          oppHp: 12,
          mana: 3,
          hand: [{ cardId: "GAME_005", entityName: "幸运币", cost: 0 }],
          oppMinions: [{ id: 90, entityName: "大墙", atk: 2, health: 6, taunt: true }],
        })
      ),
      candidates,
      deckName: "节奏法",
      tactical: { active: true, hasLethal: false, maxTotalDamage: 6, oppEffectiveHp: 12 },
    });
    assert(
      digPrompt.includes("【斩杀找牌 · 剩 3 费 +1跳费】"),
      `发现 Prompt 必须标剩余水晶与跳费。片段：${digPrompt.slice(0, 200)}`
    );
    assert(digPrompt.includes("1 个嘲讽"), "有墙时要提醒优先找过墙");
    assert(digPrompt.includes("费用必须 ≤ 4 费"), "费用闸必须把跳费算进去（3+1=4）");
    assert(
      digPrompt.includes("严禁推荐打不出的牌还谎称本回合斩杀"),
      "必须有防坑底线：不许推荐超费牌还谎称斩杀"
    );
    assert(
      digPrompt.length <= MAX_DISCOVER_PROMPT_CHARS,
      `发现 Prompt 应 <= ${MAX_DISCOVER_PROMPT_CHARS} 字符，实际 ${digPrompt.length}`
    );

    // 远离斩杀线时不得出现斩杀找牌块
    const calmPrompt = buildDiscoverPrompt({
      boardSnapshot: snapOf(mkBs({ oppHp: 30, mana: 3 })),
      candidates,
      deckName: "节奏法",
      tactical: { active: true, hasLethal: false, maxTotalDamage: 2, oppEffectiveHp: 30 },
    });
    assert(!calmPrompt.includes("【斩杀找牌"), "远离斩杀线时不得注入斩杀找牌块");

    // 手里没有跳费时不写「+N跳费」
    const noCoinPrompt = buildDiscoverPrompt({
      boardSnapshot: snapOf(mkBs({ oppHp: 9, mana: 5 })),
      candidates,
      tactical: { active: true, hasLethal: false, maxTotalDamage: 6, oppEffectiveHp: 9 },
    });
    assert(noCoinPrompt.includes("【斩杀找牌 · 剩 5 费】"), "没有跳费时标题只写剩余水晶");
    assert(!noCoinPrompt.includes("跳费】"), "没有跳费时不得写「+N跳费」");
  }

  console.log("[18h] 通过!");
};
