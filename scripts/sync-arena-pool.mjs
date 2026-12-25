// 地下竞技场（3负 / arena-underground）当季活卡池 + HearthstoneJSON 全量底座 + 选牌评分表导出脚本。
// 产物：data/arena-pool-catalog.json（全量分析底座）与 data/arena-tier-scores.json（轻量选牌评分表）。
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_FILE = path.join(ROOT, "data", "arena-pool-catalog.json");
const TIER_OUT_FILE = path.join(ROOT, "data", "arena-tier-scores.json");
const LOCAL_CARDS_FALLBACK = path.join(ROOT, "data", "cards-open.json");

const MODE = "arena-underground";
const TIME_PERIOD = "last-patch";
const CONTEXT = "global";

const ARENA_CARD_MATCH_STATS_URL = "https://static.zerotoheroes.com/api/arena/stats/cards/%modeFilter%/%timePeriod%/%context%.gz.json";
const ARENA_CARD_DRAFT_STATS_URL = "https://static.zerotoheroes.com/api/arena/stats/draft/%modeFilter%/%timePeriod%/%context%.gz.json";
const ARENA_CLASS_STATS_URL = "https://static.zerotoheroes.com/api/arena/stats/classes/%modeFilter%/%timePeriod%/overview.gz.json";
const DISCOVERY_POOL_URL = "https://static.zerotoheroes.com/api/arena/stats/discover/latest.gz.json";
const HSJSON_URL = "https://api.hearthstonejson.com/v1/latest/zhCN/cards.json";

const fillUrl = (tpl) => tpl.replace("%modeFilter%", MODE).replace("%timePeriod%", TIME_PERIOD).replace("%context%", CONTEXT);

export const URLS = {
  matchStats: fillUrl(ARENA_CARD_MATCH_STATS_URL),
  draftStats: fillUrl(ARENA_CARD_DRAFT_STATS_URL),
  classStats: fillUrl(ARENA_CLASS_STATS_URL),
  discoverPool: DISCOVERY_POOL_URL,
  hsjson: HSJSON_URL,
};

const PLAYABLE_TYPES = new Set(["MINION", "SPELL", "WEAPON", "LOCATION", "HERO", "HERO_POWER"]);
const SKIP_SETS = new Set(["BATTLEGROUNDS", "MERCENARIES", "LETTUCE", "TB", "MISSIONS", "CREDITS", "CHEAT", "HERO_SKINS", "SLUSH"]);
const DERIVED_SUFFIX_RE = /^(?:t\d*|e\d*|p\d*|h\d*|a\d*|b\d*|c\d*|d\d*|s\d*|g\d*|m\d*|w\d*|l\d*|_[a-z0-9]+)$/i;

/** 完整清洗中文卡牌效果文本（不截断，保留完整效果供 Colab 分析）。 */
export function cleanFullText(raw) {
  return String(raw == null ? "" : raw)
    .replace(/<[^>]*>/g, "")
    .replace(/\[x\]/gi, "")
    .replace(/[$#](\d+)/g, "$1")
    .replace(/\$/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function fetchJsonAuto(url, { timeoutMs = 30000, optional = false } = {}) {
  try {
    const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const text = (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b ? zlib.gunzipSync(buf) : buf).toString("utf8");
    return { data: JSON.parse(text), finalUrl: res.url || url, ok: true };
  } catch (err) {
    if (optional) return { data: null, finalUrl: url, ok: false, error: err?.message || String(err) };
    throw new Error(`拉取失败 ${url}: ${err?.message || err}`);
  }
}

function extractBuild(finalUrl) {
  const m = /\/v1\/([^/]+)\//.exec(String(finalUrl || ""));
  if (!m) return null;
  const seg = decodeURIComponent(m[1]);
  return /^\d+$/.test(seg) ? seg : null;
}

function pickCardFields(raw) {
  const card = {
    id: raw.id,
    dbfId: raw.dbfId ?? null,
    name: raw.name || "",
    type: raw.type || "",
    cardClass: raw.cardClass || "NEUTRAL",
    set: raw.set || "",
    cost: raw.cost ?? null,
    text: cleanFullText(raw.text),
  };
  if (raw.rarity) card.rarity = raw.rarity;
  if (Array.isArray(raw.classes) && raw.classes.length) card.classes = raw.classes.slice();
  if (raw.multiClassGroup) card.multiClassGroup = raw.multiClassGroup;
  if (raw.attack != null) card.attack = raw.attack;
  if (raw.health != null) card.health = raw.health;
  if (raw.durability != null) card.durability = raw.durability;
  if (raw.armor != null) card.armor = raw.armor;
  if (raw.spellDamage != null) card.spellDamage = raw.spellDamage;
  if (raw.spellSchool) card.spellSchool = raw.spellSchool;
  if (Array.isArray(raw.races) && raw.races.length) card.races = raw.races.slice();
  if (Array.isArray(raw.mechanics) && raw.mechanics.length) card.mechanics = raw.mechanics.slice();
  if (Array.isArray(raw.referencedTags) && raw.referencedTags.length) card.referencedTags = raw.referencedTags.slice();
  if (raw.collectible != null) card.collectible = Boolean(raw.collectible);
  return card;
}

function normalizeMatchStats(entry) {
  if (!entry || typeof entry !== "object") return null;
  const s = entry.matchStats?.stats || entry.stats || entry;
  const out = {};
  for (const k of [
    "drawn",
    "drawnThenWin",
    "inHand",
    "inHandThenWin",
    "inStartingHand",
    "inStartingHandThenWin",
    "inMulligan",
    "inMulliganThenWin",
    "keptInMulligan",
    "keptInMulliganThenWin",
    "playedOnCurve",
    "playedOnCurveThenWin",
    "playedAnyTime",
    "playedAnyTimeThenWin",
    "inDeck",
    "inDeckThenWin",
    "totalGames",
    "totalWins",
  ]) {
    if (typeof s[k] === "number") out[k] = s[k];
  }
  const drawn = out.drawn || 0;
  const inDeck = out.inDeck || out.totalGames || 0;
  if (drawn > 0 && typeof out.drawnThenWin === "number") out.drawnWinrate = +(out.drawnThenWin / drawn).toFixed(4);
  if (inDeck > 0 && typeof (out.inDeckThenWin ?? out.totalWins) === "number") {
    out.deckWinrate = +((out.inDeckThenWin ?? out.totalWins) / inDeck).toFixed(4);
  }
  return Object.keys(out).length ? out : null;
}

function normalizeDraftStats(entry) {
  const byWins = entry?.statsByWins;
  if (!byWins || typeof byWins !== "object") return null;
  const all = byWins["0"] || {};
  const hi = byWins["6"] || {};
  const out = {};
  if (typeof all.offered === "number") out.totalOffered = all.offered;
  if (typeof all.picked === "number") out.totalPicked = all.picked;
  if (out.totalOffered > 0 && typeof out.totalPicked === "number") {
    out.pickRate = +(out.totalPicked / out.totalOffered).toFixed(4);
  }
  if (typeof hi.offered === "number") out.highWinsOffered = hi.offered;
  if (typeof hi.picked === "number") out.highWinsPicked = hi.picked;
  if (out.highWinsOffered > 0 && typeof out.highWinsPicked === "number") {
    out.pickRateHighWins = +(out.highWinsPicked / out.highWinsOffered).toFixed(4);
  }
  if (out.pickRate != null && out.pickRateHighWins != null) {
    out.pickRateImpact = +(out.pickRateHighWins - out.pickRate).toFixed(4);
  }
  return Object.keys(out).length ? out : null;
}

function extractStatsList(payload) {
  if (!payload || typeof payload !== "object") return [];
  if (Array.isArray(payload.stats)) return payload.stats;
  if (Array.isArray(payload.cards)) return payload.cards;
  if (Array.isArray(payload)) return payload;
  return [];
}

const EXCLUDE_DERIVED_RE = /(?:_Puzzle|Puzzle|_Story|_Brawl|_Merc|_BG|_TB)/i;
const CARD_ROOT_RE = /^([A-Z0-9]+(?:_[A-Z]+)?_\d+)/i;

function cardRootKey(cardId) {
  const m = CARD_ROOT_RE.exec(String(cardId || ""));
  return m ? m[1].toUpperCase() : String(cardId || "").toUpperCase();
}

function buildHsIndex(rawCards) {
  const byId = new Map();
  const byDbf = new Map();
  const rootIndex = new Map();
  for (const raw of rawCards) {
    if (!raw || !raw.id) continue;
    if (SKIP_SETS.has(raw.set)) continue;
    byId.set(raw.id, raw);
    if (raw.dbfId != null) byDbf.set(Number(raw.dbfId), raw);
    if (!raw.collectible && PLAYABLE_TYPES.has(raw.type) && !EXCLUDE_DERIVED_RE.test(raw.id)) {
      const root = cardRootKey(raw.id);
      const keys = new Set([root, root.replace(/^CORE_/, "")]);
      for (const k of keys) {
        if (!k) continue;
        if (!rootIndex.has(k)) rootIndex.set(k, []);
        rootIndex.get(k).push(raw);
      }
    }
  }
  return { byId, byDbf, rootIndex };
}

function resolveDerivedForCard(baseRaw, { byId, byDbf, rootIndex }, maxDepth = 3) {
  const found = new Set();
  const queue = [{ raw: baseRaw, depth: 0 }];
  const visited = new Set([baseRaw.id]);

  const enqueue = (targetRaw, depth) => {
    if (!targetRaw || !targetRaw.id || visited.has(targetRaw.id)) return;
    if (SKIP_SETS.has(targetRaw.set) || EXCLUDE_DERIVED_RE.test(targetRaw.id)) return;
    visited.add(targetRaw.id);
    if (PLAYABLE_TYPES.has(targetRaw.type) && targetRaw.id !== baseRaw.id) {
      found.add(targetRaw.id);
    }
    if (depth < maxDepth) queue.push({ raw: targetRaw, depth });
  };

  while (queue.length > 0) {
    const { raw, depth } = queue.shift();
    const explicitIds = [];
    if (Array.isArray(raw.relatedCards)) explicitIds.push(...raw.relatedCards);
    if (Array.isArray(raw.entourage)) explicitIds.push(...raw.entourage);
    for (const ref of explicitIds) {
      const target = typeof ref === "number" ? byDbf.get(ref) : byId.get(String(ref));
      enqueue(target, depth + 1);
    }
    if (raw.heroPowerDbfId != null) enqueue(byDbf.get(Number(raw.heroPowerDbfId)), depth + 1);

    const root = cardRootKey(raw.id);
    const stripped = root.replace(/^CORE_/, "");
    const candidates = [...(rootIndex.get(root) || []), ...(stripped !== root ? rootIndex.get(stripped) || [] : [])];
    for (const cand of candidates) {
      if (cand.id === raw.id) continue;
      if (cardRootKey(cand.id).replace(/^CORE_/, "") === stripped) enqueue(cand, depth + 1);
    }
  }
  return Array.from(found).sort();
}

function extractDiscoverSet(discoverData) {
  const ids = new Set();
  const walk = (node) => {
    if (!node) return;
    if (typeof node === "string" && /^[A-Z0-9_]+$/i.test(node)) ids.add(node);
    else if (Array.isArray(node)) node.forEach(walk);
    else if (typeof node === "object") Object.values(node).forEach(walk);
  };
  walk(discoverData);
  return ids;
}

async function loadHsJson() {
  const res = await fetchJsonAuto(URLS.hsjson, { timeoutMs: 45000, optional: true });
  if (res.ok && Array.isArray(res.data)) {
    return { rawCards: res.data, build: extractBuild(res.finalUrl) || "latest", source: "HearthstoneJSON-live" };
  }
  if (fs.existsSync(LOCAL_CARDS_FALLBACK)) {
    const local = JSON.parse(fs.readFileSync(LOCAL_CARDS_FALLBACK, "utf8"));
    return { rawCards: Object.values(local.cards || {}), build: local._meta?.build || "local", source: "local-cards-open.json" };
  }
  throw new Error(`无法加载 HearthstoneJSON（网络失败且本地缺失 ${LOCAL_CARDS_FALLBACK}）`);
}

export function buildTierScores(catalog) {
  const classBaselines = {};
  for (const c of catalog.classes || []) {
    if ((c.totalGames || 0) >= 5000 && c.playerClass) {
      classBaselines[String(c.playerClass).toUpperCase()] = +(c.totalsWins / c.totalGames).toFixed(4);
    }
  }
  const baseVals = Object.values(classBaselines);
  const globalAvg = baseVals.length ? baseVals.reduce((a, b) => a + b, 0) / baseVals.length : 0.55;
  const K = 500;
  const tierCounts = { S: 0, A: 0, B: 0, C: 0, D: 0 };
  const rows = [];

  for (const card of catalog.pool || []) {
    const m = card.stats?.match;
    if (!m || (m.drawn || 0) < 100 || m.drawnWinrate == null) continue;
    const clsList = Array.isArray(card.classes) && card.classes.length ? card.classes : [card.cardClass || "NEUTRAL"];
    const bases = clsList.map((x) => classBaselines[String(x).toUpperCase()]).filter((v) => v != null);
    const base = bases.length ? bases.reduce((a, b) => a + b, 0) / bases.length : globalAvg;
    const delta = (m.drawn * m.drawnWinrate + K * base) / (m.drawn + K) - base;
    let curveBonus = 0;
    let onCurveWr = null;
    if ((m.playedOnCurve || 0) >= 500 && typeof m.playedOnCurveThenWin === "number") {
      onCurveWr = +(m.playedOnCurveThenWin / m.playedOnCurve).toFixed(4);
      const curveDelta = (m.playedOnCurve * onCurveWr + K * base) / (m.playedOnCurve + K) - base;
      const w = (card.cost ?? 5) <= 3 ? 0.35 : (card.cost ?? 5) <= 5 ? 0.2 : 0.1;
      curveBonus = Math.min(12, Math.max(0, (curveDelta - delta) * 400 * w));
    }
    const d = card.stats?.draft;
    let pickBonus = 0;
    if (d?.pickRateHighWins != null && (d.highWinsOffered || 0) >= 300) {
      const impact = d.pickRateImpact || 0;
      pickBonus = Math.max(-8, Math.min(10, (d.pickRateHighWins - 0.333) * 18 + impact * 40));
    }
    const score = +Math.max(0, Math.min(100, 60 + delta * 400 + curveBonus + pickBonus)).toFixed(1);
    const tier = score >= 82 ? "S" : score >= 70 ? "A" : score >= 58 ? "B" : score >= 46 ? "C" : "D";
    tierCounts[tier] += 1;
    const row = { id: card.id, name: card.name, cost: card.cost, cardClass: card.cardClass, score, tier, delta: +delta.toFixed(4), drawnWr: m.drawnWinrate, drawn: m.drawn };
    if (card.classes?.length) row.classes = card.classes;
    if (onCurveWr != null) {
      row.onCurveWr = onCurveWr;
      row.onCurveDelta = +(onCurveWr - m.drawnWinrate).toFixed(4);
    }
    if (d?.pickRate != null) {
      row.pickRate = d.pickRate;
      if (d.pickRateHighWins != null) row.pickRateHighWins = d.pickRateHighWins;
      if (d.pickRateImpact != null) row.pickRateImpact = d.pickRateImpact;
    }
    if (card.derivedCardIds?.length) {
      const names = card.derivedCardIds.slice(0, 4).map((id) => catalog.derived[id]?.name).filter(Boolean);
      if (names.length) row.derived = names;
    }
    rows.push(row);
  }
  rows.sort((a, b) => b.score - a.score || b.delta - a.delta || b.drawn - a.drawn);
  const cards = {};
  for (const r of rows) cards[r.id] = r;
  return {
    _meta: {
      mode: catalog._meta.mode,
      timePeriod: catalog._meta.timePeriod,
      firestoneLastUpdated: catalog._meta.firestoneLastUpdated,
      generatedAt: catalog._meta.generatedAt,
      formula: "drawnDelta(K=500) + onCurveBonus(<=12) + highWinsPickBonus(-8..+10)",
      classBaselines,
      counts: { scored: rows.length, ...tierCounts },
    },
    cards,
  };
}

async function main() {
  const [matchRes, draftRes, classRes, discoverRes, hsRes] = await Promise.all([
    fetchJsonAuto(URLS.matchStats),
    fetchJsonAuto(URLS.draftStats, { optional: true }),
    fetchJsonAuto(URLS.classStats, { optional: true }),
    fetchJsonAuto(URLS.discoverPool, { optional: true }),
    loadHsJson(),
  ]);

  const matchMap = new Map();
  for (const s of extractStatsList(matchRes.data)) {
    if (s?.cardId) matchMap.set(s.cardId, normalizeMatchStats(s));
  }
  const draftMap = new Map();
  let draftPopulated = 0;
  for (const s of extractStatsList(draftRes.data)) {
    if (!s?.cardId) continue;
    const norm = normalizeDraftStats(s);
    draftMap.set(s.cardId, norm);
    if (norm) draftPopulated += 1;
  }

  const discoverIds = extractDiscoverSet(discoverRes.data);
  const allPoolIds = Array.from(new Set([...matchMap.keys(), ...draftMap.keys()])).sort();
  const hsIndex = buildHsIndex(hsRes.rawCards);

  const pool = [];
  const derivedMap = new Map();
  const unmatchedPoolIds = [];

  for (const cardId of allPoolIds) {
    const raw = hsIndex.byId.get(cardId);
    const stats = {};
    if (matchMap.get(cardId)) stats.match = matchMap.get(cardId);
    if (draftMap.get(cardId)) stats.draft = draftMap.get(cardId);
    if (!raw) {
      unmatchedPoolIds.push(cardId);
      pool.push({ id: cardId, matched: false, inDiscoverPool: discoverIds.has(cardId), derivedCardIds: [], stats });
      continue;
    }
    const derivedCardIds = resolveDerivedForCard(raw, hsIndex);
    for (const did of derivedCardIds) {
      const dRaw = hsIndex.byId.get(did);
      if (!dRaw) continue;
      if (!derivedMap.has(did)) derivedMap.set(did, { ...pickCardFields(dRaw), parentCardIds: [cardId] });
      else derivedMap.get(did).parentCardIds.push(cardId);
    }
    pool.push({
      ...pickCardFields(raw),
      inDiscoverPool: discoverIds.has(cardId),
      derivedCardIds,
      stats,
    });
  }

  const derived = {};
  for (const did of Array.from(derivedMap.keys()).sort()) derived[did] = derivedMap.get(did);
  const classes = extractStatsList(classRes.data);

  const catalog = {
    _meta: {
      mode: MODE,
      timePeriod: TIME_PERIOD,
      context: CONTEXT,
      firestoneLastUpdated: matchRes.data?.lastUpdated || draftRes.data?.lastUpdateDate || null,
      draftLastUpdated: draftRes.data?.lastUpdateDate || null,
      hsjsonBuild: hsRes.build,
      hsjsonSource: hsRes.source,
      generatedAt: new Date().toISOString(),
      counts: {
        poolCards: pool.length,
        matchedInHsJson: pool.length - unmatchedPoolIds.length,
        unmatchedPoolIds: unmatchedPoolIds.length,
        matchStatsCards: matchMap.size,
        draftStatsCards: draftPopulated,
        derivedCards: Object.keys(derived).length,
        totalCatalogCards: pool.length + Object.keys(derived).length,
        classes: classes.length,
      },
      sources: {
        matchStats: URLS.matchStats,
        draftStats: draftRes.ok ? URLS.draftStats : null,
        classStats: classRes.ok ? URLS.classStats : null,
        discoverPool: discoverRes.ok ? URLS.discoverPool : null,
        hsjson: URLS.hsjson,
      },
    },
    classes,
    pool,
    derived,
    unmatchedPoolIds,
  };

  const tierScores = buildTierScores(catalog);
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(catalog), "utf8");
  fs.writeFileSync(TIER_OUT_FILE, JSON.stringify(tierScores), "utf8");
  const sizeKb = (fs.statSync(OUT_FILE).size / 1024).toFixed(1);
  const tierKb = (fs.statSync(TIER_OUT_FILE).size / 1024).toFixed(1);
  const tc = tierScores._meta.counts;
  console.log(
    `[sync:arena-pool] pool=${pool.length} derived=${Object.keys(derived).length} draft=${draftPopulated} -> ${OUT_FILE} (${sizeKb} KB)`
  );
  console.log(
    `[sync:arena-pool] scored=${tc.scored} (S:${tc.S} A:${tc.A} B:${tc.B} C:${tc.C} D:${tc.D}) -> ${TIER_OUT_FILE} (${tierKb} KB)`
  );
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().catch((err) => {
    console.error("[sync:arena-pool] 失败:", err?.message || err);
    process.exit(1);
  });
}
