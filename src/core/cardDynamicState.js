"use strict";

/**
 * 手牌 / 场上随从的「动态状态差量」格式化（D38 起，D39 加拼装）。
 *
 * 静态牌面看不出「这牌现在几费 / 现在多大 / 有没有被贴词条 / 有没有附魔 / 是不是拼装出来的」，
 * 而这几件事恰好决定它现在能不能打、打了值不值。所以只输出**与印刷值的差量**：
 *   `2费(原4费)` `5/6(原3/4)` `[圣盾/嘲讽]` `[强化:黑暗之赐]` `[拼装:暮光神锤/亡语：召唤一个4…]`
 * 没有任何变化时返回空串 —— 一条手牌多一个空格都不加，避免把 Prompt 撑长。
 *
 * 独立成文件的原因：`coachContext` 已经贴着 20KB 红线，而这块逻辑只依赖一个截断函数，
 * 拆出来彼此都轻松。本文件**零依赖**（不 require 任何东西），所以谁都能安全引用。
 */

const { lookupTokenFallback } = require("./tokenCardFallback");
const { lookupDarkGift, shortDarkGiftTag } = require("./darkGiftMeta");
const { HAND_LOCK_ENCHANTMENTS, DORMANT_ENCHANTMENT_IDS } = require("./debugOptionsParser");

// 锁手附魔的短原因（仅用于 `[不可打出][锁法术]` 这类附注，不改变主标记）。
const LOCK_REASON_BY_ID = {
  BE_EVENT_100E: "锁法术",
  BE_EVENT_101E: "锁随从",
  CATA_215E: "锁手附魔",
  EDR_526E: "锁手附魔",
  EDR_234E2: "锁手附魔",
  JAIL_987E: "锁手附魔",
};

// 展示词条：只有真的挂上了才出现，顺序即展示顺序。
const HAND_TAG_LABELS = [
  ["taunt", "嘲讽"],
  ["divineShield", "圣盾"],
  ["rush", "突袭"],
  ["charge", "冲锋"],
  ["lifesteal", "吸血"],
  ["reborn", "复生"],
  ["megaWindfury", "超级风怒"],
  ["windfury", "风怒"],
  ["poisonous", "剧毒"],
  ["elusive", "魔免"],
  ["stealth", "潜行"],
];

// 一张手牌的动态状态整体上限。超过这个长度会挤掉后面的效果文本，得不偿失。
// 48 字可完整容纳「身材差量 + 黑暗之赐名称与核心效果」。
const MAX_DYNAMIC_STATE_CHARS = 48;
// 随从行要同时容纳站位 / 休眠倒计时 / 突袭权限 / 锁手标记，单独放宽。
const MAX_MINION_STATE_CHARS = 80;

/** 休眠剩余回合：兼容随从自身字段与附魔型休眠（JAIL_850E / JAIL_997E3）。 */
function dormantTurnsOf(card) {
  if (!card) return 0;
  let turns = Math.max(Number(card.dormantTurns) || 0, Number(card.dormantEnchantTurns) || 0);
  for (const en of Array.isArray(card.enchantments) ? card.enchantments : []) {
    if (!en) continue;
    const id = String(en.cardId || "").trim().toUpperCase();
    if (DORMANT_ENCHANTMENT_IDS.has(id)) {
      turns = Math.max(turns, Number(en.scriptDataNum1) || 0, Number(en.dormantTurns) || 0);
    }
  }
  return turns;
}

/** 锁手原因：显式字段优先，其次从附魔表反查（BE_EVENT_100E 锁法术等）。 */
function lockReasonOf(card) {
  if (!card) return "";
  const explicit = String(card.cantPlayReason || card.lockReason || "").trim();
  if (explicit) return clipLine(explicit, 8);
  for (const en of Array.isArray(card.enchantments) ? card.enchantments : []) {
    if (!en) continue;
    const id = String(en.cardId || "").trim().toUpperCase();
    if (HAND_LOCK_ENCHANTMENTS.has(id)) return LOCK_REASON_BY_ID[id] || "锁手附魔";
  }
  return "";
}

/** 当回合刚入场的突袭随从：按权威 canHitFace 区分「可打脸 / 仅解随从」。 */
function rushAuthorityLabel(card, options) {
  if (!card || !card.rush || card.charge) return "";
  const opts = options || {};
  const justArrived =
    Boolean(opts.justPlayed) ||
    Boolean(card.justPlayed) ||
    (card.numTurnsInPlay != null && Number(card.numTurnsInPlay) === 0) ||
    Boolean(card.exhausted && card.canAttack !== false);
  if (!justArrived) return "";
  return card.canHitFace === true ? "[突袭·可打脸]" : "[突袭·仅解随从]";
}

/**
 * 权威状态标记（随从 / 手牌通用，字段缺失自动跳过）：
 * `[站位:2/4]` `[休眠1回合]` `[突袭·仅解随从]` `[不可打出][锁法术]`。
 * 站位只在 `options.total > 1` 或对象自带 total 时输出，单随从无噪声。
 */
function formatAuthorityState(card, options = {}) {
  if (!card) return "";
  const opts = options || {};
  const parts = [];
  const pos = Number(opts.pos != null ? opts.pos : card.pos != null ? card.pos : card.zonePos);
  const total = Number(opts.total != null ? opts.total : card.total != null ? card.total : card.boardTotal);
  if (Number.isFinite(pos) && Number.isFinite(total) && pos >= 1 && total > 1 && pos <= total) {
    parts.push(`[站位:${pos}/${total}]`);
  }
  const turns = dormantTurnsOf(card);
  if (turns > 0) parts.push(`[休眠${Math.min(turns, 9)}回合]`);
  else if (card.dormant) parts.push("[休眠]");
  const rush = rushAuthorityLabel(card, opts);
  if (rush) parts.push(rush);
  if (card.cantPlay === true) {
    const reason = lockReasonOf(card);
    parts.push(reason ? `[不可打出][${reason}]` : "[不可打出]");
  }
  return parts.join(" ");
}

function hasZhName(rawName, rawId) {
  const s = String(rawName || "").trim();
  return Boolean(s && s !== String(rawId || "").trim() && /[\u4e00-\u9fff]/.test(s));
}

/** 单行截断（会把换行压成空格），与 `coachContext.trimEllipsis` 同语义。 */
function clipLine(str, maxLen) {
  const s = String(str || "").replace(/\s+/g, " ").trim();
  if (s.length <= maxLen) return s;
  if (maxLen <= 1) return s.slice(0, maxLen);
  return `${s.slice(0, maxLen - 1)}…`;
}

/**
 * `effectOf` 可选，`(cardId) => 效果文本`，用来给附魔 / 拼装组件补一句效果摘要；
 * 不传就只显示名字。效果文本刻意不在这里解析：核心层不该知道文本库长什么样。
 */
function formatCardDynamicState(card, baseMeta, effectOf = null, options = {}) {
  if (!card) return "";
  const base = baseMeta || {};
  const opts = options && typeof options === "object" ? options : {};
  const parts = [];

  const costNum = Number(card.cost);
  const baseCost = Number(base.cost);
  if (Number.isFinite(costNum) && Number.isFinite(baseCost) && costNum !== baseCost) {
    parts.push(`${costNum}费(原${baseCost}费)`);
  }

  const atkNum = Number(card.atk);
  const hpNum = Number(card.hp);
  const baseAtk = Number(base.atk);
  const baseHp = Number(base.hp);
  if (
    Number.isFinite(atkNum) &&
    Number.isFinite(hpNum) &&
    Number.isFinite(baseAtk) &&
    Number.isFinite(baseHp) &&
    (atkNum !== baseAtk || hpNum !== baseHp)
  ) {
    parts.push(`${atkNum}/${hpNum}(原${baseAtk}/${baseHp})`);
  }

  const rushAuthority = rushAuthorityLabel(card, opts);
  const tags = HAND_TAG_LABELS.filter(([key]) => {
    if (key === "rush" && rushAuthority) return false;
    if (key === "divineShield") return Boolean(card.divineShield || card.shield);
    return Boolean(card[key]);
  }).map(([, label]) => label);
  if (tags.length > 0) parts.push(`[${tags.slice(0, 3).join("/")}]`);
  const authority = formatAuthorityState(card, opts);
  if (authority) parts.push(authority);

  // 拼装产物（D39）：`[拼装:暮光神锤/亡语：召唤一个4…]`。名字查不到就只留 `[拼装]`，
  // 组件牌号（CORE_OG_031 这类）对模型没意义，塞进去只是噪声。
  const asm = card.assembled;
  if (asm && typeof asm === "object") {
    const asmName = String(asm.name || "").trim();
    const named = asmName && /[\u4e00-\u9fff]/.test(asmName);
    const asmText =
      asm.cardId && typeof effectOf === "function" ? clipLine(effectOf(asm.cardId) || "", 10) : "";
    const label = named ? `拼装:${clipLine(asmName, 6)}` : "拼装";
    parts.push(`[${label}${asmText ? `/${asmText}` : ""}]`);
  }

  const enchants = Array.isArray(card.enchantments) ? card.enchantments : [];
  if (enchants.length > 0) {
    const first = enchants[0] || {};
    const rawId = String(first.cardId || "").trim();
    const fb = rawId ? lookupTokenFallback(rawId) || lookupDarkGift(rawId) : null;
    const rawName = String(first.name || (fb && fb.name) || "").trim();
    // 附魔 cardId（END_007e1 这类）解析不出中文名时不要塞进 Prompt，只留「强化」二字：
    // 模型看不懂牌号，但「这牌被强化过」本身就是决策信息。
    const named = hasZhName(rawName, rawId);
    const isDarkGift = Boolean(first.isDarkGift);
    let enText = "";
    if (typeof effectOf === "function" && rawId) {
      enText = clipLine(effectOf(rawId) || "", 22);
    }
    if (!enText && fb && fb.text) enText = clipLine(fb.text, 22);
    const prefix = isDarkGift ? "黑暗之赐" : "强化";
    const label = named && (!isDarkGift || rawName !== "黑暗之赐")
      ? `${prefix}:${clipLine(rawName, 8)}`
      : prefix;
    parts.push(`[${label}${enText ? `/${enText}` : ""}]`);
  } else if (card.hasDarkGift) {
    parts.push("[黑暗之赐]");
  }
  if (Number(card.extraBattlecries) > 0 && !parts.some((p) => /战吼/.test(p))) {
    parts.push("[双倍战吼]");
  }

  if (parts.length === 0) return "";
  const limit = Number(opts.maxChars) > 0
    ? Number(opts.maxChars)
    : opts.minion
      ? MAX_MINION_STATE_CHARS
      : MAX_DYNAMIC_STATE_CHARS;
  // 不加前导空格：拼接方自己决定要不要隔开，纯函数只管内容
  return clipLine(parts.join(" "), limit);
}

function formatBonusTag({ name = "", text = "", isDarkGift = false } = {}) {
  const prefix = isDarkGift ? "黑暗之赐" : "附魔";
  const cleanName = clipLine(name, 8);
  const cleanText = clipLine(text, 28);
  const head = cleanName && (!isDarkGift || cleanName !== "黑暗之赐") ? `${prefix}·${cleanName}` : prefix;
  return cleanText ? `[${head}：${cleanText}]` : `[${head}]`;
}

/**
 * 解析发现候选随从的身材与附加效果（黑暗之赐 `DARK_GIFT_ENTITY` + 可见 `ATTACHED` 附魔）。
 */
function resolveDiscoverCandidateEnhancements(
  entity,
  { meta = null, entities = null, cardIdIndex = null, effectOf = null } = {}
) {
  let statsLabel = "";
  const isMinion =
    (entity && entity.cardType === "MINION") ||
    (meta && /^(M|MINION)$/i.test(String(meta.type || "")));
  const atk = entity ? Number(entity.atk) : NaN;
  const hp = entity ? Number(entity.health) : NaN;
  if (isMinion && Number.isFinite(atk) && Number.isFinite(hp) && (atk > 0 || hp > 0)) {
    const baseAtk = meta && meta.atk != null ? Number(meta.atk) : NaN;
    const baseHp = meta && meta.hp != null ? Number(meta.hp) : NaN;
    if (Number.isFinite(baseAtk) && Number.isFinite(baseHp) && (atk !== baseAtk || hp !== baseHp)) {
      statsLabel = `${atk}/${hp}(原${baseAtk}/${baseHp})`;
    } else {
      statsLabel = `${atk}/${hp}`;
    }
  }

  const bonuses = [];
  const lookupName = (cid, fallbackName) => {
    const m = cid && cardIdIndex && typeof cardIdIndex.get === "function" ? cardIdIndex.get(cid) : null;
    const fb = cid ? lookupTokenFallback(cid) || lookupDarkGift(cid) : null;
    const candidate = (m && m.name) || fallbackName || (fb && fb.name) || "";
    return hasZhName(candidate, cid) ? String(candidate).trim() : "";
  };
  const pushBonus = (cid, rawName, isDarkGift) => {
    if (bonuses.length >= 2) return;
    const cardId = String(cid || "").trim();
    const name = lookupName(cardId, rawName);
    const fb = cardId ? lookupTokenFallback(cardId) || lookupDarkGift(cardId) : null;
    const idxText = cardId && typeof effectOf === "function" ? clipLine(effectOf(cardId) || "", 28) : "";
    const text = idxText || (fb && fb.text ? clipLine(fb.text, 28) : "");
    if (!name && !text && !isDarkGift) return;
    const baseId = cardId.replace(/e\d*$/i, "");
    const dup = bonuses.some(
      (b) =>
        (cardId && (b.cardId === cardId || b.cardId.replace(/e\d*$/i, "") === baseId)) ||
        (name && b.name === name) ||
        (text && b.text === text)
    );
    if (!dup) bonuses.push({ cardId, name, text, isDarkGift: Boolean(isDarkGift) });
  };

  if (entity && entity.darkGiftEntityId && entities && typeof entities.get === "function") {
    const dg = entities.get(entity.darkGiftEntityId);
    if (dg && dg.cardId) {
      pushBonus(dg.cardId, dg.entityName, true);
    }
  }
  if (entity && entity.id != null && entities && typeof entities.values === "function") {
    for (const x of entities.values()) {
      if (
        !x ||
        x.cardType !== "ENCHANTMENT" ||
        x.attachedTo !== entity.id ||
        x.enchantmentInvisible ||
        x.zone === "GRAVEYARD" ||
        x.zone === "REMOVEDFROMGAME"
      ) {
        continue;
      }
      pushBonus(x.cardId, x.entityName, Boolean(x.isNightmareBonus));
    }
  }

  const dgFirst = bonuses.find((b) => b && b.isDarkGift) || bonuses[0] || null;
  const shortBonusTag = dgFirst ? shortDarkGiftTag(dgFirst) : "";

  return {
    statsLabel,
    bonuses,
    bonusLabel: bonuses.map(formatBonusTag).join(""),
    shortBonusTag,
  };
}

/** 发现 Prompt 的紧凑手牌格式：普通牌保持 `牌名(X费)`，带黑暗之赐/附魔时附带身材与强化。 */
function formatHandCardBrief(card, effectOf = null) {
  const name = (card && (card.name || card.cardId)) || "手牌";
  const cost = card && card.cost;
  const hasCost = cost != null && Number.isFinite(Number(cost));
  const enchants = card && Array.isArray(card.enchantments) ? card.enchantments : [];
  const hasDarkGift = Boolean(card && card.hasDarkGift);

  if (!hasDarkGift && enchants.length === 0) {
    return hasCost ? `${name}(${Number(cost)}费)` : String(name);
  }

  const first = enchants[0] || {};
  const rawId = String(first.cardId || "").trim();
  const fb = rawId ? lookupTokenFallback(rawId) || lookupDarkGift(rawId) : null;
  const rawName = String(first.name || (fb && fb.name) || "").trim();
  const isDg = Boolean(first.isDarkGift || hasDarkGift);
  const idxText = rawId && typeof effectOf === "function" ? clipLine(effectOf(rawId) || "", 16) : "";
  const enText = idxText || (fb && fb.text ? clipLine(fb.text, 16) : "");
  const prefix = isDg ? "黑暗之赐" : "强化";
  const enHead =
    hasZhName(rawName, rawId) && (!isDg || rawName !== "黑暗之赐")
      ? `${prefix}·${clipLine(rawName, 8)}`
      : prefix;
  const bonus = `[${enHead}${enText ? `:${enText}` : ""}]`;
  const hasStats =
    card && card.atk != null && card.hp != null && (Number(card.atk) > 0 || Number(card.hp) > 0);
  const metaParts = [];
  if (hasCost) metaParts.push(`${Number(cost)}费`);
  if (hasStats) metaParts.push(`${Number(card.atk)}/${Number(card.hp)}`);
  const meta = metaParts.join(" ");
  return meta ? `${name}(${meta} ${bonus})` : `${name}(${bonus})`;
}

module.exports = {
  HAND_TAG_LABELS,
  MAX_DYNAMIC_STATE_CHARS,
  MAX_MINION_STATE_CHARS,
  LOCK_REASON_BY_ID,
  clipLine,
  dormantTurnsOf,
  lockReasonOf,
  rushAuthorityLabel,
  formatAuthorityState,
  formatCardDynamicState,
  resolveDiscoverCandidateEnhancements,
  formatHandCardBrief,
};
