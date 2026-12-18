"use strict";

const { assert } = require("../helpers");
const {
  TAG_FACE_DMG,
  TAG_AOE,
  TAG_REMOVAL,
  TAG_SURVIVE,
  TAG_TAUNT,
  TAG_VALUE_CHAIN,
  TAG_CHEAP_SPELL,
  tagCard,
  splitChooseOneBranches,
  parseSurviveAmount,
  isTrueSave,
  maxDamage,
} = require("../../../src/core/cardRoleTagger");

/**
 * 41. D75 全卡牌轻量功能打标器。
 *
 *   ① 七个标签全部由文本/费用/类型实时推，零手写卡表；
 *   ② 直伤与「只打随从」必须分清（后者是单解，不算走脸）；
 *   ③ AOE / 单解 / 保命 / 资源 / 低费法术可多标签并存；
 *   ④ 嘲讽突袭既认文本也认实体词条；
 *   ⑤ 「抉择」标记 + 分支拆分，供打分器只取最高分支。
 */

module.exports = async function runSection41() {
  console.log("\n=== 41. D75 卡牌功能打标（七标签 / 抉择分支）断言 ===");

  // -------------------------------------------------------------------------
  // 1) 直伤：未限定随从才算；只打随从走单解
  // -------------------------------------------------------------------------
  {
    const fireball = tagCard({ cardId: "CS2_029", cost: 4, type: "S", text: "造成6点伤害。" });
    assert(fireball.tags.includes(TAG_FACE_DMG), "火球术应为直伤");
    assert(fireball.damage === 6, `火球伤害应为 6，实际 ${fireball.damage}`);
    assert(!fireball.tags.includes(TAG_REMOVAL), "纯直伤不应误标单解");

    const frostbolt = tagCard({ cardId: "CS2_024", cost: 2, type: "S", text: "造成3点伤害，并使其冻结。" });
    assert(frostbolt.tags.includes(TAG_FACE_DMG), "寒冰箭可走脸，应标直伤");

    const pain = tagCard({
      cardId: "CS2_234",
      cost: 1,
      type: "S",
      text: "消灭一个攻击力小于或等于3的随从。",
    });
    assert(pain.tags.includes(TAG_REMOVAL), "暗言术：痛应标单解");
    assert(!pain.tags.includes(TAG_FACE_DMG), "只打随从的解牌不算直伤");

    const minionHit = tagCard({
      cardId: "TST_MH",
      cost: 2,
      type: "S",
      text: "对一个随从造成3点伤害。",
    });
    assert(minionHit.tags.includes(TAG_REMOVAL), "单点随从伤害应标单解");
    assert(!minionHit.tags.includes(TAG_FACE_DMG), "单点随从伤害不能走脸");

    const cleave = tagCard({
      cardId: "CS2_119",
      cost: 4,
      type: "S",
      text: "对一个敌人造成4点伤害，并对其他所有敌人造成1点伤害。",
    });
    assert(cleave.tags.includes(TAG_FACE_DMG), "横扫可走脸，应标直伤");
    assert(cleave.tags.includes(TAG_AOE), "横扫的溅射应标群解");
    assert(cleave.damage === 4, `横扫最大单段伤害应为 4，实际 ${cleave.damage}`);
  }

  // -------------------------------------------------------------------------
  // 2) AOE：所有随从 / 所有敌人 / 全场 / 消灭所有
  // -------------------------------------------------------------------------
  {
    const flamestrike = tagCard({
      cardId: "CS2_032",
      cost: 7,
      type: "S",
      text: "对所有敌方随从造成4点伤害。",
    });
    assert(flamestrike.tags.includes(TAG_AOE), "烈焰风暴应为群解");
    assert(!flamestrike.tags.includes(TAG_FACE_DMG), "只打敌方随从的 AOE 不走脸");

    const consecration = tagCard({
      cardId: "CS2_093",
      cost: 4,
      type: "S",
      text: "对所有敌人造成2点伤害。",
    });
    assert(consecration.tags.includes(TAG_AOE), "奉献应为群解");
    assert(consecration.tags.includes(TAG_FACE_DMG), "所有敌人含脸，应同时标直伤");

    const nova = tagCard({ cardId: "CS2_026", cost: 3, type: "S", text: "冻结所有敌方随从。" });
    assert(nova.tags.includes(TAG_SURVIVE), "全冻应标保命");
    assert(!nova.tags.includes(TAG_AOE), "全冻不造成伤害，不算群解");

    const wipe = tagCard({ cardId: "TST_WIPE", cost: 8, type: "S", text: "消灭所有随从。" });
    assert(wipe.tags.includes(TAG_AOE), "消灭所有随从应为群解");
    assert(!wipe.tags.includes(TAG_REMOVAL), "群灭不能重复算单解");
  }

  // -------------------------------------------------------------------------
  // 3) 单解：消灭 / 变形 / 沉默 / 移回
  // -------------------------------------------------------------------------
  {
    const poly = tagCard({ cardId: "CS2_022", cost: 4, type: "S", text: "使一个随从变形成为1/1的绵羊。" });
    assert(poly.tags.includes(TAG_REMOVAL), "变形术应标单解");

    const silence = tagCard({ cardId: "CS2_045", cost: 0, type: "S", text: "沉默一个随从。" });
    assert(silence.tags.includes(TAG_REMOVAL), "沉默应标单解");

    const sap = tagCard({ cardId: "EX1_581", cost: 2, type: "S", text: "将一个敌方随从移回其手牌。" });
    assert(sap.tags.includes(TAG_REMOVAL), "闷棍应标单解");
  }

  // -------------------------------------------------------------------------
  // 4) 保命：回血 / 叠甲 / 免疫 / 全冻
  // -------------------------------------------------------------------------
  {
    const heal = tagCard({ cardId: "CS2_007", cost: 3, type: "S", text: "恢复8点生命。" });
    assert(heal.tags.includes(TAG_SURVIVE), "治疗之触应标保命");
    assert(heal.surviveAmount === 8, `回血量应为 8，实际 ${heal.surviveAmount}`);

    const block = tagCard({ cardId: "EX1_606", cost: 3, type: "S", text: "获得5点护甲，抽一张牌。" });
    assert(block.tags.includes(TAG_SURVIVE), "盾牌格挡应标保命");
    assert(block.tags.includes(TAG_VALUE_CHAIN), "盾牌格挡应同时标资源");
    assert(block.surviveAmount === 5, `叠甲量应为 5，实际 ${block.surviveAmount}`);

    const immune = tagCard({ cardId: "TST_IMM", cost: 2, type: "S", text: "使一个随从获得免疫。" });
    assert(immune.tags.includes(TAG_SURVIVE), "免疫应标保命");
    assert(isTrueSave("使一个随从获得免疫。"), "免疫属于真救命");
    assert(isTrueSave("冻结所有敌方随从。"), "全冻属于真救命");
    assert(!isTrueSave("造成3点伤害。"), "纯伤害不是救命");
    assert(parseSurviveAmount("恢复3点生命，获得2点护甲。") === 3, "回血叠甲取最大值");
  }

  // -------------------------------------------------------------------------
  // 5) 嘲讽 / 突袭：文本与实体词条都认
  // -------------------------------------------------------------------------
  {
    const byFlag = tagCard({ cardId: "TST_T1", cost: 4, type: "M", text: "", flags: { taunt: true } });
    assert(byFlag.tags.includes(TAG_TAUNT), "实体词条 taunt 应标护脸");

    const byRush = tagCard({ cardId: "TST_T2", cost: 3, type: "M", text: "", flags: { rush: true } });
    assert(byRush.tags.includes(TAG_TAUNT), "实体词条 rush 应标护脸");

    const byText = tagCard({
      cardId: "TST_T3",
      cost: 2,
      type: "S",
      text: "使一个随从获得嘲讽。",
    });
    assert(byText.tags.includes(TAG_TAUNT), "文本里的嘲讽应标护脸");
  }

  // -------------------------------------------------------------------------
  // 6) 资源链 / 低费法术 / 多标签
  // -------------------------------------------------------------------------
  {
    const discover = tagCard({ cardId: "TST_V1", cost: 1, type: "S", text: "发现一张法术牌。" });
    assert(discover.tags.includes(TAG_VALUE_CHAIN), "发现应标资源");
    assert(discover.tags.includes(TAG_CHEAP_SPELL), "1 费法术应标低费法术");

    const draw = tagCard({ cardId: "TST_V2", cost: 3, type: "S", text: "抽两张牌。" });
    assert(draw.tags.includes(TAG_VALUE_CHAIN), "抽牌应标资源");
    assert(!draw.tags.includes(TAG_CHEAP_SPELL), "3 费法术不算低费");

    const summon = tagCard({ cardId: "TST_V3", cost: 5, type: "S", text: "召唤两个1/1的鱼人。" });
    assert(summon.tags.includes(TAG_VALUE_CHAIN), "召唤应标资源");

    const cheapMinion = tagCard({ cardId: "TST_V4", cost: 1, type: "M", text: "" });
    assert(!cheapMinion.tags.includes(TAG_CHEAP_SPELL), "随从再便宜也不是低费法术");

    const blizzard = tagCard({
      cardId: "CS2_028",
      cost: 6,
      type: "S",
      text: "对所有敌方随从造成2点伤害，并使其冻结。",
    });
    assert(blizzard.tags.includes(TAG_AOE), "暴风雪应标群解");
    assert(blizzard.tags.includes(TAG_SURVIVE), "暴风雪的全冻应标保命");
  }

  // -------------------------------------------------------------------------
  // 7) 抉择：标记 + 分支拆分
  // -------------------------------------------------------------------------
  {
    const text = "抉择：造成3点伤害；或获得3点护甲。";
    const card = tagCard({ cardId: "TST_C1", cost: 3, type: "S", text });
    assert(card.chooseOne === true, "抉择牌应标记 chooseOne");
    assert(Array.isArray(card.branches) && card.branches.length === 2, "抉择应拆出两条分支");
    assert(card.tags.includes(TAG_FACE_DMG) && card.tags.includes(TAG_SURVIVE), "整牌标签应含两分支");

    const branches = splitChooseOneBranches(text);
    assert(branches[0] === "造成3点伤害", `第一分支不符：${branches[0]}`);
    assert(branches[1] === "获得3点护甲。", `第二分支不符：${branches[1]}`);
    assert(splitChooseOneBranches("造成3点伤害。") === null, "非抉择牌不拆分支");

    assert(maxDamage("造成2点伤害，并对英雄造成4点伤害。") === 4, "多段伤害应取最大值");
  }

  // 8) 冲锋 / 吸血（文本与实体词条均生效）
  {
    const grom = tagCard({ cardId: "CORE_EX1_414", cost: 8, type: "M", text: "冲锋，激怒：+6攻击力。" });
    assert(grom.tags.includes(TAG_FACE_DMG), "文本冲锋应标直伤");
    const chargeFlag = tagCard({ cardId: "TST_CHG", cost: 4, type: "M", text: "", flags: { charge: true } });
    assert(chargeFlag.tags.includes(TAG_FACE_DMG), "实体 charge 应标直伤");
    const lsText = tagCard({ cardId: "TST_LS1", cost: 3, type: "M", text: "吸血" });
    assert(lsText.tags.includes(TAG_SURVIVE), "文本吸血应标保命");
    assert(!isTrueSave("吸血"), "纯吸血随从不应误判为即刻救命");
    const lsFlag = tagCard({ cardId: "TST_LS2", cost: 3, type: "M", text: "", flags: { lifesteal: true } });
    assert(lsFlag.tags.includes(TAG_SURVIVE), "实体 lifesteal 应标保命");
  }
};
