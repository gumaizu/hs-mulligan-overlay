"use strict";

/** 二期闭环主进程装配（零 Electron 依赖）。 */
const path = require("path");
const { detectGameBlunder } = require("../core/blunderDetector");
const { BlunderSyncClient } = require("../core/blunderSyncClient");
const { selectBlunderReminder } = require("../core/blunderAlert");
const { createCoachTelemetry } = require("./coachTelemetry");
const { ARENA_DECK, resolveIsArena, recordGameStart, recordGameReview } = require("./historyRecorder");
const { deepIsolateFrozen, isEffectiveArenaMatch } = require("../core/matchIdentity");
const { createHindsightCollector, runPostGameHindsightReview } = require("../core/postGameHindsightReview");

function cloneSnap(snap) {
  if (!snap) return null;
  try {
    return JSON.parse(JSON.stringify(snap));
  } catch {
    return null;
  }
}

function buildLocalIssues(blunder, turnRecords) {
  if (!blunder) return [];
  const board = turnRecords.get(blunder.turn)?.boardSnapshot;
  const mn = board?.mana || board?.me?.mana;
  const issue = {
    type: blunder.kind,
    turn: blunder.turn,
    actualPlay: blunder.actualPlay || "",
    bestPlay: blunder.bestPlay || "",
    tip: blunder.tip || "",
    detail: `${blunder.actualPlay || ""} → ${blunder.bestPlay || ""}${blunder.tip ? "；" + blunder.tip : ""}`,
  };
  if (mn && (Number.isFinite(Number(mn.avail)) || Number.isFinite(Number(mn.max)))) {
    issue.mana = { avail: Number(mn.avail) || 0, max: Number(mn.max) || 0 };
  }
  return [issue];
}

function emergencyReview(game, reason, err) {
  const rz = game.result === "loss" ? "负" : game.result === "win" ? "胜" : game.result === "tie" ? "平" : "未知";
  const msg = String((err && err.message) || err || "").slice(0, 40);
  const ft = Number(game.finalTurn) || 0;
  return {
    ok: false, source: "local", status: "error", gameKey: game.key, result: game.result, finalTurn: ft,
    turningPoints: game.turns || [], localIssues: game.localIssues || [], oppLethalTrace: game.oppLethalTrace || [],
    review: null, ts: Date.now(), oppArchetype: game.oppArchetype || "", reviewReason: reason || "",
    card:
      `赛后复盘（${rz}·T${ft}·本地保底）\n` +
      `本局定位：${rz} · T${ft}${game.oppArchetype ? " · 敌方 " + game.oppArchetype : ""}\n` +
      `核心问题：${msg ? "复盘流程异常：" + msg : "本局未记录到可分析的回合数据"}\n` +
      `改进建议：请结合回放复盘关键回合的出牌与留牌顺序`,
  };
}

function createBlunderLoop({
  state, userDataDir, smokeTest = false, badCasesDir = null, cloudFetch = null,
  resolveMetaMatch = null, flushTrackerPush = () => {}, pushPanelState = null, log = null, telemetry = null,
} = {}) {
  const emitLog = (msg) => {
    try { if (typeof log === "function") log(msg); else console.log(msg); } catch {}
  };
  const cfg = state?.configStore ? state.configStore.getAll() : {};
  let fallbackTelemetry = null;
  const resolveTelemetry = () => {
    if (telemetry && typeof telemetry.logBlunderEnd === "function") return telemetry;
    const ctrlTel = state?.coachController?.telemetry;
    if (ctrlTel && typeof ctrlTel.logBlunderEnd === "function") return ctrlTel;
    if (!fallbackTelemetry && !smokeTest && userDataDir) fallbackTelemetry = createCoachTelemetry({ userDataDir });
    return fallbackTelemetry;
  };
  const syncClient = new BlunderSyncClient({
    storageDir: path.join(userDataDir || ".", "blunder-store"),
    config: cfg, env: process.env, fetchImpl: cloudFetch || undefined,
  });
  if (!smokeTest) syncClient.flushQueue().catch(() => {});

  const turnRecords = new Map();
  const matchupCache = new Map();
  const fetchedKeys = new Set();
  const reviewedKeys = new Set();
  const hindsight = createHindsightCollector();
  let lastOppSlug = "unknown";
  let arenaAtPlay;
  const gameArena = (event) => event?.isArena ?? arenaAtPlay;
  const inArena = (event) => resolveIsArena(state, gameArena(event));

  function resolveMySlug(isArena = inArena()) {
    if (isArena) return ARENA_DECK.mySlug;
    const meta = typeof resolveMetaMatch === "function" ? resolveMetaMatch() : null;
    if (meta && meta.slug) return meta.slug;
    return String(state?.selectedDeckFull?.["卡组原型英文"] || state?.autoMatch?.archetypeEn || "unknown");
  }

  function resetGame() {
    turnRecords.clear();
    fetchedKeys.clear();
    lastOppSlug = "unknown";
    arenaAtPlay = undefined;
    hindsight.reset();
  }

  function pushReviewState() {
    try {
      if (typeof pushPanelState === "function") pushPanelState();
      else if (state && typeof state.pushPanelState === "function") state.pushPanelState();
    } catch {}
    try { if (typeof flushTrackerPush === "function") flushTrackerPush(); } catch {}
  }

  function onGameCreate() {
    resetGame();
    if (state && state.lastPostGameReview) {
      state.lastPostGameReview = null;
      pushReviewState();
    }
  }

  function onSceneLeave(opts = {}) {
    if (opts && opts.deferCleanup === true) return;
    resetGame();
  }

  function onCardPlayed(play) {
    if (play) { try { hindsight.recordPlay(play); } catch {} }
    if (!play || !(play.name || play.cardId || play.isCoinCard)) return;
    const turn = Math.max(1, Number(play.turn) || 1);
    let rec = turnRecords.get(turn);
    if (!rec) {
      rec = { turn, boardSnapshot: null, endBoardSnapshot: null, tactical: null, actualPlays: [] };
      turnRecords.set(turn, rec);
    }
    rec.actualPlays.push({
      entityId: String(play.entityId || ""),
      cardId: String(play.cardId || ""),
      name: String(play.name || (play.isCoinCard ? "幸运币" : "")),
      isCoinCard: Boolean(play.isCoinCard),
      cost: play.cost != null ? Number(play.cost) : null,
    });
  }

  function onTrackerSnapshot(snapshot, tactical) {
    try { hindsight.recordSnapshot(snapshot, tactical); } catch {}
    if (!snapshot || !snapshot.active || snapshot.phase !== "IN_GAME") return;
    const turn = Math.max(1, Number(snapshot.boardSnapshot?.displayTurn || snapshot.displayTurn) || 1);
    const effectiveArena = isEffectiveArenaMatch(state, snapshot.isArena);
    if (arenaAtPlay !== true) {
      if (effectiveArena === true) arenaAtPlay = true;
      else if (arenaAtPlay === undefined) arenaAtPlay = effectiveArena;
    }
    if (arenaAtPlay === true || effectiveArena === true) {
      lastOppSlug = "unknown";
    } else if (effectiveArena === false || (effectiveArena === null && !state?.sceneSync)) {
      lastOppSlug = snapshot.opponent?.radar?.slug || lastOppSlug;
    }
    const bs = snapshot.boardSnapshot;
    if (!bs || !bs.isMyTurn) return;
    let rec = turnRecords.get(turn);
    if (!rec) {
      rec = { turn, boardSnapshot: null, endBoardSnapshot: null, tactical: null, actualPlays: [] };
      turnRecords.set(turn, rec);
    }
    if (!rec.boardSnapshot) rec.boardSnapshot = cloneSnap(bs);
    if (tactical && (!rec.tactical || tactical.hasLethal)) {
      rec.tactical = {
        hasLethal: Boolean(tactical.hasLethal),
        lethalSteps: Array.isArray(tactical.lethalSteps) ? [...tactical.lethalSteps] : [],
        playSuggestion: cloneSnap(tactical.playSuggestion),
      };
    }
    rec.endBoardSnapshot = cloneSnap(bs);
  }

  function resolveBlunderReminder(snapshot, radar) {
    if (inArena(snapshot)) return null;
    if (!radar || (radar.state !== "likely" && radar.state !== "locked") || !radar.slug) return null;
    const mySlug = resolveMySlug(false);
    const oppSlug = radar.slug;
    lastOppSlug = oppSlug;
    const key = `${mySlug}|${oppSlug}`;
    if (!fetchedKeys.has(key)) {
      fetchedKeys.add(key);
      const local = syncClient.getLocalMatchupBlunders(mySlug, oppSlug);
      matchupCache.set(key, local);
      if (!smokeTest) {
        syncClient.fetchMatchupBlunders(mySlug, oppSlug).then((list) => {
          matchupCache.set(key, list);
          if (list.length > local.length) flushTrackerPush();
        }).catch(() => {});
      }
    }
    return selectBlunderReminder({
      blunders: matchupCache.get(key) || [],
      currentTurn: Number(snapshot?.displayTurn) || 0,
      mySlug, oppSlug, radarState: radar.state,
    });
  }

  function onGameEnd(payload, settlement = null) {
    try {
      const isCatchup = Boolean(state?.watcher?.isCatchup);
      const rawResult = settlement?.result || (payload?.result ? String(payload.result).toLowerCase() : "unknown");
      const result = rawResult === "concede" || rawResult === "conceded" ? "loss" : rawResult;
      const turns = Number(settlement ? settlement.turns : payload?.turns) || 0;
      const isArenaVal = settlement ? settlement.isArena : inArena(payload);
      const isArena = isArenaVal === true;
      const mySlug = settlement && (settlement.matchId > 0 || isArena) ? settlement.mySlug : resolveMySlug(isArena);
      const oppSlug = settlement
        ? settlement.oppSlug
        : isArena || (isArenaVal === null && state?.sceneSync)
          ? "unknown"
          : state?.lastOppRadarSlug || lastOppSlug || "unknown";
      const lossReview = result === "loss" && turns >= 5;
      let status = "";
      if (smokeTest) status = "skip:smoke_test";
      else if (isCatchup) status = "skip:catchup";
      else if (!payload || payload.ignoredMode) status = "skip:ignored_mode";
      else if (result !== "win" && result !== "loss" && result !== "tie") status = "skip:invalid_result";
      else if (turnRecords.size === 0 && !lossReview) status = "skip:no_turn_records";

      let blunder = null;
      if (!status) {
        try {
          blunder = detectGameBlunder({
            matchKey: settlement?.fingerprint || payload.fingerprint || "",
            mySlug, oppSlug, oppCls: settlement?.oppClassZh || payload.oppClassZh || "",
            result, finalTurn: turns, turns: [...turnRecords.values()],
            createdAt: new Date(settlement?.gameEndTs || payload.gameEndTs || Date.now()).toISOString(),
          }, { cardTextIndex: state?.cardTextIndex || null });
          if (blunder) {
            status = `hit:${blunder.kind}@T${blunder.turn}`;
            if (isArenaVal === false || (isArenaVal === null && !state?.sceneSync)) {
              syncClient.recordAndSync(blunder).catch(() => {});
            }
          } else if (lossReview) status = "review:loss_postgame_review";
          else status = result === "win" ? "skip:win_no_blunder" : "skip:no_strict_blunder";
        } catch {
          status = "skip:error";
        }
      }
      emitLog(`[blunder] end result=${result} turns=${turns} buf=${turnRecords.size} matchup=${mySlug}->${oppSlug} status=${status}`);
      try {
        const tel = resolveTelemetry();
        if (tel?.logBlunderEnd) tel.logBlunderEnd({ result, turns, buf: turnRecords.size, mySlug, oppSlug, status });
      } catch {}

      const validOutcome = !smokeTest && !isCatchup && payload && !payload.ignoredMode && (result === "win" || result === "loss" || result === "tie");
      if (validOutcome) {
        try {
          const lastTurn = turnRecords.size ? Math.max(...turnRecords.keys()) : 0;
          recordGameStart({ state, payload, result, turns, mySlug, oppSlug, status, lastTurn, isArena: isArenaVal, settlement });
        } catch {}
      }
      const reviewReason = blunder ? "strict_blunder" : lossReview ? "loss_postgame_review" : "";
      const hasValidFp = !settlement || (typeof settlement.fingerprint === "string" && settlement.fingerprint.length > 0);
      if (hasValidFp && validOutcome && (result !== "loss" || Boolean(blunder) || lossReview)) {
        try {
          const buildPayload = settlement ? { ...payload, fingerprint: settlement.fingerprint } : payload;
          const game = hindsight.buildGame(buildPayload, {
            isArena: settlement ? settlement.isArena : gameArena(payload),
            myDeckName: settlement
              ? settlement.myDeckName
              : isArena ? ARENA_DECK.myName : state?.selectedDeckFull?.["卡组原型"] || state?.autoMatch?.userDeckName || "",
            oppArchetype: settlement ? settlement.oppArchetype : isArena ? "" : state?.lastOppArchetype || undefined,
            localIssues: buildLocalIssues(blunder, turnRecords),
          });
          if (!game.turns.length && lossReview) {
            game.turns = [{ turn: Math.max(1, turns), myHp: 0, oppHp: 0, myAtk: 0, oppAtk: 0, myHand: [], myPlays: [], oppPlays: [] }];
          }
          if (game.turns.length) {
            const frozenGame = deepIsolateFrozen(game, { strict: true });
            if (state) state.lastHindsightGame = game;
            const cloud = state?.cloudClient;
            const seqAtEnd = state ? state.gameSeq : undefined;
            const settlementId = settlement ? settlement.settlementId : null;
            const stillValid = () => {
              if (!state) return false;
              if (settlementId && settlementId.matchId > 0 && state.matchIdentity?.isReviewStillValid) {
                return state.matchIdentity.isReviewStillValid(settlementId);
              }
              return seqAtEnd === undefined || state.gameSeq === seqAtEnd;
            };
            const finishReview = (rv) => {
              state.lastPostGameReview = rv;
              try {
                recordGameReview({ state, rv, game: frozenGame, payload, mySlug, oppSlug, isArena: isArenaVal, settlement });
              } catch {}
              pushReviewState();
              emitLog(`[hindsight] result=${rv.result} source=${rv.source} status=${rv.status} reason=${reviewReason || "none"} points=${(rv.turningPoints || []).length}`);
            };
            runPostGameHindsightReview({ game: frozenGame, cloudClient: cloud || null, seenKeys: reviewedKeys, badCasesDir })
              .then((review) => {
                if (!stillValid() || review.status === "already_reviewed") return;
                let finalReview = review;
                const hasContent = Boolean(finalReview.card) || Boolean(finalReview.review && (finalReview.review.summary || (Array.isArray(finalReview.review.points) && finalReview.review.points.length)));
                if (!hasContent) finalReview = emergencyReview(frozenGame, reviewReason, null);
                finalReview.ts = Date.now();
                finalReview.oppArchetype = frozenGame?.oppArchetype || "";
                finalReview.reviewReason = reviewReason;
                finishReview(finalReview);
              })
              .catch((err) => {
                if (!stillValid()) return;
                finishReview(emergencyReview(frozenGame, reviewReason, err));
              });
          }
        } catch {}
      }
    } finally {
      resetGame();
    }
  }

  return { syncClient, onCardPlayed, onTrackerSnapshot, resolveBlunderReminder, onGameEnd, onGameCreate, onSceneLeave };
}

module.exports = { createBlunderLoop };
