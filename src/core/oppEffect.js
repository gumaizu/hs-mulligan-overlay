"use strict";

/**
 * D46 敌方持续效果：把「对面场上/头上挂着什么」压成一行，进出牌与发现 Prompt。
 *
 * 三类（任一有内容才出这一行）：
 *   ① 法术伤害 —— 英雄头像上的闪电徽章。7B 看到「法强 +2」才知道对手的解场/直伤更疼。
 *   ② 奥秘     —— 只给候选、不写结论（日志对未触发奥秘不吐 cardId）。文案固定带「未鉴定」。
 *   ③ 光环随从 —— 卡面文字里带「光环」的敌方随从，附一句短效果，否则光看身材看不出持续收益。
 *
 * 独立成模块的原因：`coachContext`（18KB）与 `aiCoach`（19KB）都贴着 20KB 红线，
 * 而且这条规矩出牌/发现两侧共用，放这里只有一处实现。
 */

// 敌方随从光环效果的单条上限：再长会把 Prompt 顶破，7B 也读不完
const MAX_AURA_CHARS = 26;
const MAX_AURA_MINIONS = 2;
const MAX_HINT_NAMES = 3;

function toNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** 从卡面文字里剥出「光环」那半句，供 Prompt 用。 */
function pickAuraText(text) {
  const s = String(text || "")
    .replace(/<[^>]+>/g, "")
    .replace(/\[x\]/gi, "")
    .replace(/[$#]/g, "")
    .replace(/\\n/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return "";
  const idx = s.indexOf("光环");
  if (idx < 0) return "";
  // 「光环」通常出现在句首（"光环：你的随从获得+1/+1"），从句首切更完整
  const head = s.slice(0, idx + 2);
  const tail = s.slice(idx + 2).replace(/^[：:，,\s]+/, "");
  const body = `${head}${tail ? `：${tail}` : ""}`;
  if (body.length <= MAX_AURA_CHARS) return body;
  return `${body.slice(0, MAX_AURA_CHARS - 1)}…`;
}

/**
 * 敌方场里带光环的随从 → `名字(光环：…)`。
 * 只认卡面真写了「光环」的，避免把普通随从的效果也塞进来（Prompt 会爆）。
 */
function collectAuraMinions(minions, cardTextIndex) {
  const list = Array.isArray(minions) ? minions : [];
  if (!list.length || !cardTextIndex || typeof cardTextIndex.get !== "function") return [];
  const out = [];
  for (const m of list) {
    if (!m) continue;
    const meta = m.cardId ? cardTextIndex.get(m.cardId) : null;
    const text = meta && meta.text ? meta.text : "";
    const aura = pickAuraText(text);
    if (!aura) continue;
    const name = String(m.name || m.entityName || (meta && meta.name) || "").trim();
    if (!name) continue;
    out.push(`${name}(${aura})`);
    if (out.length >= MAX_AURA_MINIONS) break;
  }
  return out;
}

/**
 * 【敌方持续】一行。没有任何持续效果时返回空串（调用方按「不注入」处理，
 * 不能留个空标题占 Prompt 预算）。
 */
function buildOppEffectLine({ boardSnapshot = null, cardTextIndex = null } = {}) {
  const snap = boardSnapshot || {};
  const opp = snap.opp || {};
  const parts = [];

  const sp = toNum(opp.spellPower);
  if (sp > 0) parts.push(`法强 +${sp}（对面解场/直伤都更疼）`);

  const secrets = toNum(opp.secretCount);
  if (secrets > 0) {
    const hints = (Array.isArray(opp.secretHints) ? opp.secretHints : [])
      .filter(Boolean)
      .slice(0, MAX_HINT_NAMES);
    parts.push(
      hints.length
        ? `${secrets} 个奥秘未鉴定（可能是 ${hints.join("/")}）`
        : `${secrets} 个奥秘未鉴定，别当没有`
    );
  }

  const auras = collectAuraMinions(opp.minions, cardTextIndex);
  if (auras.length) parts.push(`光环：${auras.join("、")}`);

  if (!parts.length) return "";
  return `【敌方持续】${parts.join(" · ")}`;
}

/**
 * 奥秘短语（行内复用）：口径与 `buildOppEffectLine` 完全一致，
 * 供【敌方场】这种已在拼的行尾追加，避免再开一行挤预算。
 */
function oppSecretBrief(opp) {
  const secrets = toNum(opp && opp.secretCount);
  if (secrets <= 0) return "";
  const hints = (Array.isArray(opp && opp.secretHints) ? opp.secretHints : [])
    .filter(Boolean)
    .slice(0, MAX_HINT_NAMES);
  return ` | 奥秘${secrets}个未鉴定${hints.length ? `（可能${hints.join("/")}）` : "，别当没有"}`;
}

module.exports = {
  MAX_AURA_CHARS,
  MAX_AURA_MINIONS,
  MAX_HINT_NAMES,
  pickAuraText,
  collectAuraMinions,
  buildOppEffectLine,
  oppSecretBrief,
};
