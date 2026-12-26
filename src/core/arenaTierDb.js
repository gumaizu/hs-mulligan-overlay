"use strict";

// 地下竞技场选牌/局内评分只读访问层（读 data/arena-tier-scores.json；缺失/损坏安全降级为空表）。
const fs = require("fs");
const path = require("path");

const DEFAULT_FILE = path.join(__dirname, "..", "..", "data", "arena-tier-scores.json");
let sourceFile = DEFAULT_FILE;
let injected = null;
let cache = null;

function normName(name) {
  return String(name == null ? "" : name)
    .replace(/[\s·•・\-—_'"“”‘’()（）【】[\].,，。!！?？:：]/g, "")
    .toLowerCase();
}

function emptyIndex() {
  return {
    meta: { mode: "", timePeriod: "", firestoneLastUpdated: null, counts: {} },
    byId: new Map(),
    byName: new Map(),
  };
}

function normalizeIndex(payload) {
  const idx = emptyIndex();
  if (!payload || typeof payload !== "object") return idx;
  const meta = payload._meta && typeof payload._meta === "object" ? payload._meta : payload.meta;
  if (meta && typeof meta === "object") {
    idx.meta = {
      mode: meta.mode || "",
      timePeriod: meta.timePeriod || "",
      firestoneLastUpdated: meta.firestoneLastUpdated || null,
      counts: meta.counts && typeof meta.counts === "object" ? meta.counts : {},
    };
  }
  const cards =
    payload.cards && typeof payload.cards === "object" && !Array.isArray(payload.cards)
      ? payload.cards
      : {};
  for (const id of Object.keys(cards)) {
    const c = cards[id];
    if (!c || typeof c !== "object") continue;
    const key = String(c.id || id).toUpperCase();
    idx.byId.set(key, c);
    const nk = normName(c.name);
    if (nk) {
      const prev = idx.byName.get(nk);
      if (!prev || (Number(c.drawn) || 0) > (Number(prev.drawn) || 0)) idx.byName.set(nk, c);
    }
  }
  return idx;
}

function loadIndex() {
  if (injected) return injected;
  if (cache) return cache;
  let payload = null;
  try {
    payload = JSON.parse(fs.readFileSync(sourceFile, "utf8"));
  } catch {
    payload = null;
  }
  cache = normalizeIndex(payload);
  return cache;
}

/** 测试注入：传 { _meta, cards } 或 null 恢复默认惰性加载。 */
function setArenaTierIndex(payload) {
  injected = payload ? normalizeIndex(payload) : null;
  cache = null;
}

/** 测试注入文件路径：传 null 恢复默认 data/arena-tier-scores.json。 */
function setArenaTierFile(filePath) {
  sourceFile = filePath ? String(filePath) : DEFAULT_FILE;
  injected = null;
  cache = null;
}

function getArenaTierMeta() {
  return loadIndex().meta;
}

function getArenaTier(cardId) {
  if (cardId == null) return null;
  const key = String(cardId).trim().toUpperCase();
  if (!key) return null;
  const byId = loadIndex().byId;
  const direct = byId.get(key);
  if (direct) return direct;
  if (key.startsWith("CORE_")) return byId.get(key.slice(5)) || null;
  return byId.get(`CORE_${key}`) || null;
}

function getArenaTierByName(name) {
  const nk = normName(name);
  if (!nk) return null;
  return loadIndex().byName.get(nk) || null;
}

/** 生成紧凑的竞技场提示标签（用于留牌 / 发现 Prompt 注入）。 */
function formatArenaHint(cardId, { includeCurve = true, includePick = true } = {}) {
  const hit = getArenaTier(cardId);
  if (!hit || !hit.tier || hit.score == null) return "";
  const parts = [`竞技场${hit.tier} ${Math.round(Number(hit.score))}分`];
  if (includeCurve && hit.onCurveDelta != null && Number(hit.onCurveDelta) >= 0.04) {
    parts.push(`准时拍+${Math.round(Number(hit.onCurveDelta) * 100)}%`);
  }
  if (includePick && hit.pickRateHighWins != null && Number(hit.pickRateHighWins) >= 0.5) {
    parts.push(`6胜选${Math.round(Number(hit.pickRateHighWins) * 100)}%`);
  }
  return parts.join(" ");
}

/** 竞技场对局下给记牌器双方行挂上评级与分数（标准/狂野直接返回 false，零改动）。 */
function annotateArenaTrackerRows(snapshot, state) {
  const isArena = Boolean(
    state &&
      (state.isArenaMatch ||
        (state.sceneSync && typeof state.sceneSync.isArenaMatch === "function" && state.sceneSync.isArenaMatch()))
  );
  if (!isArena || !snapshot) return false;
  for (const side of [snapshot.player, snapshot.opponent]) {
    if (!side || !Array.isArray(side.cards)) continue;
    for (const row of side.cards) {
      const hit = getArenaTier(row && row.cardId);
      if (hit && hit.tier && hit.score != null) {
        row.arenaTier = hit.tier;
        row.arenaScore = Math.round(Number(hit.score));
      }
    }
  }
  return true;
}

/** 竞技场起手留牌兜底（无天梯构筑统计时，按费用曲线 + 竞技场评分给确定性留/换与评级）。 */
function evaluateArenaMulliganCard(card) {
  const hit = getArenaTier(card && card.cardId);
  if (!hit || !hit.tier || hit.score == null) return null;
  const score = Number(hit.score);
  if (!Number.isFinite(score)) return null;
  const rawCost = card && card.cost != null && card.cost !== "-" ? Number(card.cost) : Number(hit.cost);
  const cost = Number.isFinite(rawCost) ? rawCost : null;

  let badge = "换";
  let tone = "drop";
  if (
    (cost != null && cost <= 2 && score >= 55) ||
    (cost === 3 && score >= 68) ||
    (cost === 4 && score >= 82)
  ) {
    badge = "留";
    tone = "keep";
  } else if (
    (cost != null && cost <= 4 && score >= 55) ||
    (cost != null && cost >= 5 && score >= 90) ||
    (cost == null && score >= 75)
  ) {
    badge = "酌情";
    tone = "maybe";
  }

  let ref = "";
  if (hit.onCurveDelta != null && Number(hit.onCurveDelta) >= 0.04) {
    ref = `准时拍+${Math.round(Number(hit.onCurveDelta) * 100)}%`;
  } else if (hit.pickRateHighWins != null && Number(hit.pickRateHighWins) >= 0.5) {
    ref = `6胜选${Math.round(Number(hit.pickRateHighWins) * 100)}%`;
  } else if (cost != null) {
    ref = `${cost}费 竞技场${hit.tier}`;
  } else {
    ref = `竞技场${hit.tier} ${Math.round(score)}分`;
  }

  return {
    badge,
    tone,
    delta: `${hit.tier} ${Math.round(score)}`,
    deltaTone: score >= 75 ? "up" : score >= 55 ? "flat" : "down",
    ref,
  };
}

function getAllArenaTiers() {
  return Array.from(loadIndex().byId.values());
}

module.exports = {
  getArenaTier,
  getArenaTierByName,
  getArenaTierMeta,
  getAllArenaTiers,
  formatArenaHint,
  annotateArenaTrackerRows,
  evaluateArenaMulliganCard,
  setArenaTierIndex,
  setArenaTierFile,
};
