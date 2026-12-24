"use strict";

const { PowerLogParser } = require("./powerParser");
const { evaluateBoard } = require("./tacticalEngine");
const { detectLethal } = require("./combatSolver");
const { buildBoardSnapshot } = require("./boardSnapshot");
const { simulateFromTactical, simulateTurnLines } = require("./turnSimulator");
const { enrichPlayFromHand } = require("./turnSimCandidates");
const { isCoinPlay } = require("./tempoDiscipline");
const { isSymmetricAoePlay } = require("./turnOrderRules");
const { normalizeCardId } = require("./constants");
const { DIRECT_DAMAGE_BY_NAME } = require("./lethalSolver");
const { SPELL_POWER_BY_NAME } = require("./lethalActions");
const { auditWinRateReview } = require("./winRateCurveReview");
const {
  MAX_ISSUES, ISSUE_TYPES, ISSUE_LABELS, LINE_DIVERGENCE_MIN_DELTA, CHEAP_FILLER_MAX_COST,
  ORDER_RULES, REPORT_TEXT, LINE_DETAIL_TEMPLATE, LETHAL_DETAIL_TEMPLATE,
} = require("./replayAuditRules");

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const effHp = (hero) => (hero ? Math.max(0, num(hero.health, 30) - num(hero.damage)) : 30);
const cloneRaw = (raw) => (raw ? JSON.parse(JSON.stringify(raw)) : null);

function manaOfPlayer(parser, controller) {
  const pl = parser && typeof parser.players === "object" && parser.players.get ? parser.players.get(controller) : null;
  if (!pl) return null;
  const res = num(pl.resources), used = num(pl.resourcesUsed);
  const temp = num(pl.tempResources), overload = num(pl.overloadLocked);
  return {
    availableMana: Math.max(0, res + temp - used - overload),
    resources: res, resourcesUsed: used, tempResources: temp, overloadLocked: overload,
  };
}

function applyManaToRaw(raw, mana) {
  if (!raw || !mana) return raw;
  raw.availableMana = mana.availableMana;
  raw.resources = mana.resources;
  raw.resourcesUsed = mana.resourcesUsed;
  raw.tempResources = mana.tempResources;
  raw.overloadLocked = mana.overloadLocked;
  return raw;
}

function extractTurns(logText) {
  if (typeof logText !== "string" || !logText.trim()) return [];
  const parser = new PowerLogParser(), games = [];
  let cur = null, playedThisLine = null;
  const startGame = () => {
    cur = { turns: new Map(), fallbackByTurn: new Map(), plays: [], lastOppEffHp: null, local: null };
    games.push(cur);
  };
  startGame();
  parser.on("game:create", () => {
    if (cur && (cur.turns.size || cur.fallbackByTurn.size || cur.plays.length)) startGame();
  });
  parser.on("card:played", (e) => {
    const p = {
      cardId: String(e.cardId || ""), name: String(e.name || ""),
      cost: num(e.cost, null), turn: num(e.turn), controller: e.controller,
    };
    if (cur) cur.plays.push(p);
    if (!playedThisLine) playedThisLine = p;
  });
  for (const line of logText.split(/\r?\n/)) {
    let prevRaw = null;
    try {
      const st = parser.getBoardState();
      if (st && st.active) prevRaw = cloneRaw(st);
    } catch { /* ignore */ }
    const localId = cur.local != null ? cur.local : (parser.localPlayerId != null ? parser.localPlayerId : 1);
    const prevMana = manaOfPlayer(parser, localId);
    playedThisLine = null;
    try { parser.feedLine(line); } catch { continue; }
    if (playedThisLine && playedThisLine.controller != null && cur.local == null) {
      cur.local = playedThisLine.controller;
    }
    let st;
    try { st = parser.getBoardState(); } catch { continue; }
    if (!st || !st.active) continue;
    const opp = st.opponentHero;
    const oppEffHp = opp ? Math.max(0, effHp(opp) + num(opp.armor)) : null;
    if (oppEffHp != null) cur.lastOppEffHp = oppEffHp;
    const dt = num(st.displayTurn);
    if (dt <= 0) continue;
    const anyCur = Array.from(parser.players.values()).some((p) => p && p.isCurrentPlayer);
    const lp = cur.local != null ? parser.players.get(cur.local) : null;
    const first = lp ? Boolean(lp.isFirstPlayer) : true;
    const mine = st.isMyTurn || (!anyCur && (num(st.turn) % 2 === 1) === first);
    if (!mine) continue;
    const manaNow = manaOfPlayer(parser, cur.local != null ? cur.local : localId);
    cur.fallbackByTurn.set(dt, {
      turn: dt, rawBoard: applyManaToRaw(cloneRaw(st), manaNow), plays: [], oppEffHpAtStart: oppEffHp,
    });
    if (playedThisLine && (cur.local == null || playedThisLine.controller === cur.local) && !cur.turns.has(dt) && prevRaw) {
      cur.turns.set(dt, {
        turn: dt, rawBoard: applyManaToRaw(prevRaw, prevMana), plays: [], oppEffHpAtStart: oppEffHp,
      });
    }
  }
  const out = [];
  games.forEach((g, gi) => {
    for (const [t, rec] of g.fallbackByTurn) if (!g.turns.has(t)) g.turns.set(t, rec);
    for (const play of g.plays) {
      if (g.local != null && play.controller != null && play.controller !== g.local) continue;
      const rec = g.turns.get(play.turn);
      if (rec) rec.plays.push(play);
    }
    const list = Array.from(g.turns.values())
      .filter((r) => r.rawBoard && r.plays.length > 0)
      .sort((a, b) => a.turn - b.turn);
    list.forEach((r, i) => {
      r.game = gi;
      r.oppEffHpAtEnd = i + 1 < list.length ? list[i + 1].oppEffHpAtStart : g.lastOppEffHp;
    });
    out.push(...list);
  });
  return out;
}

function isCheapFillerCoinLine(plays) {
  const list = Array.isArray(plays) ? plays : [];
  if (!list.some((p) => p && isCoinPlay(p))) return false;
  const others = list.filter((p) => p && !isCoinPlay(p));
  return Boolean(others.length) && others.every((p) => {
    if (p.cost == null || p.cost === "" || p.cost === "-") return false;
    const c = Number(p.cost);
    return Number.isFinite(c) && c <= CHEAP_FILLER_MAX_COST;
  });
}

function cardMetaOf(cardId, cardIdIndex) {
  if (!cardId || !cardIdIndex || typeof cardIdIndex.get !== "function") return null;
  const id = String(cardId).trim();
  return cardIdIndex.get(id) || cardIdIndex.get(normalizeCardId(id)) || null;
}

function typeFromHandCard(c) {
  if (!c) return "";
  const t = String(c.type || "").toUpperCase();
  if (t) return t;
  const ct = String(c.cardType || "").toUpperCase();
  return { MINION: "M", SPELL: "S", WEAPON: "W", LOCATION: "L", HERO: "H" }[ct] || "";
}

function enrichPlayList(plays, raw, cardIdIndex) {
  const hand = raw && Array.isArray(raw.friendlyHand) ? raw.friendlyHand : [];
  return (Array.isArray(plays) ? plays : []).map((p) => {
    if (!p) return p;
    const cardId = String(p.cardId || ""), name = String(p.name || "");
    const handCard = hand.find((c) => c && ((cardId && c.cardId === cardId) ||
      (name && (c.name === name || c.entityName === name)))) || null;
    const meta = cardMetaOf(cardId, cardIdIndex);
    const type = typeFromHandCard(handCard) || String((meta && meta.type) || "").toUpperCase();
    let cost = p.cost;
    if ((cost == null || cost === "") && handCard && handCard.cost != null) cost = handCard.cost;
    if ((cost == null || cost === "") && meta && meta.cost != null) cost = meta.cost;
    const cnum = cost == null || cost === "" || cost === "-" ? null : Number(cost);
    const base = {
      ...p,
      name: name || (handCard && (handCard.name || handCard.entityName)) || (meta && meta.name) || cardId,
      cardId, cost: Number.isFinite(cnum) ? cnum : null, type: type || "S",
      isCoinCard: Boolean(p.isCoinCard || isCoinPlay(p)),
    };
    return handCard ? enrichPlayFromHand(base, hand, null) : base;
  });
}

function detectOrderIssue(plays, raw, cardIdIndex) {
  const list = Array.isArray(plays) ? plays : [];
  const names = list.map((p) => String((p && (p.name || p.cardId)) || ""));
  const spIdx = names.findIndex((n) => Boolean(SPELL_POWER_BY_NAME[n]));
  const dmgIdx = names.findIndex((n) => { const s = DIRECT_DAMAGE_BY_NAME[n]; return Boolean(s && s.type === "spell"); });
  if (spIdx >= 0 && dmgIdx >= 0 && dmgIdx < spIdx) return ORDER_RULES.spellBeforePower(names[dmgIdx], names[spIdx]);
  const enriched = enrichPlayList(list, raw, cardIdIndex);
  const aoeIdx = enriched.findIndex((p) => p && isSymmetricAoePlay(p));
  if (aoeIdx > 0) {
    const minionIdx = enriched.findIndex((p, i) => {
      if (i >= aoeIdx || !p || !/^(M|MINION)$/i.test(String(p.type || ""))) return false;
      return !SPELL_POWER_BY_NAME[String(p.name || "")];
    });
    if (minionIdx >= 0) return ORDER_RULES.aoeBeforeMinion(names[minionIdx], names[aoeIdx]);
  }
  return "";
}

const cardKeyOf = (p) => String((p && (p.cardId || p.name)) || "").trim().toLowerCase();

function lineMatchesPlays(line, plays) {
  const a = (Array.isArray(line && line.plays) ? line.plays : []).map(cardKeyOf).sort();
  const b = (Array.isArray(plays) ? plays : []).map(cardKeyOf).sort();
  return a.length === b.length && a.length > 0 && a.every((k, i) => k && k === b[i]);
}

function scoreActualLine(sim, snap, plays, raw, cardIdIndex) {
  const lines = sim && Array.isArray(sim.lines) ? sim.lines : [];
  const matched = lines.find((l) => lineMatchesPlays(l, plays));
  if (matched && Number.isFinite(Number(matched.score))) return Number(matched.score);
  const actualPlays = enrichPlayList(plays, raw, cardIdIndex);
  if (!actualPlays.length || actualPlays.some((p) => !p || p.cost == null)) return null;
  let res = null;
  try {
    res = simulateTurnLines(snap, [{ id: "actual", label: "玩家实际", plays: actualPlays, attack: "trade" }], { cardIdIndex });
  } catch { res = null; }
  return res && Number.isFinite(Number(res.score)) ? Number(res.score) : null;
}

function analyzeTurn(turn, opts = {}) {
  const issues = [];
  if (!turn || !turn.rawBoard || !Array.isArray(turn.plays)) return issues;
  const raw = turn.rawBoard, plays = turn.plays, cardIdIndex = opts.cardIdIndex || null;
  let tac = opts.tactical;
  if (!tac) { try { tac = evaluateBoard(raw, { cardIdIndex }); } catch { tac = null; } }

  let lethal = null;
  try { lethal = detectLethal(raw, { tactical: tac, cardIdIndex }); } catch { lethal = { isLethal: false }; }
  const endHp = turn.oppEffHpAtEnd != null ? num(turn.oppEffHpAtEnd) : num(opts.oppEffHpAtEnd);
  if (lethal && lethal.isLethal && !(endHp <= 0)) {
    issues.push({ type: "missed_lethal", turn: turn.turn, detail: LETHAL_DETAIL_TEMPLATE(lethal.summary || "本地判定", endHp) });
  }

  const orderText = detectOrderIssue(plays, raw, cardIdIndex);
  if (orderText) issues.push({ type: "order_issue", turn: turn.turn, detail: orderText });

  if (lethal && !lethal.isLethal && plays.length) {
    let snap = null, sim = null;
    try {
      snap = buildBoardSnapshot(raw, { cardIdIndex });
      sim = simulateFromTactical({ ...snap, tactical: tac }, { playSuggestion: tac && tac.playSuggestion }, { cardIdIndex });
    } catch { sim = null; }
    const simSteps = Array.isArray(tac && tac.playSuggestion && tac.playSuggestion.steps) ? tac.playSuggestion.steps : [];
    const suggestionIsEmpty = !simSteps.length ||
      (tac && tac.playSuggestion && /空过|结束回合/.test(String(tac.playSuggestion.summary || "")));
    if (sim && sim.bestLine && sim.score > 0 && !suggestionIsEmpty) {
      const recommended = firstPlayName(sim.bestLine);
      const recPlays = Array.isArray(sim.bestLine.plays) ? sim.bestLine.plays : [];
      const recIsEmpty = !recPlays.length || !recommended ||
        /^(无|空过|结束回合)$/.test(String(recommended).trim()) || /空过/.test(String(sim.summary || ""));
      const actual = String(plays[0].name || plays[0].cardId || "");
      if (!recIsEmpty && actual && !sameCard(recommended, actual, cardIdIndex) && !isCheapFillerCoinLine(recPlays)) {
        const actualScore = snap ? scoreActualLine(sim, snap, plays, raw, cardIdIndex) : null;
        const delta = actualScore == null ? null : Math.round(Number(sim.score) - actualScore);
        if (delta != null && delta >= LINE_DIVERGENCE_MIN_DELTA) {
          issues.push({
            type: "line_divergence", turn: turn.turn,
            detail: LINE_DETAIL_TEMPLATE(recommended, actual, delta, sim.summary), scoreDelta: delta,
          });
        }
      }
    }
  }
  return issues;
}

function firstPlayName(line) {
  const plays = Array.isArray(line.plays) ? line.plays : [];
  if (!plays.length) return line.label || "";
  const p = plays[0];
  return String(p.name || p.shortName || p.cardId || "");
}

function sameCard(a, b, cardIdIndex) {
  const na = String(a).trim(), nb = String(b).trim();
  if (na === nb) return true;
  if (cardIdIndex && typeof cardIdIndex.get === "function") {
    const ida = normalizeByName(na, cardIdIndex), idb = normalizeByName(nb, cardIdIndex);
    if (ida && idb && ida === idb) return true;
  }
  return false;
}

function normalizeByName(name, cardIdIndex) {
  for (const [id, meta] of cardIdIndex) if (meta && meta.name === name) return id;
  return null;
}

function auditPowerLog(logText, opts = {}) {
  const turns = extractTurns(logText), cardIdIndex = opts.cardIdIndex || null, issues = [];
  let effectiveTurns = 0;
  for (let i = 0; i < turns.length; i++) {
    const t = { ...turns[i] }, next = turns[i + 1];
    if (next && next.game === t.game) {
      t.oppEffHpAtEnd = next.oppEffHpAtStart;
    } else if (opts.finalOppEffHp != null) {
      t.oppEffHpAtEnd = opts.finalOppEffHp;
    }
    issues.push(...analyzeTurn(t, { cardIdIndex, oppEffHpAtEnd: t.oppEffHpAtEnd }));
    if (t.plays.length) effectiveTurns += 1;
  }
  issues.sort((a, b) => ISSUE_TYPES.indexOf(a.type) - ISSUE_TYPES.indexOf(b.type) || a.turn - b.turn);
  const counts = { missed_lethal: 0, order_issue: 0, line_divergence: 0 };
  for (const it of issues) if (counts[it.type] != null) counts[it.type] += 1;
  return {
    gameCount: opts.gameCount != null ? num(opts.gameCount) : new Set(turns.map((t) => t.game)).size,
    turnCount: effectiveTurns,
    issueCounts: counts, issues: issues.slice(0, MAX_ISSUES),
    ...auditWinRateReview(turns, opts),
  };
}

function formatReport(result) {
  if (!result || !result.turnCount) return REPORT_TEXT.empty;
  const c = result.issueCounts || {};
  const lines = [
    REPORT_TEXT.head(result.gameCount, result.turnCount),
    REPORT_TEXT.counts(c.missed_lethal || 0, c.order_issue || 0, c.line_divergence || 0),
  ];
  const top = (result.issues || []).slice(0, 8);
  if (!top.length) lines.push(REPORT_TEXT.clean);
  else {
    lines.push(REPORT_TEXT.top);
    top.forEach((it, i) => lines.push(REPORT_TEXT.item(i, it.turn, ISSUE_LABELS[it.type] || it.type, it.detail)));
  }
  return lines.join("\n");
}

module.exports = { auditPowerLog, analyzeTurn, extractTurns, formatReport, ISSUE_TYPES, MAX_ISSUES };
