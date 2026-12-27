"use strict";

/**
 * 扩展严苛档错斩/伏笔抓捕器（纯 Node，零 Electron）：
 *   1. missed_lethal (severity=3)：确认可斩杀却未斩且对局继续；
 *   2. missed_defense (severity=2)：对手明牌场攻可斩杀、我有保命线却未交且下回合立即阵亡；
 *   3. major_throw (severity=1)：T>=4 出现极大模拟分差断层且 <=2 回合内输掉。
 * 每局最多取最高严重度 1 条，彻底剔除战网 ID/昵称，零黑话与套话。
 */

const { visibleDamage } = require("./survivalGuard");
const { isFullFreeze } = require("./cardRoleTagger");
const { validateManaSequence } = require("./tempoDiscipline");
const crypto = require("crypto");
const {
  simulateTurnLines,
  cloneState,
  LETHAL_SCORE,
  lineMetrics,
} = require("./turnSimulator");
const { heroEffectiveHp, scoreEndOfTurn } = require("./turnScoring");
const { applyPlay, applyAttack, isCoinCard } = require("./turnSettle");
const { enrichPlayFromHand } = require("./turnSimCandidates");
const { getCardEffectText } = require("./cardTextIndex");
const { normalizeHeroZh } = require("./metaFeedClient");
const { GUIDE_JARGON_RE } = require("./combatInsightsGuide");

const MAJOR_THROW_SCORE_GAP = 65;
const MAX_BOARD_SUMMARY_CHARS = 80;
const MAX_ACTUAL_PLAY_CHARS = 60;
const MAX_BEST_PLAY_CHARS = 80;
const MAX_TIP_CHARS = 36;
const SEVERITY = { missed_lethal: 3, missed_defense: 2, major_throw: 1 };

const BATTLETAG_RE = /[A-Za-z0-9_\u4e00-\u9fff]+#\d{3,6}/g;

function num(v, d = 0) {
  if (v == null || v === "") return d;
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function sanitizeBlunderText(text, maxChars, playerNames = []) {
  let s = String(text == null ? "" : text).replace(BATTLETAG_RE, "");
  for (const name of Array.isArray(playerNames) ? playerNames : []) {
    const clean = String(name || "").trim();
    if (clean.length >= 2) s = s.split(clean).join("");
  }
  s = s.replace(GUIDE_JARGON_RE, "").replace(/\s+/g, " ").trim();
  if (s.length <= maxChars) return s;
  return maxChars <= 1 ? s.slice(0, maxChars) : `${s.slice(0, maxChars - 1)}…`;
}

function computeDedupeKey({ matchKey = "", mySlug = "", oppSlug = "", turn = 0, kind = "" }) {
  const seed = `${matchKey || "anon"}|${mySlug || "unknown"}|${oppSlug || "unknown"}|${turn}|${kind}`;
  return crypto.createHash("sha256").update(seed).digest("hex").slice(0, 16);
}

function isFrozenAllPlay(p) {
  const txt = String((p && p.text) || "");
  return Boolean(p && p.freezeAll) || (!/亡语/.test(txt) && isFullFreeze(txt));
}

function simLineScore(snap, plays, attack, opts = {}) {
  const list = Array.isArray(plays) ? plays : [];
  try {
    const res = simulateTurnLines(snap, [{
      id: "eval", label: "eval", plays: list, attack: attack || "trade", hold: !list.length,
    }], {
      cardTextIndex: opts.cardTextIndex || null,
      strategies: [attack || "trade"],
      timeBudgetMs: 35,
    });
    return res && Number.isFinite(Number(res.score)) ? Number(res.score) : null;
  } catch {
    return null;
  }
}

function evalLineEndState(boardSnapshot, plays = [], attack = "trade", opts = {}) {
  const state = cloneState(boardSnapshot, opts);
  const heroMaxHp = Math.max(
    30,
    num(boardSnapshot && boardSnapshot.me && (boardSnapshot.me.maxHp || boardSnapshot.me.health), 30),
    state.me.hp
  );
  state._manaStart = state.mana;
  const applied = [];
  for (const raw of Array.isArray(plays) ? plays : []) {
    if (!raw) continue;
    const p = { ...raw };
    const cost = num(p.cost);
    if (cost > state.mana || p.cantPlay) continue;

    const r = applyPlay(state, p);
    if (!r && /^(M|MINION|L|LOCATION)$/i.test(p.type)) continue;
    if (r) {
      applied.push(r);
    } else if (num(p.heal) > 0 || num(p.armor) > 0 || isFrozenAllPlay(p)) {
      applied.push({ text: p.name || "保命牌" });
    }
    if (num(p.heal) > 0) state.me.hp = Math.min(heroMaxHp, state.me.hp + num(p.heal));
    if (num(p.armor) > 0) state.me.armor += num(p.armor);
    if (isFrozenAllPlay(p)) {
      for (const m of state.opp.minions) if (!m.dormant) m.frozen = true;
      if (/冻结所有敌人|冻结所有敌方角色/.test(p.text)) state.opp.frozen = true;
    }
  }
  applyAttack(state, attack);
  const simScore = simLineScore(boardSnapshot, plays, attack, opts);
  return {
    state,
    applied,
    score: simScore != null ? simScore : scoreEndOfTurn(state),
    metrics: lineMetrics(state),
    oppHp: heroEffectiveHp(state.opp),
    meHp: heroEffectiveHp(state.me),
  };
}

function isDeadToVisibleBoard(endStateOrSnap, oppWeaponAtk = 0) {
  if (!endStateOrSnap) return false;
  const { me = {}, opp = {} } = endStateOrSnap;
  return visibleDamage(me, opp, oppWeaponAtk).faceDamage >= heroEffectiveHp(me);
}

function playToSimItem(c) {
  return {
    ...c,
    entityId: String(c.entityId || c.id || ""),
    name: c.name || c.shortName || c.entityName || "",
    cardId: c.cardId || "",
    cost: c.cost != null ? num(c.cost, null) : null,
    type: c.type || (c.cardType === "MINION" ? "M" : c.cardType === "SPELL" ? "S" : ""),
    damage: c.damage != null ? num(c.damage) : null,
    aoe: Boolean(c.aoe),
    atk: c.atk,
    hp: c.hp,
    taunt: Boolean(c.taunt),
    charge: Boolean(c.charge),
    spellPower: c.spellPower,
    heal: num(c.heal),
    armor: num(c.armor),
    freezeAll: Boolean(c.freezeAll),
    text: c.text || "",
  };
}

function enrichSimPlay(raw, hand, cardTextIndex = null) {
  if (!raw) return raw;
  const base = playToSimItem(raw);
  const list = Array.isArray(hand) ? hand : [];
  const p = { ...enrichPlayFromHand(base, list, cardTextIndex) };
  const txt = String(p.text || "") || getCardEffectText(p.cardId, cardTextIndex);
  if (txt) p.text = txt;
  if (!p.type) p.type = "S";
  const isInstantSelf = !/亡语/.test(txt) && !/为敌方|所有敌方/.test(txt);
  if (!(num(p.heal) > 0) && isInstantSelf) {
    const m = txt.match(/恢复\s*(\d+)\s*点生命/);
    if (m) p.heal = Number(m[1]) || 0;
  }
  if (!(num(p.armor) > 0) && isInstantSelf) {
    const m = txt.match(/获得\s*(\d+)\s*点护甲/);
    if (m) p.armor = Number(m[1]) || 0;
  }
  if (!p.freezeAll && isFrozenAllPlay({ text: txt })) p.freezeAll = true;
  if (p.damage == null && txt && !/所有|随机|每个|随从|亡语|奥秘|回合结束/.test(txt)) {
    const m = txt.match(/造成\s*(\d+)\s*点伤害/);
    if (m) p.damage = Number(m[1]) || null;
  }
  return p;
}

function buildAutoCandidates(boardSnapshot, tactical, explicitLines = [], opts = {}) {
  const cardTextIndex = opts.cardTextIndex || null;
  const hand = (boardSnapshot && boardSnapshot.me && Array.isArray(boardSnapshot.me.hand))
    ? boardSnapshot.me.hand : [];
  const enrich = (p) => enrichSimPlay(p, hand, cardTextIndex);
  const candidates = [];
  const seen = new Set();
  const addLine = (label, plays, attack = "trade") => {
    const clean = (Array.isArray(plays) ? plays : []).filter((p) => p && p.name);
    if (!clean.length || clean.length !== plays.length || clean.some((p) => p.cantPlay)) return;
    if (!validateManaSequence(clean, boardSnapshot.mana?.avail, cardTextIndex).ok) return;
    const sig = `${attack}:${clean.map((p) => p.entityId || p.name).join(">")}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    candidates.push({ id: `c${candidates.length + 1}`, label, plays: clean, attack });
  };

  for (const c of Array.isArray(explicitLines) ? explicitLines : []) {
    if (c && Array.isArray(c.plays)) addLine(c.label || "候选", c.plays.map(enrich), c.attack || "trade");
  }

  const sug = tactical && tactical.playSuggestion;
  if (sug && sug.plan && Array.isArray(sug.plan.plays)) {
    const basePlays = sug.plan.plays.map(enrich);
    addLine(sug.summary || "建议线", basePlays, "trade");
    addLine("走脸线", basePlays, "face");
  }

  const avail = num(boardSnapshot && boardSnapshot.mana && boardSnapshot.mana.avail);
  const coinCard = hand.find((c) => c && !c.cantPlay && isCoinCard(c));
  const budget = avail + (coinCard ? 1 : 0);
  const withCoin = (plays) => {
    if (!coinCard) return plays;
    const total = plays.reduce((s, p) => s + num(p && p.cost), 0);
    if (total <= avail || total > budget) return plays;
    return [enrich(coinCard), ...plays];
  };
  const playable = hand
    .map(enrich)
    .filter((c) => c && !c.cantPlay && c.name && c.cost != null && c.cost <= budget && !isCoinCard(c))
    .sort((a, b) => (b.cost || 0) - (a.cost || 0));

  for (const card of playable.slice(0, 3)) {
    addLine(card.name, withCoin([card]), "trade");
    if (card.damage || card.charge) addLine(`${card.name}走脸`, withCoin([card]), "face");
  }
  for (let i = 0; i < playable.length && candidates.length < 5; i++) {
    for (let j = i + 1; j < playable.length && candidates.length < 5; j++) {
      if ((playable[i].cost || 0) + (playable[j].cost || 0) <= budget) {
        addLine(`${playable[i].name}+${playable[j].name}`, withCoin([playable[i], playable[j]]), "trade");
      }
    }
  }
  return candidates.slice(0, 5);
}

function summarizeBoard(boardSnapshot, turn) {
  const snap = boardSnapshot || {};
  const me = snap.me || {};
  const opp = snap.opp || {};
  const myAtk = (me.minions || []).reduce((s, m) => s + num(m && m.atk), 0);
  const oppAtk = (opp.minions || []).reduce((s, m) => s + num(m && m.atk), 0);
  const myHp = num(me.hp, 30) + num(me.armor);
  const oppHp = num(opp.hp, 30) + num(opp.armor);
  const mana = num(snap.mana && snap.mana.avail);
  return `T${turn} ${mana}费 我${myHp}血(场攻${myAtk}) vs 敌${oppHp}血(场攻${oppAtk})`;
}

function formatPlayList(plays, emptyText = "空过未打") {
  const list = (Array.isArray(plays) ? plays : [])
    .map((p) => (typeof p === "string" ? p : p && p.name))
    .filter(Boolean);
  return list.length ? list.join("→") : emptyText;
}

function buildDefensiveTip(plays, avail) {
  const names = formatPlayList(plays, "交解牌/嘲讽");
  return `${avail}费优先打${names}保命防反杀`;
}

/**
 * 从整局回合记录中抓捕最多 1 条最高严重度的严苛失误。
 */
function detectGameBlunder(gameRecord, opts = {}) {
  const g = gameRecord || {};
  const turns = Array.isArray(g.turns) ? g.turns : [];
  if (!turns.length) return null;

  const mySlug = String(g.mySlug || "").trim() || "unknown";
  const oppSlug = String(g.oppSlug || "").trim() || "unknown";
  const oppCls = normalizeHeroZh(g.oppCls || "") || String(g.oppCls || "").trim();
  const result = String(g.result || "");
  const finalTurn = Math.max(0, num(g.finalTurn));
  const playerNames = Array.isArray(g.playerNames) ? g.playerNames : [];
  const majorGap = num(opts.majorThrowGap, MAJOR_THROW_SCORE_GAP);
  const matchKey = String(g.matchKey || g.fingerprint || `${mySlug}:${oppSlug}:${finalTurn}`);

  const findings = [];
  for (const t of turns) {
    if (!t || !t.boardSnapshot || num(t.turn) <= 0) continue;
    const turn = num(t.turn);
    const snap = t.boardSnapshot;
    const avail = num(snap.mana && snap.mana.avail);
    const hand = snap.me && Array.isArray(snap.me.hand) ? snap.me.hand : [];
    // 实战只取日志里确实打过的牌，不能根据总费用替玩家补交硬币。
    const actualPlays = (Array.isArray(t.actualPlays) ? t.actualPlays : []).filter(Boolean)
      .map((p) => enrichSimPlay(p, hand, opts.cardTextIndex || null));
    const actualEval = evalLineEndState(snap, actualPlays, t.actualAttack || "trade", opts);

    const candidates = buildAutoCandidates(snap, t.tactical, t.candidateLines, opts);
    const bestSim = candidates.length
      ? simulateTurnLines(snap, candidates, {
          cardTextIndex: opts.cardTextIndex || null,
          strategies: ["trade", "face"],
          timeBudgetMs: 35,
        })
      : null;

    const observedHp = t.endBoardSnapshot?.opp?.hp;
    const oppSurvived =
      t.oppSurvived !== undefined
        ? Boolean(t.oppSurvived)
        : !(result === "win" && turn >= finalTurn) && (observedHp == null || observedHp > 0);

    // 1) 严苛档错斩：有确切斩杀线却未斩且对手活过本回合
    const tacLethal = Boolean(t.tactical && t.tactical.hasLethal);
    const bestMetrics =
      bestSim && Array.isArray(bestSim.lines) && bestSim.lines[0] && bestSim.lines[0].metrics;
    const simMeAlive = !bestMetrics || bestMetrics.meHp > 0;
    const simLethal = Boolean(
      bestSim && simMeAlive && bestSim.oppEffectiveHp <= 0 && bestSim.score >= LETHAL_SCORE
    );
    if (oppSurvived && (observedHp != null || t.oppSurvived === true || actualEval.oppHp > 0) && (tacLethal || simLethal)) {
      const lethalNames =
        tacLethal && Array.isArray(t.tactical.lethalSteps) && t.tactical.lethalSteps.length
          ? t.tactical.lethalSteps.slice(0, 3).join("→")
          : formatPlayList(bestSim && bestSim.bestLine && bestSim.bestLine.plays, "直伤+场攻全走脸");
      findings.push({
        turn,
        kind: "missed_lethal",
        severity: SEVERITY.missed_lethal,
        scoreGap: LETHAL_SCORE,
        boardSummary: summarizeBoard(snap, turn),
        actualPlay: formatPlayList(actualPlays),
        bestPlay: lethalNames,
        tip: `${avail}费手牌加场攻已够斩杀别漏算`,
      });
      continue;
    }

    // 2) 严苛档漏防：对手明牌场攻已够斩、我有可行保命线却没打且下回合立即阵亡
    const diedNextTurn = t.oppKilledUsNextTurn !== undefined
      ? Boolean(t.oppKilledUsNextTurn)
      : result === "loss" && finalTurn >= turn && finalTurn <= turn + 1;
    const endSnap = t.endBoardSnapshot || actualEval.state;
    const oppWeaponAtk = num(t.oppWeaponAtk);
    if (diedNextTurn && heroEffectiveHp(endSnap.me) > 0 && isDeadToVisibleBoard(endSnap, oppWeaponAtk)) {
      let saveLine = null;
      let saveScore = -Infinity;
      for (const cand of candidates) {
        const candEnd = evalLineEndState(snap, cand.plays, cand.attack || "trade", opts);
        if (formatPlayList(cand.plays) === formatPlayList(actualPlays)) continue;
        if (!isDeadToVisibleBoard(candEnd.state, oppWeaponAtk) && candEnd.score > saveScore) {
          saveLine = cand;
          saveScore = candEnd.score;
        }
      }
      if (saveLine) {
        const defGap = Number.isFinite(saveScore) && Number.isFinite(actualEval.score)
          ? Math.max(1000, Math.round(saveScore - actualEval.score))
          : 1000;
        findings.push({
          turn,
          kind: "missed_defense",
          severity: SEVERITY.missed_defense,
          scoreGap: defGap,
          boardSummary: summarizeBoard(snap, turn),
          actualPlay: formatPlayList(actualPlays),
          bestPlay: formatPlayList(saveLine.plays),
          tip: buildDefensiveTip(saveLine.plays, avail),
        });
        continue;
      }
    }

    // 3) 严苛档重大伏笔：T>=4 极大模拟断层且 <=2 回合内输掉
    const lostSoon = result === "loss" && finalTurn >= turn && finalTurn - turn <= 2;
    if (turn >= 4 && lostSoon && bestSim && bestSim.score < LETHAL_SCORE) {
      const gap = bestSim.score - actualEval.score;
      const actualSig = formatPlayList(actualPlays);
      const bestSig = formatPlayList(bestSim.bestLine && bestSim.bestLine.plays);
      if (gap >= majorGap && actualSig !== bestSig) {
        findings.push({
          turn,
          kind: "major_throw",
          severity: SEVERITY.major_throw,
          scoreGap: gap,
          boardSummary: summarizeBoard(snap, turn),
          actualPlay: actualSig,
          bestPlay: bestSig,
          tip: `${avail}费优先走${bestSig}别贪错节奏`,
        });
      }
    }
  }

  if (!findings.length) return null;
  findings.sort(
    (a, b) => b.severity - a.severity || b.turn - a.turn || b.scoreGap - a.scoreGap
  );
  const top = findings[0];
  const createdAt = g.createdAt || new Date().toISOString();
  return {
    dedupeKey: computeDedupeKey({
      matchKey,
      mySlug,
      oppSlug,
      turn: top.turn,
      kind: top.kind,
    }),
    mySlug,
    oppSlug,
    oppCls,
    turn: top.turn,
    kind: top.kind,
    severity: top.severity,
    boardSummary: sanitizeBlunderText(top.boardSummary, MAX_BOARD_SUMMARY_CHARS, playerNames),
    actualPlay: sanitizeBlunderText(top.actualPlay, MAX_ACTUAL_PLAY_CHARS, playerNames),
    bestPlay: sanitizeBlunderText(top.bestPlay, MAX_BEST_PLAY_CHARS, playerNames),
    tip: sanitizeBlunderText(top.tip, MAX_TIP_CHARS, playerNames),
    createdAt,
  };
}

module.exports = {
  MAX_BOARD_SUMMARY_CHARS,
  MAX_ACTUAL_PLAY_CHARS,
  MAX_BEST_PLAY_CHARS,
  MAX_TIP_CHARS,
  SEVERITY,
  detectGameBlunder,
};
