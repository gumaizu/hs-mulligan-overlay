"use strict";

/**
 * 盘面指纹与「新牌进手」判定（D33 引入，D47 从 `aiCoach` 拆出）。
 *
 * 拆出来的原因只有一个：`aiCoach.js` 已到 19.6KB，距 20KB 钩子只剩 366 字节，
 * 再加任何一行都会破线。这两个函数是纯计算、不依赖 Prompt 组装，适合独立成模块。
 *
 * 语义不变：
 *   - `buildBoardSignature` 用来判断「盘面没变就别再请求 Ollama」；
 *   - `detectNewHandCards` 用来判断「有新牌进手，需要静默重算一次」。
 */

/**
 * Compute a stable board signature so unchanged board states do not re-trigger Ollama.
 */
function buildBoardSignature(boardSnapshot, tactical) {
  const snap = boardSnapshot || {};
  if (!snap.active) return "inactive";
  const me = snap.me || {};
  const opp = snap.opp || {};
  const mana = snap.mana || {};
  const handKey = (me.hand || [])
    .map((c) => `${c.cardId || c.name}:${c.cost == null ? "?" : c.cost}`)
    .join(",");
  const myMinions = (me.minions || [])
    .map((m) => `${m.id}:${m.atk}/${m.hp}:${m.rem || 0}`)
    .join(",");
  const oppMinions = (opp.minions || [])
    .map((m) => `${m.id}:${m.atk}/${m.hp}:${m.taunt ? "T" : ""}${m.shield ? "S" : ""}`)
    .join(",");
  const locs = (me.locations || []).map((l) => `${l.id}:${l.ready ? 1 : 0}`).join(",");
  const wpn = me.weapon ? `${me.weapon.atk}/${me.weapon.durability}` : "-";
  const hpReady = me.heroPower && me.heroPower.ready ? 1 : 0;
  const lethal = tactical && tactical.hasLethal ? 1 : 0;

  return [
    `T${snap.turn || 0}`,
    snap.isMyTurn ? 1 : 0,
    `M${mana.avail || 0}`,
    `HP${hpReady}`,
    `W${wpn}`,
    `L[${locs}]`,
    `H[${handKey}]`,
    `FM[${myMinions}]`,
    `OM[${oppMinions}]`,
    `K${lethal}`,
  ].join("|");
}

/**
 * Diff two hand snapshots (`boardSnapshot.me.hand`) and return the cards that newly
 * became known in hand:
 *   - a brand-new entityId (draw / discover pick / generated card entering hand)
 *   - an existing entity that was unknown (no cardId) and is now revealed
 * Playing a card only removes entries, so it never produces a hit.
 */
function detectNewHandCards(prevHand, nextHand) {
  const prev = new Map();
  for (const c of prevHand || []) {
    if (!c || c.id == null) continue;
    prev.set(String(c.id), String(c.cardId || ""));
  }
  const fresh = [];
  for (const c of nextHand || []) {
    if (!c || c.id == null) continue;
    const cardId = String(c.cardId || "");
    const before = prev.get(String(c.id));
    const isNewEntity = before === undefined;
    const becameKnown = before === "" && cardId !== "";
    if (!isNewEntity && !becameKnown) continue;
    fresh.push({
      id: c.id,
      cardId,
      name: String(c.name || ""),
      cost: Number.isFinite(Number(c.cost)) ? Number(c.cost) : null,
    });
  }
  return fresh;
}

function hasNewKnownHandCard(prevHand, nextHand) {
  return detectNewHandCards(prevHand, nextHand).length > 0;
}

module.exports = {
  buildBoardSignature,
  detectNewHandCards,
  hasNewKnownHandCard,
};
