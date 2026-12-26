"use strict";

// 地下竞技场 11 职业 0 幻觉两卡配合只读访问层（读 data/arena-combos.json；缺失/损坏安全降级）。
const fs = require("fs");
const path = require("path");

const DEFAULT_FILE = path.join(__dirname, "..", "..", "data", "arena-combos.json");
const MAX_SYNERGY_BONUS = 15;
const DECAY_WEIGHTS = [1, 0.6, 0.35];

let sourceFile = DEFAULT_FILE;
let injected = null;
let cache = null;

function emptyIndex() {
  return {
    meta: { mode: "", interfaces: 0, counts: {} },
    byClass: new Map(),
    byAnyCard: new Map(),
  };
}

function normalizeIndex(payload) {
  const idx = emptyIndex();
  if (!payload || typeof payload !== "object") return idx;
  const meta = payload._meta && typeof payload._meta === "object" ? payload._meta : payload.meta;
  if (meta && typeof meta === "object") {
    idx.meta = {
      mode: meta.mode || "",
      interfaces: Number(meta.interfaces) || 0,
      counts: meta.counts && typeof meta.counts === "object" ? meta.counts : {},
    };
  }
  const byCard = payload.byCard && typeof payload.byCard === "object" ? payload.byCard : {};
  for (const cls of Object.keys(byCard)) {
    const clsKey = String(cls).toUpperCase();
    const cardMap = new Map();
    const rawCards = byCard[cls];
    if (!rawCards || typeof rawCards !== "object") continue;
    for (const id of Object.keys(rawCards)) {
      const cardKey = String(id).toUpperCase();
      const list = Array.isArray(rawCards[id]) ? rawCards[id] : [];
      cardMap.set(cardKey, list);
      if (!idx.byAnyCard.has(cardKey)) idx.byAnyCard.set(cardKey, new Map());
      const merged = idx.byAnyCard.get(cardKey);
      for (const item of list) {
        if (!item || !item.partner) continue;
        const pk = String(item.partner).toUpperCase();
        const prev = merged.get(pk);
        if (!prev || (Number(item.comboScore) || 0) > (Number(prev.comboScore) || 0)) {
          merged.set(pk, item);
        }
      }
    }
    idx.byClass.set(clsKey, cardMap);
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

function setArenaComboIndex(payload) {
  injected = payload ? normalizeIndex(payload) : null;
  cache = null;
}

function setArenaComboFile(filePath) {
  sourceFile = filePath ? String(filePath) : DEFAULT_FILE;
  injected = null;
  cache = null;
}

function getArenaComboMeta() {
  return loadIndex().meta;
}

/** 查询某张候选牌在指定职业（或全职业合并）下的所有已知配合伙伴。 */
function getArenaCombosForCard(cardId, heroClass = null) {
  if (!cardId) return [];
  const key = String(cardId).trim().toUpperCase();
  if (!key) return [];
  const idx = loadIndex();
  if (heroClass) {
    const clsMap = idx.byClass.get(String(heroClass).trim().toUpperCase());
    return clsMap && clsMap.has(key) ? clsMap.get(key) : [];
  }
  const merged = idx.byAnyCard.get(key);
  if (!merged) return [];
  return Array.from(merged.values()).sort(
    (a, b) => (Number(b.comboScore) || 0) - (Number(a.comboScore) || 0)
  );
}

/**
 * 计算候选牌与已选卡组的配合加分（上限 +15，确定性可解释）。
 * @returns {{ bonus: number, hits: Array<{partner:string, partnerName:string, comboScore:number, rule:string, reason:string}> }}
 */
function scoreDraftSynergy(cardId, draftedCardIds, heroClass = null) {
  if (!cardId || !draftedCardIds) return { bonus: 0, hits: [] };
  const draftedSet = new Set();
  for (const id of draftedCardIds) {
    const norm = String(id || "").trim().toUpperCase();
    if (norm) draftedSet.add(norm);
  }
  if (!draftedSet.size) return { bonus: 0, hits: [] };

  const selfKey = String(cardId).trim().toUpperCase();
  const partners = getArenaCombosForCard(selfKey, heroClass);
  if (!partners.length) return { bonus: 0, hits: [] };

  const hits = [];
  const seen = new Set();
  for (const p of partners) {
    const pk = String(p.partner || "").trim().toUpperCase();
    if (!pk || pk === selfKey || seen.has(pk) || !draftedSet.has(pk)) continue;
    seen.add(pk);
    hits.push({
      partner: pk,
      partnerName: p.partnerName || pk,
      comboScore: Number(p.comboScore) || 0,
      rule: p.rule || "",
      reason: p.reason || "",
    });
  }
  hits.sort((a, b) => b.comboScore - a.comboScore);

  let rawBonus = 0;
  for (let i = 0; i < hits.length; i++) {
    const perHit = Math.max(2, Math.min(8, Math.round((hits[i].comboScore - 65) * 0.25)));
    const w = DECAY_WEIGHTS[Math.min(i, DECAY_WEIGHTS.length - 1)];
    rawBonus += perHit * w;
  }
  const bonus = Math.min(MAX_SYNERGY_BONUS, Math.round(rawBonus));
  return { bonus, hits };
}

module.exports = {
  MAX_SYNERGY_BONUS,
  getArenaComboMeta,
  getArenaCombosForCard,
  scoreDraftSynergy,
  setArenaComboIndex,
  setArenaComboFile,
};
