"use strict";

const { assert } = require("../helpers");
const {
  HAND_ROOM,
  DANGER_HP,
  PENALTY_CORE,
  PENALTY_COMBO,
  MAX_PENALTY,
  buildOrderContext,
  buildRetentionRules,
  orderPlays,
  retentionPenalty,
} = require("../../../src/core/turnOrderRules");
const { simulateTurnLines, LETHAL_SCORE } = require("../../../src/core/turnSimulator");

/**
 * 45. D78 跨回合规划（B）：核心组件保留权重 + 0 费跳费前置 + 信息牌前置。
 *
 *   ① 裸拍核心牌扣分（非必杀 / 非危急），配合锁只交一半按拆配合扣分；
 *   ② 必杀线 / 危急防守一律豁免，血线告急时不再谈留牌；
 *   ③ 0 费跳费（硬币 / 激活 / 伺机待发）强制最前，修 D68 跳费倒序；
 *   ④ 信息牌（VALUE_CHAIN）手牌 <9 前置、≥9 不前置（防爆牌）。
 */

const unit = (id, name, atk, hp, extra = {}) => ({ id, name, atk, hp, rem: 1, canHitFace: true, ...extra });

function mkSnap({ mana = 0, me = [], opp = [], oppHp = 20, myHp = 30, hand = [] } = {}) {
  return {
    active: true,
    isMyTurn: true,
    mana: { avail: mana, max: 10 },
    me: { hp: myHp, armor: 0, spellPower: 0, minions: me, hand },
    opp: { hp: oppHp, armor: 0, minions: opp },
  };
}

const filler = (n) => Array.from({ length: n }, (_, i) => ({ cardId: `F${i}`, name: `填充${i}`, cost: 1 }));
const line = (id, plays) => [{ id, label: id, plays, attack: "trade" }];

/** 核心终结牌：deckProfile 里点名的那张。 */
const CORE = { name: "巨型终结者", cardId: "BIG_FINISHER", cost: 8, type: "M", atk: 8, hp: 8 };
const CORE_PROFILE = {
  speed: "control",
  topCards: [{ cardId: "BIG_FINISHER", name: "巨型终结者", cost: 8, score: 6, reason: "终结" }],
};

module.exports = async function testCrossTurnOrder() {
  console.log("\n[45] D78 跨回合规划：核心组件保留权重 + 跳费 / 信息牌前置");

  // -------------------------------------------------------------------------
  // 1) 规则表：cardId 与牌名都要能命中，配合锁只认 ≥2 张的完整锁
  // -------------------------------------------------------------------------
  {
    const rules = buildRetentionRules({
      topCards: [{ cardId: "BIG_FINISHER", name: "巨型终结者", cost: 8 }],
      comboLocks: [
        { cards: ["组件甲", "组件乙"], tip: "留给伤害" },
        { cards: ["孤牌"], tip: "单张不算锁" },
        null,
      ],
    });
    assert(rules.core.has("BIG_FINISHER"), "核心牌 cardId 应进表（归一化大写）");
    assert(rules.core.has("巨型终结者"), "核心牌牌名应进表");
    assert(rules.locks.length === 1, `只保留 ≥2 张的配合锁，实际 ${rules.locks.length}`);
    assert(buildRetentionRules(null).core.size === 0, "没有画像时必须是空表");
  }

  // -------------------------------------------------------------------------
  // 2) 裸拍核心牌扣分：非必杀、非危急，扣分且只扣一次（上限 MAX_PENALTY）
  // -------------------------------------------------------------------------
  {
    const snap = mkSnap({ mana: 10, hand: [CORE, ...filler(2)] });
    const cands = line("naked", [{ ...CORE }]);
    const plain = simulateTurnLines(snap, cands, {});
    const guarded = simulateTurnLines(snap, cands, { deckProfile: CORE_PROFILE });
    assert(plain && guarded, "两种入参都应推演出结果");
    assert(
      guarded.score === plain.score - PENALTY_CORE,
      `裸拍核心牌应扣 ${PENALTY_CORE}，实际 ${plain.score} → ${guarded.score}`
    );
    const ctx = buildOrderContext(snap, { deckProfile: CORE_PROFILE });
    assert(ctx.urgent === false, "30 血空场不该判成危急");
    assert(retentionPenalty([CORE], ctx, { lethal: false, boardKill: 0 }) === PENALTY_CORE, "直调也应扣分");
    // 上限：两张核心牌同线裸拍不叠乘
    assert(
      retentionPenalty([CORE, CORE], ctx, { lethal: false, boardKill: 0 }) <= MAX_PENALTY,
      "同线多张核心牌不得叠乘破上限"
    );
  }

  // -------------------------------------------------------------------------
  // 3) 配合锁：全交不扣，只交一半按拆配合扣分
  // -------------------------------------------------------------------------
  {
    const A = { name: "组件甲", cardId: "COMBO_A", cost: 2, type: "S" };
    const B = { name: "组件乙", cardId: "COMBO_B", cost: 2, type: "S" };
    const profile = { topCards: [], comboLocks: [{ cards: ["组件甲", "组件乙"], tip: "留给伤害" }] };
    const snap = mkSnap({ mana: 10, hand: [A, B, ...filler(2)] });
    const ctx = buildOrderContext(snap, { deckProfile: profile });
    assert(retentionPenalty([A], ctx, {}) === PENALTY_COMBO, "只交一半应扣拆配合分");
    assert(retentionPenalty([A, B], ctx, {}) === 0, "两张都交算配合到位，不扣分");
  }

  // -------------------------------------------------------------------------
  // 4) 豁免一：必杀线把核心牌交出去不扣分
  // -------------------------------------------------------------------------
  {
    const snap = mkSnap({ mana: 10, me: [unit(1, "5/5", 5, 5)], oppHp: 4, hand: [CORE] });
    const cands = line("lethal", [{ ...CORE }]);
    const plain = simulateTurnLines(snap, cands, {});
    const guarded = simulateTurnLines(snap, cands, { deckProfile: CORE_PROFILE });
    assert(plain.score >= LETHAL_SCORE, `这条线应打死对手，实际 ${plain.score}`);
    assert(guarded.score === plain.score, "必杀线豁免保留惩罚");
    assert(buildOrderContext(snap, { deckProfile: CORE_PROFILE }).urgent === false, "满血必杀不算危急");
  }

  // -------------------------------------------------------------------------
  // 5) 豁免二：血线告急 / 被场攻压死时只谈保命，不谈留牌
  // -------------------------------------------------------------------------
  {
    const snap = mkSnap({ mana: 10, myHp: DANGER_HP - 1, opp: [unit(9, "6/6", 6, 6)], hand: [CORE] });
    const cands = line("panic", [{ ...CORE }]);
    const plain = simulateTurnLines(snap, cands, {});
    const guarded = simulateTurnLines(snap, cands, { deckProfile: CORE_PROFILE });
    assert(buildOrderContext(snap, { deckProfile: CORE_PROFILE }).urgent === true, "低血应判危急");
    assert(guarded.score === plain.score, "危急防守豁免保留惩罚");

    // 被对方场攻直接压死同样算危急
    const dead = mkSnap({ mana: 10, myHp: 20, opp: [unit(9, "20/20", 20, 20)] });
    assert(buildOrderContext(dead, {}).urgent === true, "场攻 ≥ 我血线应判危急");
  }

  // -------------------------------------------------------------------------
  // 6) 0 费跳费强制最前：修 D68 复盘扫出的跳费倒序
  // -------------------------------------------------------------------------
  {
    const draw = { name: "奥术智慧", cardId: "ARCANE_INTELLECT", cost: 3, type: "S" };
    const coin = { name: "幸运币", cardId: "GAME_005", cost: 0, type: "S" };
    const index = new Map([["ARCANE_INTELLECT", "抽两张牌。"]]);
    const ctx = { handSize: 4, cardTextIndex: index };

    assert(orderPlays([coin], ctx)[0].name === "幸运币", "单张直接原样返回");
    const ordered = orderPlays([draw, coin], ctx);
    assert(ordered[0].name === "幸运币", `0 费跳费应排最前，实际 ${ordered.map((x) => x.name).join(">")}`);
    // 没有牌面文本也能靠牌名认出硬币
    assert(orderPlays([draw, { name: "幸运币", cost: 0 }], { handSize: 4 })[0].name === "幸运币", "牌名兜底要生效");

    // 端到端：推演输出的路线里硬币也在最前
    const snap = mkSnap({ mana: 2, hand: [draw, coin, ...filler(2)] });
    const sim = simulateTurnLines(snap, line("ramp", [{ ...draw }, { ...coin }]), {});
    assert(sim.bestLine.plays[0].name === "幸运币", `推演路线应硬币先行，实际 ${sim.bestLine.plays[0].name}`);
  }

  // -------------------------------------------------------------------------
  // 7) 信息牌前置：手牌 <9 前置，≥9 不强行前置（防爆牌）
  // -------------------------------------------------------------------------
  {
    const info = { name: "奥术智慧", cardId: "ARCANE_INTELLECT", cost: 3, type: "S" };
    const other = { name: "寒冰箭", cardId: "FROSTBOLT", cost: 2, type: "S" };
    const index = new Map([["ARCANE_INTELLECT", "抽两张牌。"]]);

    const roomy = { handSize: HAND_ROOM - 1, cardTextIndex: index };
    const tight = { handSize: HAND_ROOM, cardTextIndex: index };
    assert(orderPlays([other, info], roomy)[0].name === "奥术智慧", "手牌 8 张时信息牌应前置");
    assert(orderPlays([other, info], tight)[0].name === "寒冰箭", "手牌 9 张时不该再前置信息牌");
    // 手牌数未知（0）时同样不前置，宁可不排也不猜
    assert(orderPlays([other, info], { cardTextIndex: index })[0].name === "寒冰箭", "手牌数未知时不前置");

    // 端到端：手牌 8 张 → 抽牌先行；手牌 9 张 → 原顺序
    const snap8 = mkSnap({ mana: 6, hand: [other, info, ...filler(6)] });
    const snap9 = mkSnap({ mana: 6, hand: [other, info, ...filler(7)] });
    const opts = { cardTextIndex: index };
    const sim8 = simulateTurnLines(snap8, line("info", [{ ...other }, { ...info }]), opts);
    const sim9 = simulateTurnLines(snap9, line("info", [{ ...other }, { ...info }]), opts);
    assert(sim8.bestLine.plays[0].name === "奥术智慧", `手牌 8 张应信息牌先行，实际 ${sim8.bestLine.plays[0].name}`);
    assert(sim9.bestLine.plays[0].name === "寒冰箭", `手牌 9 张应保持原顺序，实际 ${sim9.bestLine.plays[0].name}`);
  }

  // -------------------------------------------------------------------------
  // 8) 缺省安全降级：不给 deckProfile / cardTextIndex 时行为与旧版一致
  // -------------------------------------------------------------------------
  {
    const snap = mkSnap({ mana: 10, hand: [CORE, ...filler(2)] });
    const cands = line("plain", [{ ...CORE }]);
    const sim = simulateTurnLines(snap, cands, {});
    assert(sim && sim.bestLine.plays.length === 1, "没有画像也要照常推演");
    assert(retentionPenalty([CORE], buildOrderContext(snap, {}), {}) === 0, "没有画像时恒为 0 分惩罚");
  }

  console.log(
    "  [PASS] 裸拍扣分 + 配合锁拆半 + 必杀/危急豁免 + 0 费跳费最前 + 信息牌 <9 前置/≥9 不前置 + 缺省降级"
  );
};
