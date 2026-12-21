"use strict";

/**
 * 组合技组件健康度与防破坏护栏：纯 Node，零 Electron / IO。
 * 追踪核心组件在手 / 牌库 / 已交或丢失，识别手牌随从垫子风险与爆牌上限，
 * 浓缩为 1 行注入云端 Prompt；非组合技且无风险时零注入。
 */

const DEFAULT_MAX_CHARS = 72;
const COMBO_PROFILE_RE = /(?:combo|otk|组合技)/i;

const norm = (v) => String(v == null ? "" : v).trim().toLowerCase();
const stripCore = (s) => s.replace(/^core_/, "");

function addAlias(set, value) {
  const s = norm(value);
  if (!s) return;
  set.add(s);
  set.add(stripCore(s));
}

function aliasesOf(card) {
  const set = new Set();
  if (card == null) return set;
  if (typeof card === "string") {
    addAlias(set, card);
    return set;
  }
  if (typeof card !== "object") return set;
  for (const f of ["cardId", "card_id", "id", "name", "cardName"]) addAlias(set, card[f]);
  return set;
}

function intersects(a, b) {
  for (const x of a) if (b.has(x)) return true;
  return false;
}

function displayName(card) {
  if (card == null) return "";
  if (typeof card === "string") return card.trim();
  if (typeof card !== "object") return "";
  return String(card.name || card.cardName || card.cardId || card.id || "").trim();
}

function isMinionCard(card) {
  if (!card || typeof card !== "object") return false;
  const type = String(card.type || card.cardType || "").trim().toUpperCase();
  if (type) {
    if (type.includes("随从") || type.includes("MINION") || type === "M") return true;
    if (/SPELL|法术|WEAPON|武器|HERO|英雄|LOCATION|地标/.test(type)) return false;
  }
  const atk = card.attack != null ? card.attack : card.atk;
  return atk != null && Number.isFinite(Number(atk));
}

function extractDeckCards(myDeck) {
  if (!myDeck) return null;
  if (Array.isArray(myDeck)) return myDeck;
  if (typeof myDeck !== "object") return null;
  if (Array.isArray(myDeck.cards)) return myDeck.cards;
  if (Array.isArray(myDeck.remaining)) return myDeck.remaining;
  return null;
}

function remainOf(row) {
  if (!row || typeof row !== "object") return 0;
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

function isComboProfile(profile) {
  if (!profile) return false;
  if (typeof profile === "string") return COMBO_PROFILE_RE.test(profile);
  if (typeof profile !== "object") return false;
  if (profile.combo === true || profile.otk === true || profile.isCombo === true) return true;
  const fields = ["speed", "speedLabel", "style", "playstyle", "type", "archetype", "deckName", "name", "label", "tag", "tags", "summary", "category"];
  for (const f of fields) {
    const v = profile[f];
    if (v == null) continue;
    const text = Array.isArray(v) ? v.join(" ") : String(v);
    if (COMBO_PROFILE_RE.test(text)) return true;
  }
  return false;
}

function analyzeComboGuard(
  boardSnapshot,
  { myDeck = null, keyCards = [], deckProfile = null, oppArchetype = "", playedCards = [] } = {}
) {
  const snap = boardSnapshot || {};
  const handRaw = (snap.me && snap.me.hand) || [];
  const hand = Array.isArray(handRaw) ? handRaw.filter(Boolean) : [];
  const handCount = Array.isArray(handRaw) ? handRaw.length : 0;
  const cores = (Array.isArray(keyCards) ? keyCards : []).filter((c) => c != null && displayName(c));
  const comboProfile = isComboProfile(deckProfile);
  const active = cores.length > 0 || comboProfile || handCount >= 8;
  const result = {
    active,
    handCount,
    handMinions: 0,
    coreMinionsInHand: 0,
    noMinionPad: false,
    handCapRisk: handCount >= 9,
    inHand: [],
    inDeck: [],
    spentOrLost: [],
    line: "",
  };
  if (!active) return result;

  result.handMinions = hand.filter((c) => isMinionCard(c)).length;

  const deckCards = extractDeckCards(myDeck);
  const deckAvailable = Array.isArray(deckCards);
  const deckRows = deckAvailable
    ? deckCards.filter(Boolean).map((row) => ({ aliases: aliasesOf(row), remain: remainOf(row) }))
    : [];
  const played = (Array.isArray(playedCards) ? playedCards : []).filter(Boolean).map((c) => aliasesOf(c));
  const handEntries = hand.map((c) => ({ card: c, aliases: aliasesOf(c) }));

  if (cores.length) {
    for (const kc of cores) {
      const ka = aliasesOf(kc);
      if (!ka.size) continue;
      const name = displayName(kc);
      const inHandCard = handEntries.find((h) => intersects(h.aliases, ka));
      if (inHandCard) {
        result.inHand.push(name);
        if (isMinionCard(inHandCard.card) || isMinionCard(kc)) result.coreMinionsInHand += 1;
        continue;
      }
      if (played.some((pa) => intersects(pa, ka))) {
        result.spentOrLost.push(name);
        continue;
      }
      if (deckAvailable) {
        const remain = deckRows.reduce((s, row) => (intersects(row.aliases, ka) ? s + row.remain : s), 0);
        if (remain > 0) result.inDeck.push(name);
        else result.spentOrLost.push(name);
      }
    }
    result.noMinionPad = result.coreMinionsInHand > 0 && result.handMinions === result.coreMinionsInHand;
  }

  if (cores.length) {
    if (result.spentOrLost.length) {
      result.line = `【组合技】缺组件:${result.spentOrLost.join("/")}(切PlanB)`;
    } else {
      const parts = [`【组合技】组件手${result.inHand.length}/库${result.inDeck.length}`];
      if (result.noMinionPad) parts.push("无随从垫子(防拉/吃)");
      if (handCount >= 8) parts.push(`手牌${handCount}防爆`);
      result.line = parts.join("；");
    }
  } else if (handCount >= 9) {
    result.line = `【防爆牌】手牌${handCount}张，注意下回合抽牌上限`;
  }
  return result;
}

function buildComboGuardLine(boardSnapshot, opts = {}, maxChars = DEFAULT_MAX_CHARS) {
  try {
    const line = analyzeComboGuard(boardSnapshot, opts || {}).line || "";
    if (!line) return "";
    const rawMax = Number(maxChars);
    const cap = Number.isFinite(rawMax) && rawMax > 0 ? Math.floor(rawMax) : DEFAULT_MAX_CHARS;
    if (line.length <= cap) return line;
    return cap <= 1 ? "…" : `${line.slice(0, cap - 1)}…`;
  } catch (_) {
    return "";
  }
}

module.exports = { analyzeComboGuard, buildComboGuardLine };
