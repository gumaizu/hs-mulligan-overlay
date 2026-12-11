"use strict";

const fs = require("fs");
const path = require("path");
const { formatLocalDateKey } = require("./matchHistory");
const { getRemainingAttacks } = require("./tacticalEngine");

// 决策点种类、小工具与报表聚合都在 `./deviationReport`（D52 拆出，纯函数可单测）。
const { toFiniteNumber, buildDeviationReport } = require("./deviationReport");
// 正向习惯（D55）：与偏差账本完全独立，只记做对的，不记失误。
const { detectTurnHabits, countEnemyKills } = require("./habitMemory");

const RECORD_SCHEMA = 2;
const DEFAULT_MAX_GAMES = 500;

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
  constructor({ filePath = null, maxGames = DEFAULT_MAX_GAMES, habitMemory = null } = {}) {
    this.filePath = filePath || null;
    this.maxGames = Math.max(1, Math.round(toFiniteNumber(maxGames, DEFAULT_MAX_GAMES)));
    // 正向习惯落盘由外层注入（D55）：本类只判「这局命中了什么」，累计在 HabitMemory。
    this.habitMemory = habitMemory || null;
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
      // 正向习惯：同类单局最多计 1 次，用 Set 天然去重（D55）。
      habits: new Set(),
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

  _openTurn(board, tactical, turnKey, keyTurnWarning = "") {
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
      // --- 正向习惯用的观测点（D55），只读、不参与偏差判定 ---
      postureCode: (tactical && tactical.posture && tactical.posture.code) || "",
      keyTurn: Boolean(keyTurnWarning),
      minionsAtStart: (board.friendlyMinions || []).length,
      sawDiscover: false,
      discoverBeforePlay: false,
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

    // 正向习惯（D55）必须在所有 early return 之前判：干净斩杀往往正好落在
    // 「没有出牌建议」那条分支里，放到函数末尾会漏掉最典型的一类。
    for (const kind of detectTurnHabits(turn, { gameEnded, result, finalBoard })) cur.habits.add(kind);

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

    const enemyMinionsKilled = countEnemyKills(turn, board);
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

  onState({ board, tactical, keyTurnWarning = "" } = {}) {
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
      this._openTurn(board, tactical, turnKey, keyTurnWarning);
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

  /**
   * 发现 / 找牌（D55）：只用来判「先找牌再打」，不参与偏差判定。
   * 记录「本回合出现过发现」以及「发现发生在任何出牌之前」两件事。
   */
  onDiscoverStart() {
    const cur = this._ensureCurrent();
    if (!cur.openTurn) return;
    cur.openTurn.sawDiscover = true;
    if ((cur.openTurn.plays || []).length === 0) cur.openTurn.discoverBeforePlay = true;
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
    // 正向习惯先落盘（D55）：放在「有没有评估回合」之前，因为干净斩杀那一局
    // 常常一个评估回合都没有 —— 做对的事不该被偏差账本的准入门槛挡掉。
    const timestamp = toFiniteNumber(meta.timestamp, Date.now()) || Date.now();
    const habits = Array.from(cur.habits || []);
    if (this.habitMemory) {
      try {
        this.habitMemory.recordGame(habits, timestamp);
      } catch {
        // 习惯记忆是加分项，写失败不许影响主流程
      }
    }
    if (!cur.evaluatedTurns) {
      return { added: false, reason: "no_evaluated_turns", habits };
    }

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
      // 本局命中的正向习惯（D55）：复盘卡只读这个，不参与任何统计口径。
      habits,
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
    // 聚合逻辑在 `./deviationReport`（D52）：纯函数，能单独喂样本测边界。
    return buildDeviationReport(this.records);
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
