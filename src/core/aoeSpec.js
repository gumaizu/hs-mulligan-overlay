"use strict";

/**
 * AUTO-GENERATED ENTRY — 请勿手工编辑。
 *
 * 由 `scripts/gen-aoe-spec.js` 从 HearthstoneJSON 卡牌 dump 生成。
 * 源文件：cards.latest.json（共 8342 张卡）
 * 生成时间：2026-12-09
 *
 * 数据按首字母域分片在 `aoeSpecDataA/B/C.js`（各 <= 16 KB），本文件保留统一查询与导出入口。
 * 每条记录是定长元组：[名称, 费用, 范围, 类型, 伤害, 段数, 触发方式]
 */

const RAW = Object.assign(
  {},
  require("./aoeSpecDataA"),
  require("./aoeSpecDataB"),
  require("./aoeSpecDataC")
);

const FIELDS = ["name", "cost", "scope", "kind", "damage", "hits", "trigger"];

const SCOPE_LABEL = {
  enemy_minions: "群体",
  enemy_characters: "全体敌人",
  all_minions: "全场",
  all_characters: "全场",
  random_enemy_minions: "随机群",
  chain: "链式",
};

function decode(tuple) {
  const out = {};
  for (let i = 0; i < FIELDS.length; i++) out[FIELDS[i]] = tuple[i];
  return out;
}

/** 查一张卡的群体规格；不是群体解牌则返回 null。 */
function getAoeSpec(cardId) {
  if (!cardId) return null;
  const tuple = RAW[String(cardId)];
  return tuple ? decode(tuple) : null;
}

function isAoeCard(cardId) {
  return Boolean(cardId && RAW[String(cardId)]);
}

/** 给界面用的一句话标签，例如「群体 5伤」「全场 消灭」「随机群 2伤×5」。 */
function describeAoe(spec) {
  if (!spec) return "";
  const scope = SCOPE_LABEL[spec.scope] || "";
  const amount =
    spec.kind === "destroy"
      ? "消灭"
      : spec.kind === "damage"
        ? `${spec.damage}伤`
        : spec.kind === "stat"
          ? "改属性"
          : spec.kind === "copy"
            ? "复制对撞"
            : "变量";
  const times = spec.hits > 1 ? `×${spec.hits}` : "";
  return [scope, `${amount}${times}`].filter(Boolean).join(" ");
}

module.exports = {
  GENERATED_AT: "2026-12-09",
  SOURCE: "cards.latest.json",
  CARD_COUNT: Object.keys(RAW).length,
  getAoeSpec,
  isAoeCard,
  describeAoe,
};
