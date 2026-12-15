"use strict";

/**
 * 局内对手原型识别器（纯 Node，零 Electron）：
 *   - 过滤同职业雷达原型，命中 sig 按权重累加；
 *   - share 仅作轻微先验（只在 0 命中或平分时打破僵局）；
 *   - 输出 { state: 'unknown' | 'likely' | 'locked', slug, name, deck, matchedCards, topCandidates }。
 */

const { normalizeHeroZh, normCardKey } = require("./metaFeedClient");

function buildUnknownResult(topCandidates = []) {
  return {
    state: "unknown",
    slug: null,
    name: "",
    deck: null,
    matchedCards: [],
    topCandidates,
  };
}

function collectRevealedKeys(revealedCards) {
  const keys = new Set();
  for (const item of Array.isArray(revealedCards) ? revealedCards : []) {
    if (!item) continue;
    if (typeof item === "string") {
      const nk = normCardKey(item);
      if (nk) keys.add(nk);
    } else if (typeof item === "object") {
      if (item.isCreated === true) continue;
      const nk = normCardKey(item.name || item.entityName || "");
      if (nk) keys.add(nk);
    }
  }
  return keys;
}

/**
 * 识别当前对手最可能的构筑原型。
 */
function detectOpponentArchetype({
  oppClassZh = "",
  revealedCards = [],
  radarDecks = [],
} = {}) {
  const decks = Array.isArray(radarDecks)
    ? radarDecks
    : radarDecks && Array.isArray(radarDecks.decks)
      ? radarDecks.decks
      : [];
  const normClass = normalizeHeroZh(oppClassZh);
  if (!normClass || !decks.length) return buildUnknownResult();

  const pool = decks.filter((d) => d && normalizeHeroZh(d.cls || d.hero) === normClass);
  if (!pool.length) return buildUnknownResult();

  const sigDeckFreq = new Map();
  for (const deck of pool) {
    const seenInDeck = new Set();
    for (const s of deck.sig || []) {
      const nk = normCardKey(s && s.name);
      if (!nk || seenInDeck.has(nk)) continue;
      seenInDeck.add(nk);
      sigDeckFreq.set(nk, (sigDeckFreq.get(nk) || 0) + 1);
    }
  }

  const revealedKeys = collectRevealedKeys(revealedCards);
  const scored = [];
  for (const deck of pool) {
    let sigScore = 0;
    let uniqueCoreHits = 0;
    const matchedCards = [];
    const counted = new Set();

    for (const s of deck.sig || []) {
      const name = String((s && s.name) || "").trim();
      const nk = normCardKey(name);
      const weight = Number(s && s.weight) || 0;
      if (!nk || weight <= 0 || counted.has(nk) || !revealedKeys.has(nk)) continue;
      counted.add(nk);
      sigScore += weight;
      matchedCards.push(name);
      if (sigDeckFreq.get(nk) === 1 && weight >= 5) {
        uniqueCoreHits += 1;
      }
    }

    scored.push({
      deck,
      sigScore: Math.round(sigScore * 1000) / 1000,
      matchedCards,
      uniqueCoreHits,
      share: Number(deck.share) || 0,
    });
  }

  scored.sort(
    (a, b) =>
      b.sigScore - a.sigScore ||
      b.matchedCards.length - a.matchedCards.length ||
      b.share - a.share
  );

  const topCandidates = scored.slice(0, 3).map((s) => ({
    slug: s.deck.slug,
    name: s.deck.name,
    score: s.sigScore,
    matchedCount: s.matchedCards.length,
    share: s.share,
  }));

  const best = scored[0];
  const second = scored[1] || null;
  const gap = second ? Math.round((best.sigScore - second.sigScore) * 1000) / 1000 : best.sigScore;

  // 未打出特征牌、区分度不足或平分时不瞎猜
  if (
    !best ||
    best.matchedCards.length === 0 ||
    (second && gap <= 0) ||
    (second && gap < 1.5 && best.matchedCards.length === 1) ||
    best.sigScore < 2
  ) {
    return buildUnknownResult(topCandidates);
  }

  const isLocked =
    (best.matchedCards.length >= 2 && (!second || gap >= 2)) || best.uniqueCoreHits >= 1;

  return {
    state: isLocked ? "locked" : "likely",
    slug: best.deck.slug,
    name: best.deck.name,
    deck: best.deck,
    matchedCards: best.matchedCards,
    topCandidates,
  };
}

module.exports = {
  detectOpponentArchetype,
};
