"use strict";

/**
 * D95：英雄技能的极短说明，供 `freePlan` 与 `lookahead` 两条 Prompt 共用。
 *
 * 卡表里英雄技能没有 `text` 字段，模型只能凭空猜；这里只收常见技能的一句话效果，
 * 未收录的标「效果未知」而不是瞎编。兹伊的力量额外带实时进度（`scriptDataNum1`），
 * 4/5 时给出「留双倍战吼」的明确授权。
 *
 * 从 `freePlan.js` 抽出：`freePlan` 依赖 `planCoach`（借 `extractJson`），
 * `planCoach` 反向 require 会成环，所以两边共用一个独立模块。
 */

const HERO_POWER_BRIEF = {
  图腾召唤: "召唤图腾",
  生命分流: "抽1张损2血",
  稳固射击: "打脸2伤",
  火焰冲击: "打1伤",
  变形: "变1/1",
  匕首精通: "装备1/2刀",
  兹伊的力量: "被动：第5张随从双倍战吼，注意留给强战吼怪",
};

const ZEE_T4_TIP =
  "进度4/5，下张随从双倍战吼；无强战吼且不危及生存时，允许空费留给下回合，勿用杂毛浪费";

function heroPowerBrief(heroPower) {
  const name = String((heroPower && heroPower.name) || "英雄技能");
  const brief = HERO_POWER_BRIEF[name] || "效果未知";
  if (name !== "兹伊的力量") return brief;
  const progress = Number(heroPower && heroPower.scriptDataNum1);
  if (!Number.isFinite(progress) || progress <= 0) return brief;
  if (progress === 4) return `${brief}；${ZEE_T4_TIP}`;
  return `${brief}；进度${Math.min(progress, 5)}/5`;
}

module.exports = { HERO_POWER_BRIEF, ZEE_T4_TIP, heroPowerBrief };
