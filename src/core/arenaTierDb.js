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
  return loadIndex().byId.get(key) || null;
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
  setArenaTierIndex,
  setArenaTierFile,
};
