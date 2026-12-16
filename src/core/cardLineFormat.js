"use strict";

const { getCardEffectText } = require("./cardTextIndex");
const { trimEllipsis, stripCardText } = require("./coachContext");
const { formatCardDynamicState, formatAuthorityState } = require("./cardDynamicState");

/**
 * 「一张牌一行」的格式化（D57 从 `aiCoach.js` 拆出）。
 *
 * 只做展示：把快照里的一张牌压成一行给 Prompt 看。判断与选优都不在这里。
 * 拆出来的理由是它只随「模型看得懂什么」变化（补效果、改字数、加未知标注），
 * 与 `aiCoach` 里那套守门 / 预算 / 压缩阶梯的变更频率完全不同。
 */

/** 全通道单卡完整原文上限（放宽至 100 字，不再短截断新卡关键异能/条件）。 */
const FULL_CARD_EFFECT_CHARS = 100;
const MINION_EFFECT_CHARS = FULL_CARD_EFFECT_CHARS;
/** 索引里查不到、但按类型必然有效果的牌，显式标注，别让模型自由发挥。 */
const UNKNOWN_EFFECT_LABEL = "[效果未知]";

/** 统一单卡中文原文格式化：查索引或回退原文，剥标签并按 maxChars 兜底。 */
function formatCardFullEffect(cardId, cardTextIndex, fallbackRaw = "", maxChars = FULL_CARD_EFFECT_CHARS) {
  const raw = (cardId ? getCardEffectText(cardId, cardTextIndex) : "") || fallbackRaw || "";
  return raw ? stripCardText(raw, maxChars) : "";
}

/** 武器简述：`源生之石 1/3：在你发现一张牌后...`（无武器返回 `"无"`）。 */
function formatWeaponBrief(weapon, cardTextIndex = null) {
  if (!weapon) return "无";
  const head = `${weapon.name ? `${trimEllipsis(weapon.name, 10)} ` : ""}${weapon.atk}/${weapon.durability}`;
  const eff = formatCardFullEffect(weapon.cardId, cardTextIndex);
  return eff ? `${head}：${eff}` : head;
}

/** 地标简述列表（附完整原文；无可用地标返回空串，由调用方决定是否写 `"无"`）。 */
function formatLocationsBrief(locations, cardTextIndex = null, { includeIds = false, includeCooldown = false } = {}) {
  const list = Array.isArray(locations) ? locations : [];
  const picked = (includeCooldown ? list : list.filter((l) => l && l.ready)).slice(0, 4);
  if (!picked.length) return "";
  return picked
    .map((l) => {
      const name = trimEllipsis((l && l.name) || "地标", 10);
      const status = l && (l.ready === false || l.cooldown > 0) ? "冷却" : "就绪";
      const meta = includeIds
        ? `(id=${l.id},${status}${l.charges != null ? `,${l.charges}耐` : ""})`
        : "";
      const eff = formatCardFullEffect(l && l.cardId, cardTextIndex);
      return `${name}${meta}${eff ? `：${eff}` : ""}`;
    })
    .join("; ");
}

/**
 * 可支配法力：剩余水晶 + 手牌里有一张幸运币就 +1（币本身 0 费，产出 1 费）。
 * 预算同时用于「哪些手牌补效果文本」和「方案 C 是否超费」，规则只在这里写一次。
 */
function handManaBudget(mana, hand) {
  const avail = Number(mana && mana.avail) || 0;
  const hasCoin = (Array.isArray(hand) ? hand : []).some((c) => c && c.isCoin);
  return { avail, budget: avail + (hasCoin ? 1 : 0), hasCoin };
}

/**
 * 一只随从一行：`3/3 费伍德树人(嘲讽,可打脸)：战吼：获得一个临时的法力水晶…`。
 *
 * D57：补效果文本。此前场上随从只有身材 + 词条，模型看得见「3/3 树人」却不知道它有战吼，
 * 光环/亡语/回合结束触发这类「不在身材上的信息」全部丢失 —— 这是它按名字硬套模板的直接原因。
 */
function formatMinionTags(m, includeRem, cardTextIndex = null, options = {}) {
  const tags = [];
  if (m.taunt) tags.push("嘲讽");
  if (m.shield) tags.push("圣盾");
  if (m.poisonous) tags.push("剧毒");
  if (m.lifesteal) tags.push("吸血");
  if (m.reborn) tags.push("复生");
  if (m.stealth) tags.push("潜行");
  if (m.dormant && !(Number(m.dormantTurns) > 0)) tags.push("休眠");
  if (m.sp) tags.push(`法强+${m.sp}`);
  if (includeRem && m.rem > 0) tags.push(m.canHitFace ? "可打脸" : "仅解场");
  const tagTxt = tags.length ? `(${tags.slice(0, 3).join(",")})` : "";
  const auth = formatAuthorityState(m, options);
  const effect = formatCardFullEffect(m && m.cardId, cardTextIndex, "", MINION_EFFECT_CHARS);
  const effTxt = effect ? `：${effect}` : "";
  return `${m.atk}/${m.hp} ${trimEllipsis(m.name || "随从", 8)}${tagTxt}${auth ? ` ${auth}` : ""}${effTxt}`;
}

/**
 * 单张手牌一行：`2费寒冰箭：对一个角色造成3点伤害，并使其冻结。[减费 1费(原2费)]`。
 *
 * D38：效果文本改为**给所有已知手牌都补**。原因：打不起的牌不等于没用 ——
 * 「这回合先花 4 费把它减到 1 费」这类配合，只有模型知道它有什么效果才想得出来。
 * `effectMode` 只在 Prompt 超长时降级用：
 *   all      → 全部补（默认）
 *   playable → 只补当前法力打得出的（先砍高费不可打牌的）
 *   none     → 全部不补（兜底）
 */
function formatHandCard(c, cardTextIndex, { effectMode = "all", budget = -1, count = 1 } = {}) {
  const costNum = Number(c.cost);
  const cost = c.cost == null || !Number.isFinite(costNum) ? "?" : costNum;
  const name = trimEllipsis(c.name || c.cardId, 9);
  const tail = c.quest ? "[任务]" : "";
  const playable = Number.isFinite(costNum) && costNum <= budget;
  const wantEffect = effectMode === "all" || (effectMode === "playable" && playable);
  const effect = wantEffect ? getCardEffectText(c.cardId, cardTextIndex) : "";
  // D57：法术/武器/地标/英雄必然有效果，索引里查不到就显式标「未知」；
  // 随从可能是白板，无法区分「白板」与「新卡缺数据」，宁少标不误标。
  const effectTxt = effect
    ? `：${effect}`
    : wantEffect && c.type && !/^(M|MINION)$/i.test(String(c.type))
      ? `：${UNKNOWN_EFFECT_LABEL}`
      : "";
  const dyn = formatCardDynamicState(c, c.base, (id) => getCardEffectText(id, cardTextIndex));
  return `${cost}费${name}${count > 1 ? `×${count}` : ""}${tail}${dyn ? ` ${dyn}` : ""}${effectTxt}`;
}

/**
 * 整排手牌一行；`effectMode` 见 formatHandCard。
 *
 * D79：同名牌合并成一条并显式写 `×N`（如 `2费愤怒×2`）。此前两张同名牌各占一条，
 * 7B 常把第二条当重复项忽略；合并后数量一眼可见，也省 Prompt 字数。
 * 只按**牌名**合并（展示口径），推演侧仍按实体逐张结算，两件事互不干扰。
 */
function buildHandText(handList, cardTextIndex, budget, effectMode) {
  if (!handList.length) return "空手牌";
  const groups = [];
  const byName = new Map();
  for (const c of handList) {
    const name = String((c && c.name) || (c && c.cardId) || "手牌");
    if (byName.has(name)) {
      groups[byName.get(name)].push(c);
      continue;
    }
    byName.set(name, groups.length);
    groups.push([c]);
  }
  return groups
    .map((cards) =>
      formatHandCard(cards[0], cardTextIndex, {
        effectMode,
        budget,
        count: cards.length,
      })
    )
    .join(", ");
}

module.exports = {
  FULL_CARD_EFFECT_CHARS,
  MINION_EFFECT_CHARS,
  UNKNOWN_EFFECT_LABEL,
  formatCardFullEffect,
  formatWeaponBrief,
  formatLocationsBrief,
  handManaBudget,
  formatMinionTags,
  formatHandCard,
  buildHandText,
};
