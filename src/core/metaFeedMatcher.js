"use strict";

const { CLASS_ENUM_TO_ZH, CLASS_ENUM_TO_EN } = require("./constants");

const HERO_ALIASES = new Map([
  ["死亡骑士", "死亡骑士"],
  ["死骑", "死亡骑士"],
  ["dk", "死亡骑士"],
  ["恶魔猎手", "恶魔猎手"],
  ["恶魔瞎", "恶魔猎手"],
  ["瞎", "恶魔猎手"],
  ["瞎子", "恶魔猎手"],
  ["dh", "恶魔猎手"],
  ["德鲁伊", "德鲁伊"],
  ["小德", "德鲁伊"],
  ["德", "德鲁伊"],
  ["猎人", "猎人"],
  ["猎", "猎人"],
  ["法师", "法师"],
  ["法", "法师"],
  ["圣骑士", "圣骑士"],
  ["圣骑", "圣骑士"],
  ["骑士", "圣骑士"],
  ["骑", "圣骑士"],
  ["牧师", "牧师"],
  ["牧", "牧师"],
  ["潜行者", "潜行者"],
  ["盗贼", "潜行者"],
  ["贼", "潜行者"],
  ["萨满祭司", "萨满祭司"],
  ["萨满", "萨满祭司"],
  ["萨", "萨满祭司"],
  ["术士", "术士"],
  ["术", "术士"],
  ["战士", "战士"],
  ["战", "战士"],
]);

for (const [enEnum, zh] of Object.entries(CLASS_ENUM_TO_ZH)) {
  HERO_ALIASES.set(enEnum.toLowerCase(), zh);
  const enLower = CLASS_ENUM_TO_EN[enEnum];
  if (enLower) HERO_ALIASES.set(enLower.toLowerCase(), zh);
}
HERO_ALIASES.set("death knight", "死亡骑士");
HERO_ALIASES.set("death-knight", "死亡骑士");
HERO_ALIASES.set("demon hunter", "恶魔猎手");
HERO_ALIASES.set("demon-hunter", "恶魔猎手");

const CLASS_SUFFIX_RE = /(?:死亡骑士|恶魔猎手|圣骑士|萨满祭司|德鲁伊|潜行者|dk|dh|死骑|圣骑|盗贼|萨满|猎人|法师|牧师|术士|战士|瞎|德|猎|法|骑|牧|贼|萨|术|战)$/i;

function normalizeHeroZh(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s) return "";
  return HERO_ALIASES.get(s.toLowerCase()) || "";
}

function toFiniteNum(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeCardStats(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const name = String(item.name || "").trim();
    if (!name) continue;
    out.push({ name, gain: toFiniteNum(item.gain) });
  }
  return out;
}

function normalizeMatchupList(raw) {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? [raw] : [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const hero = normalizeHeroZh(item.hero) || String(item.hero || "").trim();
    if (!hero) continue;
    out.push({ hero, winRate: toFiniteNum(item.winRate) });
  }
  return out;
}

function normalizeDeckEntry(slugKey, raw) {
  if (!raw || typeof raw !== "object") return null;
  const slug = String(raw.slug || slugKey || "").trim();
  const name = String(raw.name || "").trim();
  const hero = normalizeHeroZh(raw.hero) || String(raw.hero || "").trim();
  if (!slug && !name) return null;
  return {
    slug: slug || name,
    name: name || slug,
    hero,
    winRate: toFiniteNum(raw.winRate),
    games: Math.max(0, toFiniteNum(raw.games) || 0),
    mullKeep: normalizeCardStats(raw.mullKeep),
    mullDrop: normalizeCardStats(raw.mullDrop),
    favored: normalizeMatchupList(raw.favored),
    unfavored: normalizeMatchupList(raw.unfavored),
  };
}

/**
 * 解析 meta-feed.json（兼容对象字典或数组形态，unfavored 兼容单对象/数组/缺失）。
 */
function parseMetaFeed(raw) {
  let obj = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const rawDecks = obj.decks;
  if (!rawDecks || typeof rawDecks !== "object") return null;

  const decks = [];
  const decksBySlug = new Map();
  const entries = Array.isArray(rawDecks)
    ? rawDecks.map((d, idx) => [String((d && d.slug) || idx), d])
    : Object.entries(rawDecks);

  for (const [key, value] of entries) {
    const entry = normalizeDeckEntry(key, value);
    if (!entry) continue;
    decks.push(entry);
    decksBySlug.set(entry.slug, entry);
  }
  if (!decks.length) return null;

  return {
    updatedAt: obj.updatedAt ? String(obj.updatedAt) : null,
    decks,
    decksBySlug,
  };
}

function normCardKey(name) {
  return String(name == null ? "" : name)
    .trim()
    .toLowerCase()
    .replace(/[·•,，:：\s]/g, "");
}

function sanitizeDeckName(rawName) {
  const s = String(rawName == null ? "" : rawName)
    .trim()
    .replace(/^未知/, "")
    .trim();
  if (!s) return "";
  if (normalizeHeroZh(s)) return "";
  return s;
}

function stripClassSuffix(name) {
  return String(name || "").replace(CLASS_SUFFIX_RE, "").trim();
}

function bigramsOrChars(text) {
  const s = String(text || "").toLowerCase().replace(/[\s\-_·]/g, "");
  return new Set(Array.from(s));
}

function scoreNameMatch(queryName, queryEn, deck) {
  const qEn = String(queryEn || "").trim().toLowerCase();
  const slugLower = String(deck.slug || "").toLowerCase();
  if (qEn && slugLower && qEn === slugLower) {
    return { score: 100, tag: "slug" };
  }

  const qName = sanitizeDeckName(queryName);
  const dName = String(deck.name || "").trim();
  if (!qName || !dName) return { score: 0, tag: "" };

  const qLower = qName.toLowerCase();
  const dLower = dName.toLowerCase();
  if (qLower === dLower) return { score: 80, tag: "name_exact" };

  if (qLower.length >= 2 && dLower.length >= 2) {
    if (dLower.includes(qLower) || qLower.includes(dLower)) {
      const overlap = Math.min(qLower.length, dLower.length);
      return { score: 50 + Math.min(20, overlap * 3), tag: "name_contain" };
    }
  }

  const qStem = stripClassSuffix(qLower);
  const dStem = stripClassSuffix(dLower);
  if (qStem.length >= 2 && dStem.length >= 2) {
    if (qStem === dStem) return { score: 65, tag: "stem_exact" };
    if (dStem.includes(qStem) || qStem.includes(dStem)) {
      const overlap = Math.min(qStem.length, dStem.length);
      return { score: 40 + Math.min(18, overlap * 3), tag: "stem_contain" };
    }
  }

  const a = bigramsOrChars(qStem || qLower);
  const b = bigramsOrChars(dStem || dLower);
  if (a.size >= 2 && b.size >= 2) {
    let inter = 0;
    for (const ch of a) {
      if (b.has(ch)) inter += 1;
    }
    const union = a.size + b.size - inter;
    const jaccard = union > 0 ? inter / union : 0;
    if (inter >= 2 && jaccard >= 0.4) {
      return { score: Math.round(jaccard * 30), tag: "name_fuzzy" };
    }
  }
  return { score: 0, tag: "" };
}

/**
 * 匹配最接近的原型：按职业过滤，结合卡组名/slug 与已出现卡牌（mullKeep/mullDrop 重合度）打分。
 */
function matchMetaDeck(
  feedOrDecks,
  { hero = "", deckName = "", archetypeEn = "", seenCards = [], allowHeroFallback = false } = {}
) {
  const decks = Array.isArray(feedOrDecks)
    ? feedOrDecks
    : feedOrDecks && Array.isArray(feedOrDecks.decks)
      ? feedOrDecks.decks
      : [];
  if (!decks.length) return null;

  const rawHero = String(hero || "").trim();
  const normHero = normalizeHeroZh(rawHero);
  if (rawHero && !normHero) return null;

  const pool = normHero ? decks.filter((d) => d && d.hero === normHero) : decks;
  if (!pool.length) return null;

  const seenExact = new Set();
  const seenNorm = new Set();
  for (const c of Array.isArray(seenCards) ? seenCards : []) {
    const raw = String(c == null ? "" : c).trim();
    if (!raw) continue;
    seenExact.add(raw);
    const nk = normCardKey(raw);
    if (nk) seenNorm.add(nk);
  }

  let best = null;
  for (const deck of pool) {
    const nameHit = scoreNameMatch(deckName, archetypeEn, deck);
    let keepHits = 0;
    let dropHits = 0;
    const matchedCards = [];

    if (seenExact.size > 0) {
      for (const item of deck.mullKeep || []) {
        if (seenExact.has(item.name) || seenNorm.has(normCardKey(item.name))) {
          keepHits += 1;
          matchedCards.push(item.name);
        }
      }
      for (const item of deck.mullDrop || []) {
        if (seenExact.has(item.name) || seenNorm.has(normCardKey(item.name))) {
          dropHits += 1;
          matchedCards.push(item.name);
        }
      }
    }

    const score = nameHit.score + keepHits * 22 + dropHits * 14;
    if (score <= 0 && !allowHeroFallback) continue;

    const cand = {
      slug: deck.slug,
      deck,
      score,
      confidence: score >= 60 ? "high" : score > 0 ? "medium" : "low",
      keepHits,
      dropHits,
      matchedCards,
      matchedBy: [
        nameHit.tag,
        keepHits > 0 ? `keep:${keepHits}` : "",
        dropHits > 0 ? `drop:${dropHits}` : "",
      ].filter(Boolean),
    };

    if (
      !best ||
      cand.score > best.score ||
      (cand.score === best.score && cand.keepHits > best.keepHits) ||
      (cand.score === best.score &&
        cand.keepHits === best.keepHits &&
        cand.deck.games > best.deck.games)
    ) {
      best = cand;
    }
  }

  return best;
}

module.exports = {
  normalizeHeroZh,
  toFiniteNum,
  normCardKey,
  stripClassSuffix,
  parseMetaFeed,
  matchMetaDeck,
};
