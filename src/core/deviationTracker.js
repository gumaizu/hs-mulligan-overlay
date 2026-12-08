"use strict";

const fs = require("fs");
const path = require("path");
const { formatLocalDateKey } = require("./matchHistory");
const { getRemainingAttacks } = require("./tacticalEngine");

// Decision-point kinds only. Each one is objectively checkable at turn end and
// has a defensible right/wrong answer, so the resulting rate is a real signal.
// Deliberately excluded: "missed / off_plan" (single-plan comparison), because
// the engine only emits ONE best plan while a turn usually has several sane lines.
const DEVIATION_KINDS = ["pass", "coin", "trade", "missed_lethal"];
const RECORD_SCHEMA = 2;
const DEFAULT_MAX_GAMES = 500;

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
 * Decision-point deviation tracker.
 *
 * Alignment unit is one local player turn. A turn is only evaluated when the
 * tactical engine produced a suggestion for it.
 *
 * Judgment model (rewritten after the first 5 real games):
 * only objectively wrong decisions are counted. "You did not play the card the
 * engine liked" is recorded as reference data but never scored, because the
 * engine emits a single best plan while a turn usually has several sane lines.
 *
 * Every scored kind is therefore a statement about the player's own turn, never a
 * comparison against the engine's line:
 *   pass        - had something playable, did nothing at all
 *   coin        - coined, yet ended the turn with mana still unused
 *   trade       - had an eligible attacker, traded into nothing
 *   missed_lethal - lethal was available on the turn and the game was not won
 *
 * "Ended the turn with mana left" is deliberately NOT scored. Mana arithmetic
 * cannot tell "forgot to spend" from "held on purpose" — the player explained a
 * real flagged turn as holding back against an opponent global effect, which is
 * correct play. All 4 flags that rule produced in real games were wrong. It is
 * recorded as `heldManaTurns` (a style marker) instead, and reported as a
 * winrate split so we can measure whether holding actually pays off.
 *
 * Hard precondition carried into every attack-related judgment: a minion played
 * this turn without Charge/Rush cannot attack, so "you should have traded / hit
 * face" is only ever raised when at least one attacker was actually eligible.
 *
 * Pure Node/JS on purpose: no Electron imports, offline testable.
 */
class DeviationTracker {
  constructor({ filePath = null, maxGames = DEFAULT_MAX_GAMES } = {}) {
    this.filePath = filePath || null;
    this.maxGames = Math.max(1, Math.round(toFiniteNumber(maxGames, DEFAULT_MAX_GAMES)));
    this.records = [];
    this.current = null;
    this._load();
  }

  _load() {
    this.records = [];
    if (!this.filePath) return;
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, "utf8");
      if (!raw || !raw.trim()) return;
      const parsed = [];
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const rec = JSON.parse(trimmed);
          // schema 2 = decision-point model. Records written by the earlier
          // single-plan comparison are intentionally ignored: that metric was
          // measured to be uncorrelated with win/loss and must not pollute stats.
          if (
            rec &&
            typeof rec === "object" &&
            rec.schema === RECORD_SCHEMA &&
            Array.isArray(rec.deviations)
          ) {
            parsed.push(rec);
          }
        } catch {
          // Skip malformed line, keep the rest
        }
      }
      this.records = parsed.slice(-this.maxGames);
    } catch {
      this.records = [];
    }
  }

  _save() {
    if (!this.filePath) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const payload = this.records.map((r) => JSON.stringify(r)).join("\n");
      const tmpPath = `${this.filePath}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(tmpPath, payload ? `${payload}\n` : "", "utf8");
      fs.renameSync(tmpPath, this.filePath);
    } catch {
      // Never let bookkeeping break the overlay
    }
  }

  reset() {
    this.current = {
      evaluatedTurns: 0,
      deviations: [],
      // Style marker, not a mistake: turns that ended with half the mana unused.
      heldManaTurns: [],
      openTurn: null,
    };
  }

  _ensureCurrent() {
    if (!this.current) this.reset();
    return this.current;
  }

  _countEligibleAttackers(board) {
    let count = 0;
    for (const m of (board && board.friendlyMinions) || []) {
      if (!m) continue;
      try {
        if (getRemainingAttacks(m, { isHero: false }).attacks > 0) count += 1;
      } catch {
        // Ignore malformed unit
      }
    }
    return count;
  }

  _openTurn(board, tactical, turnKey) {
    const cur = this._ensureCurrent();
    const suggestion = tactical && tactical.playSuggestion ? tactical.playSuggestion : null;
    const plan = suggestion && suggestion.plan ? suggestion.plan : null;
    const hasLethal = Boolean(tactical && tactical.hasLethal);

    cur.openTurn = {
      turnKey,
      turn: toFiniteNumber(board.displayTurn || board.turn, 0),
      mana: toFiniteNumber(board.availableMana, 0),
      // Cards held at turn start. Used to keep `pass` honest: an empty hand with
      // no hero power means "nothing to do", which is not a decision at all.
      handCount: toFiniteNumber(
        board.handCount != null ? board.handCount : (board.friendlyHand || []).length,
        0
      ),
      plan,
      hasLethal,
      // Lethal can appear mid-turn after a buff/draw; remember if it ever did.
      sawLethal: hasLethal,
      // Precondition for every attack-related judgment.
      eligibleAttackers: this._countEligibleAttackers(board),
      oppMinionIds: new Set((board.opponentMinions || []).map((m) => m.id)),
      plays: [],
      heroPowerUsed: false,
      lastBoard: board,
    };
  }

  _closeOpenTurn({ gameEnded = false, result = null, finalBoard = null } = {}) {
    const cur = this.current;
    if (!cur || !cur.openTurn) return null;
    const turn = cur.openTurn;
    cur.openTurn = null;

    // 观测：关回合用的最终盘面，是否比上一次推送的旧盘面更新。
    // 「赢在自己回合」时 endGame 会显式传最终盘面，这条路径以前会误记剩余法力。
    // 记下来是为了事后统计它本来会误伤多少回，不必专门去凑那种局面。
    if (finalBoard && turn.lastBoard) {
      const manaFrom = toFiniteNumber(turn.lastBoard.availableMana, 0);
      const manaTo = toFiniteNumber(finalBoard.availableMana, 0);
      cur.boardRefresh = {
        used: true,
        manaFrom,
        manaTo,
        changed: manaFrom !== manaTo,
      };
    }

    // Winning on the turn is not a missed lethal; losing after skipping one is.
    const lethalMissed = turn.sawLethal && !(gameEnded && result === "win");

    // Lethal turns have no play suggestion; they are handled by missed_lethal below.
    if (!turn.plan) {
      if (lethalMissed) {
        cur.evaluatedTurns += 1;
        cur.deviations.push({
          turn: turn.turn,
          kinds: ["missed_lethal"],
          mana: turn.mana,
          suggested: [],
          played: (turn.plays || []).filter((p) => !p.isCoinCard).map((p) => p.name || p.cardId),
          missed: [],
          offPlan: [],
          coinMismatch: false,
          tradeSteps: [],
          enemyMinionsKilled: 0,
          attacksMade: 0,
          eligibleAttackers: turn.eligibleAttackers,
          manaLeft: turn.mana,
          heroPowerUsed: Boolean(turn.heroPowerUsed),
        });
        return null;
      }
      return null;
    }

    const suggestedPlays = (turn.plan.plays || []).filter((p) => !p.isHeroPower && p.cardId);
    const suggestedHeroPower = (turn.plan.plays || []).some((p) => p.isHeroPower);
    const tradeSteps = turn.plan.tradeSteps || [];
    const hasSuggestion = Boolean(suggestedPlays.length || suggestedHeroPower || tradeSteps.length);
    if (!hasSuggestion) return null;

    // `finalBoard` wins over the last pushed board. When you win on your own turn
    // there is no "opponent's turn started" tick to close the turn, so endGame has
    // to close it here — and the last push may predate the final cards by up to one
    // throttle interval. Real game: mana 12 → used 1 (pushed) → used 5 (too late),
    // game ended 59ms after the last mana change, so mana-left was recorded as 11
    // instead of 7.
    const board = finalBoard || turn.lastBoard || {};
    const plays = turn.plays || [];
    const coinPlays = plays.filter((p) => p.isCoinCard);
    const realPlays = plays.filter((p) => !p.isCoinCard);

    const suggestedCount = new Map();
    const nameByCardId = new Map();
    for (const p of suggestedPlays) {
      suggestedCount.set(p.cardId, (suggestedCount.get(p.cardId) || 0) + 1);
      if (p.name) nameByCardId.set(p.cardId, p.name);
    }

    const playedCount = new Map();
    for (const p of realPlays) {
      if (!p.cardId) continue;
      playedCount.set(p.cardId, (playedCount.get(p.cardId) || 0) + 1);
      if (p.name && !nameByCardId.has(p.cardId)) nameByCardId.set(p.cardId, p.name);
    }

    const missed = [];
    for (const [cardId, expected] of suggestedCount) {
      const actual = playedCount.get(cardId) || 0;
      if (actual < expected) {
        missed.push(nameByCardId.get(cardId) || cardId);
      }
    }
    if (suggestedHeroPower && !turn.heroPowerUsed) missed.push("英雄技能");

    // Only cards the engine never suggested count as off-plan, and only when
    // their cost is known (unknown-cost / generated cards cannot be planned for).
    const offPlan = [];
    const seenOffPlan = new Set();
    for (const p of realPlays) {
      if (!p.cardId || p.cost == null) continue;
      if (suggestedCount.has(p.cardId)) continue;
      if (seenOffPlan.has(p.cardId)) continue;
      seenOffPlan.add(p.cardId);
      offPlan.push(p.name || p.cardId);
    }

    const playedCoin = coinPlays.length > 0;

    const oppIdsNow = new Set((board.opponentMinions || []).map((m) => m.id));
    let enemyMinionsKilled = 0;
    for (const id of turn.oppMinionIds) {
      if (!oppIdsNow.has(id)) enemyMinionsKilled += 1;
    }
    const attacksMade = (board.friendlyMinions || []).filter(
      (m) => toFiniteNumber(m.numAttacksThisTurn, 0) > 0
    ).length;
    const manaLeft = Math.max(0, toFiniteNumber(board.availableMana, 0));

    // A coin is only wasted when its mana went unused: if mana is still left at
    // the end of the turn, then spent <= budget - 1, so everything you played was
    // already affordable without the coin. Deliberately NOT "the engine did not
    // suggest coining": a coin that funds a line the engine never proposed is a
    // different plan, not a mistake. Real game T10: 10 mana + 2 coins paid for a
    // 3-cost and a 9-cost with 0 left over — both coins were fully consumed.
    const coinWasted = playedCoin && manaLeft > 0;

    // Hard precondition: with no eligible attacker, "you should have traded" is
    // physically impossible, so it must never be raised (summoning sickness).
    // Suppressed when `pass` fires: doing nothing at all is one mistake, not two.
    // An empty hand with no hero power leaves nothing to decide, so it cannot be
    // a "pass" deviation either — that would punish a forced situation.
    const hadOption = turn.handCount > 0 || suggestedHeroPower || tradeSteps.length > 0;
    const passed =
      hadOption &&
      realPlays.length === 0 &&
      !turn.heroPowerUsed &&
      attacksMade === 0 &&
      (suggestedPlays.length > 0 || suggestedHeroPower || tradeSteps.length > 0);

    const tradeDeviation =
      !passed &&
      tradeSteps.length > 0 &&
      turn.eligibleAttackers > 0 &&
      enemyMinionsKilled === 0;

    // Held mana is NOT a deviation. Mana arithmetic cannot tell "forgot to spend"
    // from "deliberately held": the player reported holding a minion back on a
    // board with a global-effect threat, which is correct play the tracker cannot
    // see. Measured on real games, every "left >= 3 mana" flag (4 of 4) turned out
    // to be either an engine-plan artifact or a deliberate hold — precision 0/4.
    // So it is recorded as a *style marker* instead: how often you end a turn with
    // half your mana unused, and whether those games win or lose.
    const halfUnused = manaLeft >= 3 && manaLeft * 2 >= turn.mana;
    const heldMana = !passed && hadOption && halfUnused && suggestedPlays.length > 0;

    const kinds = [];
    if (passed) kinds.push("pass");
    if (coinWasted) kinds.push("coin");
    if (tradeDeviation) kinds.push("trade");
    if (lethalMissed) kinds.push("missed_lethal");

    cur.evaluatedTurns += 1;

    if (heldMana) {
      cur.heldManaTurns.push({
        turn: turn.turn,
        mana: turn.mana,
        manaLeft,
        suggested: [
          ...suggestedPlays.map((p) => p.name || p.cardId),
          ...(suggestedHeroPower ? ["英雄技能"] : []),
        ],
        played: realPlays.map((p) => p.name || p.cardId),
        heroPowerUsed: Boolean(turn.heroPowerUsed),
      });
    }

    if (!kinds.length) return null;

    const entry = {
      turn: turn.turn,
      kinds,
      mana: turn.mana,
      manaLeft,
      // Reference data only — never scored, see the class doc comment.
      suggested: [
        ...suggestedPlays.map((p) => p.name || p.cardId),
        ...(suggestedHeroPower ? ["英雄技能"] : []),
      ],
      played: realPlays.map((p) => p.name || p.cardId),
      missed,
      offPlan,
      coinMismatch: coinWasted,
      tradeSteps: tradeDeviation ? tradeSteps.slice(0, 3) : [],
      enemyMinionsKilled,
      attacksMade,
      eligibleAttackers: turn.eligibleAttackers,
      // Without this, "used only the hero power" and "did nothing" look identical
      // to every downstream reader.
      heroPowerUsed: Boolean(turn.heroPowerUsed),
    };
    cur.deviations.push(entry);
    return entry;
  }

  onState({ board, tactical } = {}) {
    if (!board || !board.active) return;
    const cur = this._ensureCurrent();
    const turnKey = `${board.turn}|${board.displayTurn}`;

    if (!board.isMyTurn) {
      // First non-my-turn tick is the end-of-my-turn board: capture it before
      // closing, otherwise mana-left / killed-minion counts use stale values.
      if (cur.openTurn) cur.openTurn.lastBoard = board;
      this._closeOpenTurn();
      return;
    }

    if (!cur.openTurn || cur.openTurn.turnKey !== turnKey) {
      this._closeOpenTurn();
      this._openTurn(board, tactical, turnKey);
      return;
    }
    cur.openTurn.lastBoard = board;
    if (tactical && tactical.hasLethal) cur.openTurn.sawLethal = true;
  }

  onCardPlayed(payload = {}) {
    const cur = this._ensureCurrent();
    if (!cur.openTurn) return;
    if (!payload.cardId) return;
    const rawCost = payload.cost;
    const cost = rawCost == null || !Number.isFinite(Number(rawCost)) ? null : Number(rawCost);
    cur.openTurn.plays.push({
      cardId: String(payload.cardId),
      name: String(payload.name || ""),
      cost,
      isCoinCard: Boolean(payload.isCoinCard),
    });
  }

  onHeroPowerUsed() {
    const cur = this._ensureCurrent();
    if (!cur.openTurn) return;
    cur.openTurn.heroPowerUsed = true;
  }

  endGame(meta = {}) {
    if (!this.current) return { added: false, reason: "no_active_game" };
    this._closeOpenTurn({
      gameEnded: true,
      result: meta.result,
      finalBoard: meta.finalBoard || null,
    });
    const cur = this.current;
    this.current = null;

    const result = meta.result;
    if (result !== "win" && result !== "loss" && result !== "tie") {
      return { added: false, reason: "invalid_result" };
    }
    if (!cur.evaluatedTurns) {
      return { added: false, reason: "no_evaluated_turns" };
    }

    const timestamp = toFiniteNumber(meta.timestamp, Date.now()) || Date.now();
    const record = {
      schema: RECORD_SCHEMA,
      fingerprint: String(meta.fingerprint || ""),
      dateKey: meta.dateKey ? String(meta.dateKey) : formatLocalDateKey(new Date(timestamp)),
      timestamp,
      deckName: String(meta.deckName || "未知卡组"),
      playerClassZh: String(meta.playerClassZh || ""),
      oppClassZh: String(meta.oppClassZh || ""),
      isCoin: meta.isCoin === true ? true : meta.isCoin === false ? false : null,
      result,
      turns: toFiniteNumber(meta.turns, 0),
      durationSec: toFiniteNumber(meta.durationSec, 0),
      evaluatedTurns: cur.evaluatedTurns,
      deviatedTurns: cur.deviations.length,
      deviations: cur.deviations,
      heldManaTurns: cur.heldManaTurns,
      // null = 这局不是「在自己回合结束」，或没有旧盘面可比
      boardRefresh: cur.boardRefresh || null,
    };

    if (record.fingerprint) {
      const idx = this.records.findIndex((r) => r && r.fingerprint === record.fingerprint);
      if (idx >= 0) this.records.splice(idx, 1);
    }
    this.records.push(record);
    if (this.records.length > this.maxGames) {
      this.records = this.records.slice(-this.maxGames);
    }
    this._save();
    return { added: true, record };
  }

  getReport() {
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

    for (const rec of this.records) {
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

    const recent = [...this.records]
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
      deviationRate: evaluatedTurns > 0 ? Number(((deviatedTurns / evaluatedTurns) * 100).toFixed(1)) : null,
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

  clear() {
    const removed = this.records.length;
    this.records = [];
    this._save();
    return { removed };
  }
}

module.exports = {
  DeviationTracker,
};
