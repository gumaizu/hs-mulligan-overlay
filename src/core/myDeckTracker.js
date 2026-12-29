"use strict";

/**
 * 我方牌库剩余抽牌概率（纯 Node/JS，零 Electron、零网络）。
 * 卡表优先级：手动粘贴卡组代码 > 起手/已交牌匹配的本地标准构筑 > 已揭示来源牌。
 * 卡号归一与基础元数据统一走 cardNormalize；构筑识别复用 inferOpponentDeck。
 */
const { isCoinCardId } = require("./constants");
const { stripCorePrefix, resolveCardBasic, isFissionCopyCard } = require("./cardNormalize");
const { archetypes } = require("./standardDeckArchetypes");
const { inferOpponentDeck } = require("./oppDeckInferencer");
const { decodeDeckstring } = require("./deckstringDecoder");

const num = (v, d = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};
const list = (v) => (Array.isArray(v) ? v : []);
const clampCount = (v) => Math.max(0, Math.min(60, Math.floor(num(v))));
const round1 = (v) => Math.round((v + Number.EPSILON) * 10) / 10;
const CLEAR_RE = /对所有(?:敌方)?(?:随从|角色|敌人)造成|消灭所有随从|对所有其他随从造成|造成相等的伤害/;
const DRAW_RE = /抽(?:取)?(?:一|两|三|\d+|张)?张牌|发现一张|过牌/;
const DMG_RE = /造成\d+点伤害|对敌方英雄造成/;
const MIN_CONFIDENCE = 0.4;

/** 超几何：下一张 / 接下来两张内至少抓到一张目标牌的百分比。 */
function computeDrawOdds(remainingDeckCount, copyCount) {
  const n = Math.max(0, Math.floor(num(remainingDeckCount)));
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
  if (!item || item.created === true || item.isCreated === true || item.isCoin || item.isCoinCard || isFissionCopyCard(item, idx)) return;
  const id = stripCorePrefix(item.cardId || item.id || "");
  if (!id || isCoinCardId(id) || /幸运币|硬币/.test(String(item.name || ""))) return;
  const count = Math.max(1, clampCount(item.count != null ? item.count : fallbackCount));
  target.set(id, Math.max(target.get(id) || 0, count));
}

/** 手牌 + 场面 + 已交牌（衍生/裂变复制体/幸运币整条跳过），另给推断器当证据。 */
function collectRevealed(snapshot, context) {
  const board = snapshot.boardSnapshot || snapshot;
  const me = board.me || {};
  const ledger = snapshot.ledger || {};
  const idx = (context && context.cardTextIndex) || null;
  const out = new Map();
  for (const card of list(me.hand)) addRevealed(out, card, 1, idx);
  for (const card of list(me.minions)) addRevealed(out, card, 1, idx);
  for (const card of list(ledger.myPlayed)) addRevealed(out, card, 1, idx);
  for (const card of list(context.myPlayed)) addRevealed(out, card, 1, idx);
  if (!out.size && context.entities && typeof context.entities.values === "function") {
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

  function clearDeckCode() {
    deckCode = "";
    imported = null;
    lockedId = null;
  }

  function setDeckCode(raw) {
    const code = String(raw == null ? "" : raw).trim();
    const decoded = code ? decodeDeckstring(code) : null;
    if (!decoded) {
      clearDeckCode();
      return false;
    }
    const cards = mapOfCards(decoded.cards);
    if (!cards.size) {
      clearDeckCode();
      return false;
    }
    deckCode = code;
    imported = cards;
    lockedId = null;
    return true;
  }

  /** 换局只清锁定形态，手动粘贴的卡组代码跨局保留。 */
  function reset() {
    lockedId = null;
  }

  function sync(snapshot, context = {}) {
    const s = snapshot || {};
    const ctx = context && typeof context === "object" ? context : {};
    const arena = ctx.isArena || ctx.trackerSnapshot?.isArena || s.isArena;
    if (!arena && typeof ctx.myDeckCode === "string" && ctx.myDeckCode.trim() !== deckCode) {
      if (ctx.myDeckCode.trim()) setDeckCode(ctx.myDeckCode);
      else clearDeckCode();
    }
    const board = s.boardSnapshot || s;
    const frame = arena ? ctx.trackerSnapshot || s : s;
    const player = frame.player || {};
    const me = board.me || {};
    const revealed = arena ? null : collectRevealed(s, ctx);
    const total = player.deckCount ?? frame.ledger?.deckTotal;
    const remainingTotal = arena ? clampCount(total ?? me.deckCount) : Math.max(0, Math.floor(num(total)));
    let base = arena ? null : imported;
    let sourceMode = arena ? "unknown" : "revealed";
    let archetypeName = "";
    let keyIds = new Set();
    if (!arena && !base) {
      let chosen = lockedId ? archetypes.find((a) => a.id === lockedId) : null;
      if (!chosen) {
        const inf = inferOpponentDeck({
          oppClass: ctx.myClass || s.friendlyClassZh || me.classZh || "",
          oppPlayed: [...revealed].map(([cardId, count]) => ({ cardId, count })),
          oppMaxMana: board.mana ? board.mana.max : undefined,
          cardTextIndex: ctx.cardTextIndex || null,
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
        keyIds = new Set(list(chosen.keyCards).map((k) => stripCorePrefix(k && k.cardId)));
      }
    } else if (base) {
      sourceMode = "deckcode";
      archetypeName = "导入卡组";
    }

    const remain = new Map(base || revealed);
    const idx = ctx.cardTextIndex || null;
    if (arena) {
      // seen 行的 remaining 可能是手牌或已交牌，只信仍在 DECK 的实体。
      let left = remainingTotal;
      for (const row of list(player.cards)) {
        const id = stripCorePrefix(row?.cardId);
        const n = clampCount(row?.inDeckCount);
        if (!id || !n || isCoinCardId(id)) continue;
        remain.set(id, (remain.get(id) || 0) + n);
        left -= n;
      }
      if (left < 0) remain.clear();
      if (remain.size) sourceMode = "tracked";
    } else if (base) {
      const rows = list(player.cards).filter((c) => c && !c.isCreated && !c.created && !isFissionCopyCard(c, idx));
      if (rows.length) {
        for (const row of rows) {
          const id = stripCorePrefix(row.cardId);
          if (!id || !remain.has(id)) continue;
          remain.set(id, Math.min(base.get(id), clampCount(row.inDeckCount ?? row.remaining)));
        }
      } else {
        for (const [id, count] of revealed) {
          if (remain.has(id)) remain.set(id, Math.max(0, base.get(id) - count));
        }
      }
    }

    const cards = [];
    for (const [id, count] of remain) {
      if (count <= 0) continue;
      const basic = resolveCardBasic(id, ctx.cardTextIndex || null);
      const odds = computeDrawOdds(remainingTotal, count);
      cards.push({
        cardId: id,
        name: basic.name || id,
        cost: basic.cost,
        text: basic.text,
        remainCopies: count,
        nextDrawPct: odds.nextDrawPct,
        draw2Pct: odds.draw2Pct,
      });
    }
    cards.sort((a, b) => num(b.cost, -1) - num(a.cost, -1) || a.cardId.localeCompare(b.cardId));
    const keyOuts = cards
      .map((card) => ({ card, score: keyScore(card, keyIds.has(card.cardId)) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || b.card.remainCopies - a.card.remainCopies)
      .slice(0, 3)
      .map((x) => x.card);

    return {
      sourceMode,
      archetypeName,
      remainingTotal,
      cards,
      keyOuts,
      deckCode: arena ? "" : deckCode,
      deckCodeValid: !arena && Boolean(imported),
      unknownRemaining: Math.max(0, remainingTotal - cards.reduce((sum, c) => sum + c.remainCopies, 0)),
    };
  }

  return {
    setDeckCode, clearDeckCode, reset, sync,
    getDeckCode: () => deckCode,
    getDeckCodeValid: () => Boolean(imported),
  };
}

module.exports = { computeDrawOdds, createMyDeckTracker };
