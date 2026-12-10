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
// D39 从 25 抬到 30：拼装标注（`[拼装:暮光神锤/亡语：召唤一个4…]`）单独就要 20 字上下，
// 25 字会把词条和拼装挤成互相截断。
const MAX_DYNAMIC_STATE_CHARS = 30;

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
function formatCardDynamicState(card, baseMeta, effectOf = null) {
  if (!card) return "";
  const base = baseMeta || {};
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

  const tags = HAND_TAG_LABELS.filter(([key]) => card[key]).map(([, label]) => label);
  if (tags.length > 0) parts.push(`[${tags.slice(0, 3).join("/")}]`);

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
    const rawName = String(first.name || "").trim();
    const rawId = String(first.cardId || "").trim();
    // 附魔 cardId（END_007e1 这类）解析不出中文名时不要塞进 Prompt，只留「强化」二字：
    // 模型看不懂牌号，但「这牌被强化过」本身就是决策信息。
    const named = rawName && rawName !== rawId && /[\u4e00-\u9fff]/.test(rawName);
    let enText = "";
    if (typeof effectOf === "function" && first.cardId) {
      enText = clipLine(effectOf(first.cardId) || "", 10);
    }
    const label = named ? `强化:${clipLine(rawName, 8)}` : "强化";
    parts.push(`[${label}${enText ? `/${enText}` : ""}]`);
  }

  if (parts.length === 0) return "";
  // 不加前导空格：拼接方自己决定要不要隔开，纯函数只管内容
  return clipLine(parts.join(" "), MAX_DYNAMIC_STATE_CHARS);
}

module.exports = {
  HAND_TAG_LABELS,
  MAX_DYNAMIC_STATE_CHARS,
  clipLine,
  formatCardDynamicState,
};
