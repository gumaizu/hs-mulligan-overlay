"use strict";

const H = require("../helpers");
const { assert } = H;

module.exports = async function () {
  console.log("\n=== 12. AOE 规格表（生成器规则 + 生成数据）断言 ===");

  const { classifyClause, classifyCard } = require("../../gen-aoe-spec");
  const { getAoeSpec, isAoeCard, describeAoe, CARD_COUNT } = require("../../../src/core/aoeSpec");

  // 12A: 生成结果不得退化 —— 生成器改坏时会产出空表或极少条目
  assert.ok(CARD_COUNT >= 300, `AOE 规格表条目过少（${CARD_COUNT}），生成器可能已损坏`);

  // 12B: 已知群体解牌必须命中，且范围/类型/伤害正确
  const cases = [
    ["CS2_032", "enemy_minions", "damage", 5, "烈焰风暴"],
    ["CS2_028", "enemy_minions", "damage", 2, "暴风雪"],
    ["CS2_093", "enemy_characters", "damage", 2, "奉献"],
    ["EX1_259", "enemy_minions", "damage", 3, "闪电风暴"],
    ["BOT_104", "all_minions", "damage", 5, "掷弹机器人（随机分配到所有非机械随从）"],
    ["EX1_407", "all_minions", "destroy", null, "绝命乱斗"],
    ["EX1_312", "all_minions", "destroy", null, "扭曲虚空"],
    ["BT_117", "all_minions", "damage", 1, "剑刃风暴"],
    ["AV_218", "all_minions", "variable", null, "群体变形"],
    ["NEW1_004", "all_minions", "variable", null, "消失"],
  ];
  for (const [id, scope, kind, damage, label] of cases) {
    const spec = getAoeSpec(id);
    assert.ok(spec, `${label}（${id}）应被识别为群体效果`);
    assert.strictEqual(spec.scope, scope, `${label} 的范围应为 ${scope}`);
    assert.strictEqual(spec.kind, kind, `${label} 的类型应为 ${kind}`);
    assert.strictEqual(spec.damage, damage, `${label} 的伤害应为 ${damage}`);
  }

  // 12C: 单体解牌绝不能进表 —— 这是上一版硬编码表之外的唯一新增风险
  for (const [id, label] of [
    ["CS2_029", "火球术"],
    ["CS2_024", "寒冰箭"],
    ["EX1_246", "妖术"],
    ["EX1_279", "炎爆术"],
  ]) {
    assert.strictEqual(getAoeSpec(id), null, `${label} 是单体，不得进群体规格表`);
    assert.strictEqual(isAoeCard(id), false);
  }

  // 12D: 版本变体（VAN_/CORE_）必须一并覆盖，否则实际对局会漏
  assert.ok(getAoeSpec("VAN_CS2_032"), "VAN_ 变体缺失");
  assert.ok(getAoeSpec("CORE_CS2_032"), "CORE_ 变体缺失");

  // 12E: 界面标签
  assert.strictEqual(describeAoe(getAoeSpec("CS2_032")), "群体 5伤");
  assert.strictEqual(describeAoe(getAoeSpec("EX1_407")), "全场 消灭");
  assert.strictEqual(describeAoe(null), "");

  // 12F: 分类规则反例 —— 用的都是真实卡牌文本，判错就会在牌桌上给错提醒
  assert.strictEqual(
    classifyClause("战吼：消灭所有其他友方随从"),
    null,
    "打自己人的群体效果不是对手威胁"
  );
  assert.strictEqual(
    classifyClause("随机对一个敌方随从造成$2点伤害"),
    null,
    "「随机对一个」是单体，不是 AOE"
  );
  assert.strictEqual(
    classifyClause("随机对两个敌方随从造成$2点伤害").scope,
    "random_enemy_minions",
    "「随机对两个」才是 AOE"
  );
  assert.strictEqual(
    classifyClause("随机将你的所有随从变形成为传说随从"),
    null,
    "变形自己的随从不是威胁"
  );
  const randomSplit = classifyClause("造成5点伤害，随机分配到所有敌人身上");
  assert.strictEqual(randomSplit.scope, "enemy_minions");
  assert.strictEqual(randomSplit.damage, 5);
  assert.strictEqual(
    classifyCard({ id: "T1", name: "测试", text: "对所有随从造成$3点伤害。", type: "SPELL", cost: 4 })
      .scope,
    "all_minions"
  );

  // 12G: 三类「非清除型」群体效果 —— 改属性 / 链式扩散 / 复制对撞
  //      它们都不是「对所有随从造成 N 点伤害」，旧规则全漏；判错会给错提醒
  for (const [id, scope, kind, label, tag] of [
    ["BOT_234", "all_minions", "stat", "全场 改属性", "萎缩射线（全场攻防变为1）"],
    ["EX1_619", "all_minions", "stat", "全场 改属性", "生而平等（全场生命值变为1）"],
    ["DRG_095", "enemy_minions", "stat", "群体 改属性", "维拉努斯（敌方生命值变为1）"],
    ["MIS_027", "chain", "variable", "链式 变量", "多米诺效应（沿场面左右扩散）"],
    ["BT_198", "enemy_minions", "copy", "群体 复制对撞", "灵魂之镜（复制敌方随从互撞）"],
  ]) {
    const spec = getAoeSpec(id);
    assert.ok(spec, `${tag}（${id}）应被识别为群体效果`);
    assert.strictEqual(spec.scope, scope, `${tag} 的范围应为 ${scope}`);
    assert.strictEqual(spec.kind, kind, `${tag} 的类型应为 ${kind}`);
    assert.strictEqual(describeAoe(spec), label, `${tag} 的标签应为「${label}」`);
  }

  // 12H: 非清除型群体的反例 —— 这些牌都不是「一次打到对面一片随从」，
  //      进表就会在牌桌上多一条假提醒。全部取自真实卡牌文本。
  for (const [id, label, why] of [
    ["AT_016", "迷乱", "攻防互换不是清除，不改变随从存活结论"],
    ["BOT_517", "引力翻转", "单体互换"],
    ["CFM_063", "化学怪人", "单体互换"],
    ["AV_256", "反射工程师", "打的是手牌不是场面"],
    ["DMF_534", "混乱套牌", "打的是牌库不是场面"],
    ["UNG_015", "守日者塔林姆", "「变为3」是增益，不是威胁"],
  ]) {
    assert.strictEqual(getAoeSpec(id), null, `${label}（${id}）不该进表：${why}`);
  }

  // 12I: 同一张牌多个分句命中时，威胁大的那个胜出
  //      巴罗夫领主 = 生命值变为1（stat）+ 对所有随从1伤（damage），必须报后者
  const barov = getAoeSpec("SCH_526");
  assert.ok(barov, "巴罗夫领主应被识别为群体效果");
  assert.strictEqual(barov.kind, "damage", "巴罗夫领主应报伤害而不是改属性");
  assert.strictEqual(describeAoe(barov), "全场 1伤");

  console.log(
    "  [PASS] AOE 规格表（10 类群体命中 + 5 类非清除型 + 4 类单体排除 + 6 类反例 + 版本变体 + 标签）"
  );
};
