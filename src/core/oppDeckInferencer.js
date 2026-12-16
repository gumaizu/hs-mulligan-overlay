"use strict";

/**
 * 对手标准构筑概率推演 + 剩余关键牌反推（标准 37.2.2，纯本地零依赖）。
 *
 * 输入只有公开信息：对手职业 + 本局已打出/揭示的卡牌（跳过发现/衍生牌）。
 * 对 52 套标准构筑做软容错贝叶斯打分：招牌低频牌 ×4.5、通用职业牌 ×2.0，
 * 超满编或构筑外针对牌 ×0.15（不归零，兼容 1~2 张环境微调）。
 * 置信度 >= 0.40（或前二为近似形态）时，用主构筑关键牌减去已交张数反推剩余威胁。
 */

const { CLASS_ENUM_TO_ZH, normalizeCardId, isCoinCardId } = require("./constants");
const { VERSION, archetypes } = require("./standardDeckArchetypes");

const SIG_MULT = 4.5;
const GENERIC_MULT = 2.0;
const PENALTY_MULT = 0.15;
const MIN_CONFIDENCE = 0.4;
const MAX_POSTERIOR = 3;
const CLEAR_RE = /对所有(?:敌方)?(?:随从|角色|敌人)造成|消灭所有随从|对所有其他随从造成/;
const CLASS_ALIAS = {
  萨满: "萨满祭司",
  瞎子: "恶魔猎手",
  瞎: "恶魔猎手",
  盗贼: "潜行者",
  骑士: "圣骑士",
  小德: "德鲁伊",
  死骑: "死亡骑士",
};
const ZH_CLASSES = new Set(Object.values(CLASS_ENUM_TO_ZH));

function normId(raw) {
  return normalizeCardId(raw).toUpperCase();
}

function normalizeClass(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const key = s.toUpperCase().replace(/[\s_-]/g, "");
  if (CLASS_ENUM_TO_ZH[key]) return CLASS_ENUM_TO_ZH[key];
  if (ZH_CLASSES.has(s)) return s;
  if (CLASS_ALIAS[s]) return CLASS_ALIAS[s];
  for (const zh of ZH_CLASSES) if (s.includes(zh) || zh.includes(s)) return zh;
  return "";
}

// 启动时一次性解码：每套卡组的 normId -> 满编张数
const DECK_MAPS = new Map();
for (const a of archetypes) {
  const m = new Map();
  for (const [cardId, count] of a.cards) {
    const k = normId(cardId);
    m.set(k, (m.get(k) || 0) + (Number(count) || 0));
  }
  DECK_MAPS.set(a.id, m);
}

function collectPlayed(oppPlayed) {
  const counts = new Map();
  const list = Array.isArray(oppPlayed) ? oppPlayed : [];
  for (const raw of list) {
    if (raw == null) continue;
    const it = typeof raw === "string" ? { cardId: raw, count: 1 } : raw;
    const rawId = String(it.cardId || it.id || "").trim();
    if (!rawId || isCoinCardId(rawId) || /幸运币|硬币/.test(String(it.name || ""))) continue;
    // 发现/衍生牌不来自对手构筑，整条跳过（既不加分也不惩罚）
    if (it.created === true || it.isCreated === true) continue;
    const id = normId(rawId);
    if (!id) continue;
    const n = Math.max(1, Math.floor(Number(it.count) || 1));
    counts.set(id, (counts.get(id) || 0) + n);
  }
  return counts;
}

function buildFreq(candidates) {
  const freq = new Map();
  for (const a of candidates) {
    for (const k of DECK_MAPS.get(a.id).keys()) freq.set(k, (freq.get(k) || 0) + 1);
  }
  return freq;
}

function textOf(cardId, cardTextIndex) {
  if (!cardTextIndex || !cardId) return "";
  const get = (id) => {
    if (typeof cardTextIndex.get === "function") return cardTextIndex.get(id);
    return cardTextIndex[id];
  };
  const raw = get(cardId) || get(normalizeCardId(cardId)) || get(String(cardId).toUpperCase());
  if (!raw) return "";
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) return String(raw[raw.length - 1] || "");
  return String(raw.text || raw[1] || "");
}

function inferOpponentDeck(context = {}) {
  const ctx = context && typeof context === "object" ? context : {};
  const classZh = normalizeClass(ctx.oppClass);
  let candidates = classZh ? archetypes.filter((a) => a.heroClass === classZh) : archetypes.slice();
  if (!candidates.length) candidates = archetypes.slice();

  const counts = collectPlayed(ctx.oppPlayed);
  const playedCount = [...counts.values()].reduce((s, n) => s + n, 0);
  const rawMana = Number(ctx.oppMaxMana);
  const oppMaxMana = Number.isFinite(rawMana) && ctx.oppMaxMana !== null && ctx.oppMaxMana !== ""
    ? Math.max(0, Math.min(10, Math.floor(rawMana)))
    : 10;

  const freq = buildFreq(candidates);
  const sigFreq = Math.max(1, Math.ceil(candidates.length * 0.3));
  const entries = [...counts.entries()];

  const scored = candidates.map((a) => {
    const deckMap = DECK_MAPS.get(a.id);
    let weight = 1;
    const matchedCards = [];
    for (const [cardId, n] of entries) {
      const owned = deckMap.get(cardId) || 0;
      if (owned > 0) {
        matchedCards.push(cardId);
        const mult = (freq.get(cardId) || 0) <= sigFreq ? SIG_MULT : GENERIC_MULT;
        const hit = Math.min(n, owned);
        const over = Math.max(0, n - owned);
        for (let i = 0; i < hit; i++) weight *= mult;
        for (let i = 0; i < over; i++) weight *= PENALTY_MULT;
      } else {
        // 构筑外针对牌：软惩罚，不直接归零
        for (let i = 0; i < n; i++) weight *= PENALTY_MULT;
      }
    }
    return { id: a.id, name: a.name, weight, matchedCards };
  });

  const totalWeight = scored.reduce((s, x) => s + x.weight, 0) || 1;
  const ranked = scored
    .map((x) => ({
      id: x.id,
      name: x.name,
      prob: Math.round((x.weight / totalWeight) * 1000) / 1000,
      matchedCards: x.matchedCards,
    }))
    .sort((a, b) => b.prob - a.prob || a.id.localeCompare(b.id));

  const top = ranked[0] || null;
  const confidence = top ? top.prob : 0;
  const posterior = ranked.slice(0, MAX_POSTERIOR);

  // 前二是否近似形态（核心牌表高度重合，如克苏恩术 / 兆示术）
  let nearTwin = false;
  if (ranked.length >= 2 && ranked[1].prob >= 0.2) {
    const a = DECK_MAPS.get(ranked[0].id);
    const b = DECK_MAPS.get(ranked[1].id);
    let shared = 0;
    const keys = new Set([...a.keys(), ...b.keys()]);
    for (const k of keys) if (a.has(k) && b.has(k)) shared++;
    nearTwin = keys.size > 0 && shared / Math.min(a.size, b.size) >= 0.6;
  }

  let remainingKeyCards = [];
  let summary = "";
  if (!playedCount) {
    summary = classZh
      ? `${classZh}未交牌｜候选:${candidates.slice(0, MAX_POSTERIOR).map((a) => a.name).join("/")}`
      : "";
  } else if (top && (confidence >= MIN_CONFIDENCE || nearTwin)) {
    const topDef = archetypes.find((a) => a.id === top.id);
    const deckMap = DECK_MAPS.get(top.id);
    const limitMana = oppMaxMana + 1;
    const items = [];
    for (const kc of topDef.keyCards) {
      const key = normId(kc.cardId);
      const total = deckMap.get(key) || 0;
      if (total <= 0) continue;
      const remain = Math.max(0, total - (counts.get(key) || 0));
      if (remain <= 0) continue;
      const cost = Number(kc.cost) || 0;
      const txt = textOf(kc.cardId, ctx.cardTextIndex) || textOf(key, ctx.cardTextIndex);
      const threat = cost * 2 + (CLEAR_RE.test(txt) ? 12 : 0);
      items.push({
        cardId: kc.cardId,
        name: kc.name,
        cost,
        remain,
        total,
        playable: cost <= limitMana,
        threat,
      });
    }
    items.sort(
      (a, b) =>
        Number(b.playable) - Number(a.playable) ||
        b.threat - a.threat ||
        b.cost - a.cost ||
        a.name.localeCompare(b.name)
    );
    remainingKeyCards = items.map(({ threat, ...rest }) => rest);
    const head = `${top.name} ${Math.round(confidence * 100)}%`;
    if (remainingKeyCards.length) {
      const brief = remainingKeyCards
        .slice(0, 3)
        .map((k) => `${k.name}×${k.remain}(${k.cost}费)`)
        .join("、");
      summary = `${head}｜疑余关键: ${brief}`;
    } else {
      summary = `${head}｜关键牌已交清`;
    }
  } else {
    summary = `${classZh || "未知职业"}形态待定(${top ? `${top.name} ${Math.round(confidence * 100)}%` : "无候选"})`;
  }

  return {
    version: VERSION,
    oppClass: classZh,
    playedCount,
    topArchetype: top,
    confidence,
    posterior,
    nearTwin,
    remainingKeyCards,
    summary,
  };
}

module.exports = { inferOpponentDeck, normalizeClass };
