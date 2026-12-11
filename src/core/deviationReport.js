"use strict";

/**
 * 偏差报表聚合（D52）。
 *
 * 从 `deviationTracker.js` 抽出的**纯函数**：吃一堆已落库的 records，吐一份给 UI 的报表。
 * 它不碰文件、不改状态、不知道 tracker 存在——所以能单独喂样本测边界
 * （0 局 / 只有胜 / 只有负 / 缺字段）。
 *
 * 口径红线：`deviationRate` 只统计**客观错**（空过 / 白打币 / 该换没换 / 漏斩）。
 * 「留法力」是风格标记，只以 winrate 分组呈现，**绝不许混进偏差率**。
 */

// Decision-point kinds only. Each one is objectively checkable at turn end and
// has a defensible right/wrong answer, so the resulting rate is a real signal.
const DEVIATION_KINDS = ["pass", "coin", "trade", "missed_lethal"];

// A winrate split only means something once both sides have a few games. Below
// this, the two percentages are coin flips wearing a conclusion's clothes: with
// 3 games one side is 0% or 100% by accident, and the reader has no way to tell.
const HELD_MANA_MIN_GAMES_PER_SIDE = 5;

function toFiniteNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function emptyKindCounts() {
  const out = {};
  for (const k of DEVIATION_KINDS) out[k] = 0;
  return out;
}

function winrateOf(bucket) {
  const decided = bucket.wins + bucket.losses;
  if (decided <= 0) return null;
  return Number(((bucket.wins / decided) * 100).toFixed(1));
}

/**
 * @param {Array} records 已落库的对局记录（schema 2）
 * @returns {object} 主面板「偏差复盘」区要的全部字段
 */
function buildDeviationReport(records) {
  // Filtered once, up front: the loop below already skipped falsy entries, but
  // `recent` sorts the whole array, so a stray null would reach the comparator.
  const list = (Array.isArray(records) ? records : []).filter(Boolean);
  const byKind = emptyKindCounts();
  const withDev = { wins: 0, losses: 0 };
  const withoutDev = { wins: 0, losses: 0 };
  // Held-mana style comparison: does holding mana correlate with winning?
  const heldGame = { wins: 0, losses: 0 };
  const noHeldGame = { wins: 0, losses: 0 };
  const missedCounter = new Map();
  const turnMap = new Map();
  let evaluatedTurns = 0;
  let deviatedTurns = 0;
  let heldManaTurns = 0;
  let games = 0;

  for (const rec of list) {
    if (!rec) continue;
    games += 1;
    evaluatedTurns += toFiniteNumber(rec.evaluatedTurns, 0);
    deviatedTurns += toFiniteNumber(rec.deviatedTurns, 0);
    const bucket = toFiniteNumber(rec.deviatedTurns, 0) > 0 ? withDev : withoutDev;
    if (rec.result === "win") bucket.wins += 1;
    else if (rec.result === "loss") bucket.losses += 1;

    const heldCount = Array.isArray(rec.heldManaTurns) ? rec.heldManaTurns.length : 0;
    heldManaTurns += heldCount;
    const heldBucket = heldCount > 0 ? heldGame : noHeldGame;
    if (rec.result === "win") heldBucket.wins += 1;
    else if (rec.result === "loss") heldBucket.losses += 1;

    for (const dev of rec.deviations || []) {
      for (const kind of dev.kinds || []) {
        if (byKind[kind] != null) byKind[kind] += 1;
      }
      for (const name of dev.missed || []) {
        missedCounter.set(name, (missedCounter.get(name) || 0) + 1);
      }
      const t = toFiniteNumber(dev.turn, 0);
      if (t > 0) {
        const cur = turnMap.get(t) || { turn: t, evaluated: 0, deviated: 0 };
        cur.deviated += 1;
        turnMap.set(t, cur);
      }
    }
  }

  const topMissed = Array.from(missedCounter.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 5);

  const byTurn = Array.from(turnMap.values())
    .sort((a, b) => a.turn - b.turn)
    .slice(0, 12);

  const recent = [...list]
    .sort((a, b) => toFiniteNumber(b.timestamp, 0) - toFiniteNumber(a.timestamp, 0))
    .slice(0, 8)
    .map((r) => ({
      dateKey: r.dateKey,
      timestamp: r.timestamp,
      deckName: r.deckName,
      oppClassZh: r.oppClassZh,
      result: r.result,
      evaluatedTurns: r.evaluatedTurns,
      deviatedTurns: r.deviatedTurns,
      heldManaTurns: Array.isArray(r.heldManaTurns) ? r.heldManaTurns.length : 0,
      deviations: (r.deviations || []).map((d) => ({
        turn: d.turn,
        kinds: d.kinds || [],
        missed: d.missed || [],
        offPlan: d.offPlan || [],
        played: d.played || [],
        heroPowerUsed: d.heroPowerUsed === true,
        mana: d.mana,
        manaLeft: d.manaLeft,
      })),
    }));

  return {
    games,
    evaluatedTurns,
    deviatedTurns,
    deviationRate:
      evaluatedTurns > 0 ? Number(((deviatedTurns / evaluatedTurns) * 100).toFixed(1)) : null,
    byKind,
    winrate: {
      withDev: { ...withDev, winrate: winrateOf(withDev) },
      withoutDev: { ...withoutDev, winrate: winrateOf(withoutDev) },
    },
    // Style marker, deliberately NOT part of deviationRate: holding mana is a
    // choice, and the winrate split is what tells us whether it pays off.
    heldMana: {
      turns: heldManaTurns,
      gamesWithHold: heldGame.wins + heldGame.losses,
      gamesWithoutHold: noHeldGame.wins + noHeldGame.losses,
      winrateWithHold: winrateOf(heldGame),
      winrateWithoutHold: winrateOf(noHeldGame),
      minGamesPerSide: HELD_MANA_MIN_GAMES_PER_SIDE,
      // The UI must not print "0% vs 0%" as if it were a finding.
      sampleSufficient:
        heldGame.wins + heldGame.losses >= HELD_MANA_MIN_GAMES_PER_SIDE &&
        noHeldGame.wins + noHeldGame.losses >= HELD_MANA_MIN_GAMES_PER_SIDE,
    },
    topMissed,
    byTurn,
    recent,
  };
}

module.exports = {
  buildDeviationReport,
  DEVIATION_KINDS,
  HELD_MANA_MIN_GAMES_PER_SIDE,
  toFiniteNumber,
  emptyKindCounts,
  winrateOf,
};
