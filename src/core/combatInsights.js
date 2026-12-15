"use strict";

/**
 * 实战反哺核心模块（纯 Node，零 Electron）：
 *   1. 从 Power.log 提取己方完整胜局（过滤败局/未完成/战棋、过滤幸运币与衍生牌）；
 *   2. 复用 metaFeedClient 归类原型，聚合完整 avgPlayTurn 与高频 combos；
 *   3. 组装严格 < 20,000 B 的 combat-insights.json 产物，并优先保留本地胜局与高热度原型；
 *   4. 打法提炼、卡牌索引与校验逻辑已拆至 combatInsightsGuide.js（此处原名 re-export 保持兼容）。
 */

const { PowerLogParser } = require("./powerParser");
const { isCoinCardId } = require("./constants");
const { matchMetaDeck } = require("./metaFeedClient");
const guideModule = require("./combatInsightsGuide");

const MAX_COMBOS = 3;
const MAX_OUTPUT_BYTES = 19800;

const cardNameOf = (id, fb, idx) =>
  String(((id && idx && idx.get(String(id).trim())) || {}).name || fb || "").trim();

function extractWinningGamesFromLog(logText, { cardIdIndex = null } = {}) {
  if (!logText || typeof logText !== "string") return [];
  const parser = new PowerLogParser();
  const wins = [];
  let current = null;
  const ensure = () => current || (current = { seenCards: new Set(), plays: [] });

  parser.on("game:create", () => {
    current = { seenCards: new Set(), plays: [] };
  });
  parser.on("mulligan:start", (p) => {
    const cur = ensure();
    for (const c of (p && p.mulliganCards) || []) {
      if (!c || isCoinCardId(c.cardId)) continue;
      const name = cardNameOf(c.cardId, c.entityName, cardIdIndex);
      if (name) cur.seenCards.add(name);
    }
  });
  parser.on("card:played", (ev) => {
    if (!ev || ev.isCoinCard || isCoinCardId(ev.cardId)) return;
    const ent = ev.entityId != null ? parser.entities.get(ev.entityId) : null;
    if (ent && ent.isCreated) return;
    const name = cardNameOf(ev.cardId, ev.name || (ent && ent.entityName), cardIdIndex);
    if (!name) return;
    const cur = ensure();
    cur.seenCards.add(name);
    cur.plays.push({
      turn: Math.max(1, Number(ev.turn) || 1),
      name,
      cardId: String(ev.cardId || ""),
    });
  });
  parser.on("game:end", (p) => {
    const cur = ensure();
    if (p && p.result === "win" && !p.ignoredMode) {
      if (p.localPlayerId != null) {
        for (const e of parser.entities.values()) {
          if (
            !e ||
            e.controller !== p.localPlayerId ||
            !e.cardId ||
            e.isCreated ||
            e.isCoinCard ||
            isCoinCardId(e.cardId)
          ) {
            continue;
          }
          if (e.cardType === "HERO" || e.cardType === "HERO_POWER" || e.cardType === "ENCHANTMENT") {
            continue;
          }
          const name = cardNameOf(e.cardId, e.entityName, cardIdIndex);
          if (name) cur.seenCards.add(name);
        }
      }
      wins.push({
        fingerprint: String(p.fingerprint || ""),
        friendlyClassZh: String(p.friendlyClassZh || ""),
        oppClassZh: String(p.oppClassZh || ""),
        turns: Number(p.turns) || 0,
        seenCards: [...cur.seenCards],
        plays: cur.plays,
      });
    }
    current = null;
  });

  parser.feedText(logText);
  return wins;
}

function aggregateCombatInsights(
  games,
  metaFeed,
  { maxCardsPerDeck = 16, maxCombos = MAX_COMBOS } = {}
) {
  const bySlug = new Map();
  const seenFingerprints = new Set();

  for (const g of Array.isArray(games) ? games : []) {
    if (!g) continue;
    if (g.fingerprint) {
      if (seenFingerprints.has(g.fingerprint)) continue;
      seenFingerprints.add(g.fingerprint);
    }
    const match = matchMetaDeck(metaFeed, {
      hero: g.friendlyClassZh,
      seenCards: g.seenCards || [],
    });
    if (!match || !match.slug) continue;

    let acc = bySlug.get(match.slug);
    if (!acc) {
      acc = { cardStats: new Map(), comboCounts: new Map() };
      bySlug.set(match.slug, acc);
    }
    const byTurn = new Map();
    for (const play of Array.isArray(g.plays) ? g.plays : []) {
      if (!play || !play.name) continue;
      const turn = Math.max(1, Number(play.turn) || 1);
      const st = acc.cardStats.get(play.name) || { sumTurn: 0, count: 0 };
      st.sumTurn += turn;
      st.count += 1;
      acc.cardStats.set(play.name, st);
      const list = byTurn.get(turn) || [];
      list.push(play.name);
      byTurn.set(turn, list);
    }
    for (const seq of byTurn.values()) {
      for (let i = 0; i + 1 < seq.length; i++) {
        const a = seq[i];
        const b = seq[i + 1];
        if (!a || !b || a === b) continue;
        const key = `${a}\u0000${b}`;
        acc.comboCounts.set(key, (acc.comboCounts.get(key) || 0) + 1);
      }
    }
  }

  const insights = {};
  for (const [slug, acc] of bySlug.entries()) {
    const cards = [...acc.cardStats.entries()]
      .map(([name, st]) => ({
        name,
        count: st.count,
        avg: Math.round((st.sumTurn / st.count) * 10) / 10,
      }))
      .sort((a, b) => b.count - a.count || a.avg - b.avg || a.name.localeCompare(b.name))
      .slice(0, maxCardsPerDeck)
      .sort((a, b) => a.avg - b.avg || b.count - a.count || a.name.localeCompare(b.name));
    const avgPlayTurn = {};
    for (const c of cards) avgPlayTurn[c.name] = c.avg;
    const combos = [...acc.comboCounts.entries()]
      .map(([key, count]) => ({ cards: key.split("\u0000"), count }))
      .sort((a, b) => b.count - a.count || a.cards[0].localeCompare(b.cards[0]))
      .slice(0, maxCombos);
    insights[slug] = { avgPlayTurn, combos };
  }
  return insights;
}

/**
 * 组装最终 combat-insights.json 并强制控制在 < 20,000 B（默认 19,800 B 上限）。
 * 体积超限时优先保住含本地胜局的卡组及环境热度靠前（deckOrder 前列）的卡组。
 */
function buildCombatInsightsPayload({
  insights = {},
  guides = {},
  deckOrder = [],
  source = "hs-mulligan-overlay",
  updatedAt = new Date().toISOString(),
  maxBytes = MAX_OUTPUT_BYTES,
} = {}) {
  const allSlugs = [...new Set([...Object.keys(insights || {}), ...Object.keys(guides || {})])];
  const orderIndex = new Map((Array.isArray(deckOrder) ? deckOrder : []).map((s, i) => [s, i]));
  const rawOrder = new Map(allSlugs.map((s, i) => [s, i]));

  const hasLocalStats = (slug) => {
    const base = insights && insights[slug];
    if (!base) return false;
    const hasTurns = base.avgPlayTurn && Object.keys(base.avgPlayTurn).length > 0;
    const hasCombos = Array.isArray(base.combos) && base.combos.length > 0;
    return Boolean(hasTurns || hasCombos);
  };

  allSlugs.sort((a, b) => {
    const localDiff = (hasLocalStats(b) ? 1 : 0) - (hasLocalStats(a) ? 1 : 0);
    if (localDiff !== 0) return localDiff;
    const oa = orderIndex.has(a) ? orderIndex.get(a) : Infinity;
    const ob = orderIndex.has(b) ? orderIndex.get(b) : Infinity;
    if (oa !== ob) return oa - ob;
    return (rawOrder.get(a) || 0) - (rawOrder.get(b) || 0);
  });

  const merged = {};
  for (const slug of allSlugs) {
    const base = (insights && insights[slug]) || {};
    const rawGuide = guides && guides[slug] ? guides[slug] : base.guide || null;
    const guide = rawGuide && Object.keys(rawGuide).length > 0 ? rawGuide : null;
    merged[slug] = {
      avgPlayTurn: { ...(base.avgPlayTurn || {}) },
      combos: Array.isArray(base.combos)
        ? base.combos.map((c) => ({ cards: [...c.cards], count: c.count }))
        : [],
      ...(guide ? { guide } : {}),
    };
  }

  const payload = { updatedAt, source, insights: merged };
  const byteSize = () => Buffer.byteLength(JSON.stringify(payload), "utf8");
  const keys = Object.keys(merged);

  while (byteSize() > maxBytes) {
    let trimmed = false;
    for (let i = keys.length - 1; i >= 0 && byteSize() > maxBytes; i--) {
      const ck = Object.keys(merged[keys[i]].avgPlayTurn);
      if (ck.length > 0) {
        delete merged[keys[i]].avgPlayTurn[ck[ck.length - 1]];
        trimmed = true;
      }
    }
    if (trimmed) continue;
    for (let i = keys.length - 1; i >= 0 && byteSize() > maxBytes; i--) {
      if (merged[keys[i]].combos.length > 0) {
        merged[keys[i]].combos.pop();
        trimmed = true;
      }
    }
    if (!trimmed) {
      if (keys.length > 0) delete merged[keys.pop()];
      else break;
    }
  }
  return payload;
}

module.exports = {
  ...guideModule,
  MAX_COMBOS,
  MAX_OUTPUT_BYTES,
  extractWinningGamesFromLog,
  aggregateCombatInsights,
  buildCombatInsightsPayload,
};
