"use strict";

/**
 * 全卡牌轻量功能打标器（D75）。
 *
 * 只吃 `cardTextIndex` 的文本 + 费用 + 类型，**零手写卡表**：
 * 新卡一进词库就自动带上标签，不用再补一份白名单。
 *
 * 七个通用标签（可多标签并存）：
 *   FACE_DMG    直伤——伤害未限定「只打随从」，能走脸
 *   AOE         群解——对所有随从 / 所有敌人 / 全场
 *   REMOVAL     单解——消灭 / 摧毁 / 变形 / 沉默 / 单点随从伤害
 *   SURVIVE     保命——回血 / 叠甲 / 免疫 / 全冻
 *   TAUNT       护脸——嘲讽 / 突袭（词条或文本都认）
 *   VALUE_CHAIN 资源——发现 / 衍生 / 抽牌 / 复制
 *   CHEAP_SPELL 低费法术——法术且 cost <= 2
 *
 * 「抉择」牌额外标 `chooseOne`：打分时由调用方拆分支、只取最高分支，
 * 不把两条分支的标签叠在一张牌上（否则二选一牌会白赚一倍权重）。
 */

const TAG_FACE_DMG = "FACE_DMG";
const TAG_AOE = "AOE";
const TAG_REMOVAL = "REMOVAL";
const TAG_SURVIVE = "SURVIVE";
const TAG_TAUNT = "TAUNT";
const TAG_VALUE_CHAIN = "VALUE_CHAIN";
const TAG_CHEAP_SPELL = "CHEAP_SPELL";

/** 固定顺序：输出稳定，测试与 UI 都按这个顺序读。 */
const TAG_ORDER = [
  TAG_FACE_DMG,
  TAG_AOE,
  TAG_REMOVAL,
  TAG_SURVIVE,
  TAG_TAUNT,
  TAG_VALUE_CHAIN,
  TAG_CHEAP_SPELL,
];

/** 中文短标签，给贴牌条/日志用；不参与打分。 */
const TAG_LABEL = {
  [TAG_FACE_DMG]: "直伤",
  [TAG_AOE]: "群解",
  [TAG_REMOVAL]: "单解",
  [TAG_SURVIVE]: "保命",
  [TAG_TAUNT]: "护脸",
  [TAG_VALUE_CHAIN]: "资源",
  [TAG_CHEAP_SPELL]: "低费法术",
};

const CHEAP_SPELL_MAX_COST = 2;

const AOE_RE =
  /对所有(敌方)?随从|对所有敌人|所有其他随从|所有其他敌人|其他所有随从|其他所有敌人|全场|每个(敌方)?随从|所有角色|消灭所有(敌方)?随从|消灭全部/;
const SURVIVE_RE =
  /恢复\s*\d+\s*点生命|获得\s*\d+\s*点护甲|免疫|冻结所有(敌方)?随从|冻结所有敌人|生命值变为/;
const TAUNT_RE = /嘲讽|突袭/;
const VALUE_RE =
  /发现|抽[^。；，]{0,6}张牌|抽牌|复制|召唤|置入[^。；，]{0,6}手牌|加入[^。；，]{0,4}手牌|洗入|获得一张|获取一张/;
const FREEZE_ALL_RE = /冻结所有(敌方)?随从|冻结所有敌人/;

/** 类型归一：dbf-map 用 M/S/W，本地牌表可能给 MINION/SPELL/中文。 */
function isSpellType(type) {
  const t = String(type || "").toUpperCase();
  return t === "S" || t === "SPELL" || t === "法术";
}

function toCost(value) {
  if (value == null || value === "" || value === "-") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** 文本里所有「造成 N 点伤害」的最大值；没有数字（等同于是/护甲值）返回 0。 */
function maxDamage(text) {
  let best = 0;
  const re = /造成\s*(\d+)\s*点伤害/g;
  let m = null;
  while ((m = re.exec(String(text || ""))) !== null) {
    const n = Number(m[1]) || 0;
    if (n > best) best = n;
  }
  return best;
}

/**
 * 这一句伤害是不是「只打随从」。
 *
 * 「对一个随从造成 3 点伤害」= 单解，不算直伤；
 * 「对一个敌人造成 3 点伤害」= 敌人含脸，算直伤。
 */
function isMinionOnlyDamage(clause) {
  const s = String(clause || "");
  if (!/随从/.test(s)) return false;
  if (/敌人|英雄|角色/.test(s)) return false;
  return /对(一个|单个|所有|每个|随机)?[^。；，]{0,10}随从[^。；，]{0,12}造成/.test(s);
}

/** 直伤：至少有一句伤害没有限定只打随从（也认「造成等同于护甲值的伤害」）。 */
function hasFaceDamage(text) {
  for (const clause of String(text || "").split(/[。；;]/)) {
    if (!/造成/.test(clause)) continue;
    if (/治疗|恢复/.test(clause)) continue;
    if (isMinionOnlyDamage(clause)) continue;
    if (/\d+\s*点伤害/.test(clause) || /造成等同于/.test(clause)) return true;
  }
  return false;
}

/** 单解：消灭 / 摧毁 / 变形 / 沉默 / 单点随从伤害 / 移回手牌。群灭走 AOE，不重复算。 */
function hasRemoval(text) {
  const s = String(text || "");
  if (/消灭(所有|全部)/.test(s)) return false;
  return (
    /消灭(一个|单个)?[^。；，]{0,20}随从/.test(s) ||
    /摧毁(一个)?[^。；，]{0,20}随从/.test(s) ||
    /变形成为|变形成|变形为/.test(s) ||
    /沉默(一个)?[^。；，]{0,16}随从/.test(s) ||
    /对(一个|单个)?(敌方)?随从[^。；，]{0,12}造成\s*\d+\s*点伤害/.test(s) ||
    /移回[^。；，]{0,6}手牌/.test(s)
  );
}

/** 回血/叠甲的量（取两项中的最大值）；免疫/全冻另行判定。 */
function parseSurviveAmount(text) {
  const s = String(text || "");
  let best = 0;
  let m = null;
  const heal = /恢复\s*(\d+)\s*点生命/g;
  while ((m = heal.exec(s)) !== null) best = Math.max(best, Number(m[1]) || 0);
  const armor = /获得\s*(\d+)\s*点护甲/g;
  while ((m = armor.exec(s)) !== null) best = Math.max(best, Number(m[1]) || 0);
  return best;
}

/** 全冻：明确写「冻结所有」，或「AOE + 冻结」（暴风雪这类把命中随从全冻住）。 */
function isFullFreeze(text) {
  const s = String(text || "");
  return FREEZE_ALL_RE.test(s) || (AOE_RE.test(s) && /冻结/.test(s));
}

/** 真正的救命机制：免疫 / 全冻，或数值回血（是否够拉出斩杀线由调用方算）。 */
function isTrueSave(text) {
  const s = String(text || "");
  return /免疫/.test(s) || isFullFreeze(s) || parseSurviveAmount(s) > 0;
}

/** 「抉择」拆分支：先按「；或」拆，拆不动再按第一个「或」拆。 */
function splitChooseOneBranches(text) {
  const s = String(text || "");
  if (!/抉择/.test(s)) return null;
  const body = s.replace(/^[\s\S]*?抉择\s*[：:]\s*/, "");
  let parts = body.split(/\s*[；;]\s*或\s*/);
  if (parts.length < 2) parts = body.split(/\s*或\s*/);
  const out = parts.map((p) => p.trim()).filter(Boolean);
  return out.length >= 2 ? out : null;
}

/**
 * 给一张牌打标。
 *
 * `flags` 是实体词条（`taunt` / `rush`）：随从的嘲讽突袭通常不写在文本里，
 * 只有实体表知道；没有实体就退化成纯文本判断。
 */
function tagCard({ cardId = "", cost = null, type = "", text = "", flags = null } = {}) {
  const body = String(text || "");
  const tags = [];
  if (hasFaceDamage(body)) tags.push(TAG_FACE_DMG);
  if (AOE_RE.test(body)) tags.push(TAG_AOE);
  if (hasRemoval(body)) tags.push(TAG_REMOVAL);
  if (SURVIVE_RE.test(body) || isFullFreeze(body)) tags.push(TAG_SURVIVE);
  if (TAUNT_RE.test(body) || (flags && (flags.taunt || flags.rush))) tags.push(TAG_TAUNT);
  if (VALUE_RE.test(body)) tags.push(TAG_VALUE_CHAIN);
  const numCost = toCost(cost);
  if (isSpellType(type) && numCost !== null && numCost <= CHEAP_SPELL_MAX_COST) {
    tags.push(TAG_CHEAP_SPELL);
  }
  const chooseOne = /抉择/.test(body);
  return {
    cardId: String(cardId || ""),
    tags: TAG_ORDER.filter((t) => tags.includes(t)),
    chooseOne,
    branches: chooseOne ? splitChooseOneBranches(body) : null,
    damage: maxDamage(body),
    surviveAmount: parseSurviveAmount(body),
  };
}

module.exports = {
  TAG_FACE_DMG,
  TAG_AOE,
  TAG_REMOVAL,
  TAG_SURVIVE,
  TAG_TAUNT,
  TAG_VALUE_CHAIN,
  TAG_CHEAP_SPELL,
  TAG_ORDER,
  TAG_LABEL,
  CHEAP_SPELL_MAX_COST,
  isSpellType,
  maxDamage,
  hasFaceDamage,
  hasRemoval,
  parseSurviveAmount,
  isFullFreeze,
  isTrueSave,
  splitChooseOneBranches,
  tagCard,
};
