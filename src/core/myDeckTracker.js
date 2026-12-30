"use strict";

/** 我方牌库剩余抽牌概率（纯 Node/JS，零 Electron）：卡组代码 > 本地构筑 > Decks.log > 已揭示牌。 */
const { isCoinCardId } = require("./constants");
const { stripCorePrefix, resolveCardBasic, isFissionCopyCard } = require("./cardNormalize");
const { archetypes } = require("./standardDeckArchetypes");
const { inferOpponentDeck } = require("./oppDeckInferencer");
const { decodeDeckstring } = require("./deckstringDecoder");

const obj = (v) => (v && typeof v === "object" ? v : null);
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const list = (v) => (Array.isArray(v) ? v : []);
const nonNeg = (v) => Math.max(0, Math.floor(num(v)));
const clampCount = (v) => Math.max(0, Math.min(60, Math.floor(num(v))));
const round1 = (v) => Math.round((v + Number.EPSILON) * 10) / 10;
const CLEAR_RE = /对所有(?:敌方)?(?:随从|角色|敌人)造成|消灭所有随从|对所有其他随从造成|造成相等的伤害/;
const DRAW_RE = /抽(?:取)?(?:一|两|三|\d+|张)?张牌|发现一张|过牌/;
const DMG_RE = /造成\d+点伤害|对敌方英雄造成/;
const MIN_CONFIDENCE = 0.4;

/** 超几何：下一张 / 两张内至少抓到一张的百分比。 */
function computeDrawOdds(remainingDeckCount, copyCount) {
  const n = nonNeg(remainingDeckCount);
  const k = clampCount(copyCount);
  if (n <= 0 || k <= 0) return { nextDrawPct: 0, draw2Pct: 0 };
  const nextDrawPct = round1((Math.min(k, n) / n) * 100);
  if (n === 1) return { nextDrawPct, draw2Pct: nextDrawPct };
  const left = Math.max(0, n - k);
  const miss = (left * (left - 1)) / (n * (n - 1));
  return { nextDrawPct, draw2Pct: round1((1 - Math.max(0, Math.min(1, miss))) * 100) };
}

function addRevealed(target, raw, fallbackCount = 1, idx = null) {
  const item = typeof raw === "string" ? { cardId: raw } : raw;
  if (!item || item.created || item.isCreated || item.isCoin || item.isCoinCard || isFissionCopyCard(item, idx)) return;
  const id = stripCorePrefix(item.cardId || item.id || "");
  if (!id || isCoinCardId(id) || /幸运币|硬币/.test(String(item.name || ""))) return;
  const count = Math.max(1, clampCount(item.count ?? fallbackCount));
  target.set(id, Math.max(target.get(id) || 0, count));
}

/** 收集手牌 + 场面 + 已交牌（跳过衍生/裂变/幸运币）。 */
function collectRevealed(board, ledger, context) {
  const me = board?.me || {};
  const idx = context?.cardTextIndex || null;
  const out = new Map();
  for (const src of [me.hand, me.minions, ledger?.myPlayed, context.myPlayed]) {
    for (const card of list(src)) addRevealed(out, card, 1, idx);
  }
  if (!out.size && typeof context.entities?.values === "function") {
    for (const e of context.entities.values()) {
      if (!e || !/^(PLAY|GRAVEYARD|REMOVEDFROMGAME)$/.test(String(e.zone || ""))) continue;
      if (context.localPlayerId != null && e.controller != null && +e.controller !== +context.localPlayerId) continue;
      addRevealed(out, e, 1, idx);
    }
  }
  return out;
}

function mapOfCards(rows) {
  const map = new Map();
  for (const [cardId, count] of list(rows)) {
    const id = stripCorePrefix(cardId);
    if (id) map.set(id, (map.get(id) || 0) + clampCount(count));
  }
  return map;
}

function keyScore(card, isKey) {
  const cost = num(card.cost);
  const text = String(card.text || "");
  return (
    (isKey ? 20 : 0) + cost * 2 + (CLEAR_RE.test(text) ? 12 : 0) +
    (DMG_RE.test(text) ? 6 : 0) + (DRAW_RE.test(text) ? 5 : 0)
  );
}

function createMyDeckTracker() {
  let deckCode = "";
  let imported = null;
  let lockedId = null;

  function clearDeckCode() { deckCode = ""; imported = null; lockedId = null; }

  function setDeckCode(raw) {
    const code = String(raw ?? "").trim();
    const decoded = code ? decodeDeckstring(code) : null;
    const cards = decoded ? mapOfCards(decoded.cards) : null;
    if (!cards || !cards.size) { clearDeckCode(); return false; }
    deckCode = code; imported = cards; lockedId = null;
    return true;
  }

  /** 换局只清锁定形态，手动粘贴的卡组代码跨局保留。 */
  function reset() { lockedId = null; }

  function sync(snapshot, context = {}) {
    const s = snapshot || {};
    const ctx = obj(context) || {};
    const ts = obj(ctx.trackerSnapshot);
    const idx = ctx.cardTextIndex || null;
    const arena = ctx.isArena || ts?.isArena || s.isArena;
    if (!arena && typeof ctx.myDeckCode === "string") {
      const next = ctx.myDeckCode.trim();
      if (next !== deckCode) next ? setDeckCode(next) : clearDeckCode();
    }
    const board = s.boardSnapshot || ts?.boardSnapshot || s;
    const player = ts?.player || s.player || {};
    const ledger = ts?.ledger || s.ledger || {};
    const me = board.me || {};
    const revealed = arena ? null : collectRevealed(board, ledger, ctx);
    const rawTotal = player.deckCount ?? ledger.deckTotal ?? me.deckCount;
    const remainingTotal = rawTotal == null || rawTotal === "" || !Number.isFinite(Number(rawTotal))
      ? null
      : arena ? clampCount(rawTotal) : nonNeg(rawTotal);
    const remCount = remainingTotal ?? 0;
    let base = arena ? null : imported;
    let sourceMode = arena ? "unknown" : "revealed";
    let archetypeName = "";
    let keyIds = new Set();
    if (!arena && !base) {
      let chosen = lockedId ? archetypes.find((a) => a.id === lockedId) : null;
      if (!chosen) {
        const inf = inferOpponentDeck({
          oppClass: ctx.myClass || s.friendlyClassZh || ts?.friendlyClassZh || me.classZh || "",
          oppPlayed: [...revealed].map(([cardId, count]) => ({ cardId, count })),
          oppMaxMana: board.mana?.max,
          cardTextIndex: idx,
        });
        const top = inf.topArchetype;
        if (top && (inf.confidence >= MIN_CONFIDENCE || inf.nearTwin)) {
          lockedId = top.id;
          chosen = archetypes.find((a) => a.id === top.id) || null;
        }
      }
      if (chosen) {
        base = mapOfCards(chosen.cards);
        sourceMode = "archetype";
        archetypeName = chosen.name;
        keyIds = new Set(list(chosen.keyCards).map((k) => stripCorePrefix(k?.cardId)));
      }
    } else if (base) {
      sourceMode = "deckcode";
      archetypeName = "导入卡组";
    }

    const remain = new Map(base || revealed);
    if (arena) {
      // seen 行的 remaining 可能是手牌或已交牌，只信仍在 DECK 的实体。
      let left = remCount;
      for (const row of list(player.cards)) {
        const id = stripCorePrefix(row?.cardId);
        const n = clampCount(row?.inDeckCount);
        if (!id || !n || isCoinCardId(id)) continue;
        remain.set(id, (remain.get(id) || 0) + n);
        left -= n;
      }
      if (left < 0) remain.clear();
      if (remain.size) sourceMode = "tracked";
    } else {
      const byId = new Map();
      if (player.mode !== "seen") {
        for (const row of list(player.cards)) {
          if (!row || row.isCreated || row.created || isFissionCopyCard(row, idx)) continue;
          const id = stripCorePrefix(row.cardId);
          if (!id || isCoinCardId(id)) continue;
          byId.set(id, (byId.get(id) || 0) + clampCount(row.inDeckCount ?? row.remaining));
        }
      }
      if (base) {
        if (byId.size) {
          for (const [id, sum] of byId) {
            if (remain.has(id)) remain.set(id, Math.min(base.get(id), clampCount(sum)));
          }
        } else {
          for (const [id, count] of revealed) {
            if (remain.has(id)) remain.set(id, Math.max(0, base.get(id) - count));
          }
        }
      } else if (player.mode === "deck" && byId.size) {
        remain.clear();
        for (const [id, sum] of byId) remain.set(id, clampCount(sum));
        sourceMode = "tracked";
      }
    }

    const cards = [];
    for (const [id, count] of remain) {
      if (count <= 0) continue;
      const basic = resolveCardBasic(id, idx);
      const { nextDrawPct, draw2Pct } = computeDrawOdds(remCount, count);
      cards.push({ cardId: id, name: basic.name || id, cost: basic.cost, text: basic.text, remainCopies: count, nextDrawPct, draw2Pct });
    }
    cards.sort((a, b) => num(b.cost, -1) - num(a.cost, -1) || a.cardId.localeCompare(b.cardId));
    const keyOuts = cards
      .map((card) => ({ card, score: keyScore(card, keyIds.has(card.cardId)) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || b.card.remainCopies - a.card.remainCopies)
      .slice(0, 3)
      .map((x) => x.card);

    return {
      sourceMode, archetypeName, remainingTotal, cards, keyOuts,
      deckCode: arena ? "" : deckCode,
      deckCodeValid: !arena && Boolean(imported),
      unknownRemaining: Math.max(0, remCount - cards.reduce((sum, c) => sum + c.remainCopies, 0)),
    };
  }

  return {
    setDeckCode, clearDeckCode, reset, sync,
    getDeckCode: () => deckCode,
    getDeckCodeValid: () => Boolean(imported),
  };
}

module.exports = { computeDrawOdds, createMyDeckTracker };
