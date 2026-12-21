"use strict";

/**
 * 牌库关键 Outs 单抽命中率：纯 Node，零 Electron / IO。
 * 可信剩余牌库 → 单行确定性情报；无可靠牌库 / 无命中零注入。
 */

const openCardDb = require("./openCardDb");

const DEFAULT_MAX_CHARS = 64;
const PREFIX = "【牌库Outs】";

const AOE_RE = /对所有(?:敌人|敌方随从|敌方角色|随从)[^。；;！!?？]*造成[^。；;！!?？]*伤害/;
const REMOVAL_RE = /消灭(?:一个)?(?:敌方)?随从|消灭目标/;
const DAMAGE_RE = /对敌方英雄|任意目标|造成\s*\d+\s*点伤害/;
const TAUNT_TEXT_RE = /嘲讽/;
const BATTLECRY_TEXT_RE = /战吼/;
const CHARGE_TEXT_RE = /冲锋/;

function extractDeckCards(myDeck) {
  if (!myDeck) return null;
  if (Array.isArray(myDeck)) return myDeck;
  if (typeof myDeck !== "object") return null;
  if (Array.isArray(myDeck.cards)) return myDeck.cards;
  if (Array.isArray(myDeck.remaining)) return myDeck.remaining;
  return null;
}

function remainOf(row) {
  const raw =
    row.remain != null
      ? row.remain
      : row.count != null
        ? row.count
        : row.remainCopies != null
          ? row.remainCopies
          : 0;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function lookupIndex(cardTextIndex, id) {
  if (!cardTextIndex || !id) return null;
  const keys = [id];
  const bare = id.replace(/^CORE_/, "");
  if (bare !== id) keys.push(bare);
  try {
    for (const k of keys) {
      if (typeof cardTextIndex.get === "function") {
        const hit = cardTextIndex.get(k) || cardTextIndex.get(k.toUpperCase());
        if (hit) return hit;
      } else if (typeof cardTextIndex === "object") {
        const hit = cardTextIndex[k] || cardTextIndex[k.toUpperCase()];
        if (hit) return hit;
      }
    }
  } catch (_) {
    return null;
  }
  return null;
}

function lookupMeta(card, cardTextIndex, db) {
  const id = String(card.cardId || card.id || "").trim();
  if (!id) return null;
  const idx = lookupIndex(cardTextIndex, id);
  let dbm = null;
  if (db && typeof db.getCardMeta === "function") {
    try {
      dbm = db.getCardMeta(id);
    } catch (_) {
      dbm = null;
    }
  }
  if (!idx && !dbm) return null;
  const arr = Array.isArray(idx) ? idx : null;
  const idxObj = idx && typeof idx === "object" && !Array.isArray(idx) ? idx : null;
  const text = String(
    (dbm && dbm.text) || (arr && arr[2]) || (idxObj && idxObj.text) || card.text || ""
  );
  const rawType =
    (dbm && dbm.type) || (idxObj && idxObj.type) || card.type || "";
  const mechanics = Array.isArray(dbm && dbm.mechanics)
    ? dbm.mechanics
    : Array.isArray(idxObj && idxObj.mechanics)
      ? idxObj.mechanics
      : Array.isArray(card.mechanics)
        ? card.mechanics
        : [];
  const atkRaw =
    (dbm && (dbm.attack != null ? dbm.attack : dbm.atk)) != null
      ? dbm.attack != null
        ? dbm.attack
        : dbm.atk
      : card.attack != null
        ? card.attack
        : card.atk;
  const attack = Number(atkRaw);
  return {
    text,
    type: String(rawType).toUpperCase(),
    mechanics: mechanics.map((m) => String(m).toUpperCase()),
    attack: Number.isFinite(attack) ? attack : 0,
  };
}

function isSpell(meta) {
  const t = meta.type || "";
  return t === "S" || t === "SPELL" || t === "法术" || t.startsWith("SPELL");
}

function classify(meta) {
  const text = meta.text || "";
  const mech = meta.mechanics || [];
  const isAoe = AOE_RE.test(text);
  const isRemoval = REMOVAL_RE.test(text);
  const isCharge = mech.includes("CHARGE") || CHARGE_TEXT_RE.test(text);
  const isBattlecry = mech.includes("BATTLECRY") || BATTLECRY_TEXT_RE.test(text);
  const directGate = isSpell(meta) || isBattlecry || isCharge;
  const isDirect =
    directGate && (DAMAGE_RE.test(text) || (isCharge && meta.attack > 0));
  const isTaunt = mech.includes("TAUNT") || TAUNT_TEXT_RE.test(text);
  return { aoe: isAoe, removal: isRemoval, direct: isDirect, taunt: isTaunt };
}

/**
 * 牌库关键 Outs 单抽命中率单行；无可靠牌库 / 全为 0 / 异常返回 ""。
 */
function buildDrawOddsLine(boardSnapshot, { myDeck = null, db = openCardDb, cardTextIndex = null, maxChars = DEFAULT_MAX_CHARS } = {}) {
  try {
    const deckCards = extractDeckCards(myDeck);
    if (!deckCards || !deckCards.length) return "";
    let total = 0;
    let resolved = 0;
    const counts = { aoe: 0, removal: 0, direct: 0, taunt: 0 };
    for (const row of deckCards) {
      if (!row || typeof row !== "object") continue;
      const remain = remainOf(row);
      if (remain <= 0) continue;
      total += remain;
      const meta = lookupMeta(row, cardTextIndex, db);
      if (!meta) continue;
      resolved += 1;
      const hit = classify(meta);
      if (hit.aoe) counts.aoe += remain;
      if (hit.removal) counts.removal += remain;
      if (hit.direct) counts.direct += remain;
      if (hit.taunt) counts.taunt += remain;
    }
    if (total <= 0 || resolved <= 0) return "";
    const defs = [
      ["AOE", counts.aoe],
      ["单解", counts.removal],
      ["直伤", counts.direct],
      ["嘲讽", counts.taunt],
    ];
    const parts = defs
      .filter(([, n]) => n > 0)
      .slice(0, 3)
      .map(([label, n]) => `${label}${n}张(${Math.round((n / total) * 100)}%)`);
    if (!parts.length) return "";
    const line = `${PREFIX}余${total} | ${parts.join("；")}`;
    const rawMax = Number(maxChars);
    const cap = Number.isFinite(rawMax) && rawMax > 0 ? Math.floor(rawMax) : DEFAULT_MAX_CHARS;
    if (line.length <= cap) return line;
    return cap <= 1 ? "…" : `${line.slice(0, cap - 1)}…`;
  } catch (_) {
    return "";
  }
}

module.exports = { buildDrawOddsLine, classify, lookupMeta, remainOf };
