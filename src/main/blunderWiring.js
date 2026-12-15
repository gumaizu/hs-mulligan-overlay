"use strict";

/**
 * 二期闭环主进程装配（零 Electron 依赖）：
 *   - 管理 BlunderSyncClient 持久化与启动/局末后台补传；
 *   - 缓冲当前对局逐回合快照与出牌记录，局末运行严苛档 detectGameBlunder；
 *   - 在一期对手雷达进入 likely/locked 时触发同对局拉取与 [turn-1, turn] 定点回流。
 */

const path = require("path");
const { detectGameBlunder } = require("../core/blunderDetector");
const { BlunderSyncClient } = require("../core/blunderSyncClient");
const { selectBlunderReminder } = require("../core/blunderAlert");
const { createCoachTelemetry } = require("./coachTelemetry");

function cloneSnap(snap) {
  if (!snap) return null;
  try {
    return JSON.parse(JSON.stringify(snap));
  } catch {
    return null;
  }
}

function createBlunderLoop({
  state,
  userDataDir,
  smokeTest = false,
  cloudFetch = null,
  resolveMetaMatch = null,
  flushTrackerPush = () => {},
  log = null,
  telemetry = null,
} = {}) {
  const emitLog = (msg) => {
    try {
      if (typeof log === "function") log(msg);
      else console.log(msg);
    } catch {
      // 诊断日志绝不阻塞主流程
    }
  };
  const cfg = state && state.configStore ? state.configStore.getAll() : {};
  let fallbackTelemetry = null;
  const resolveTelemetry = () => {
    if (telemetry && typeof telemetry.logBlunderEnd === "function") return telemetry;
    const ctrlTel = state && state.coachController && state.coachController.telemetry;
    if (ctrlTel && typeof ctrlTel.logBlunderEnd === "function") return ctrlTel;
    if (!fallbackTelemetry && !smokeTest && userDataDir) {
      fallbackTelemetry = createCoachTelemetry({ userDataDir });
    }
    return fallbackTelemetry;
  };
  const syncClient = new BlunderSyncClient({
    storageDir: path.join(userDataDir || ".", "blunder-store"),
    config: cfg,
    env: process.env,
    fetchImpl: cloudFetch || undefined,
  });

  if (!smokeTest) {
    syncClient.flushQueue().catch(() => {});
  }

  const turnRecords = new Map();
  const matchupCache = new Map();
  const fetchedKeys = new Set();
  let lastOppSlug = "unknown";

  function resolveMySlug() {
    const meta = typeof resolveMetaMatch === "function" ? resolveMetaMatch() : null;
    if (meta && meta.slug) return meta.slug;
    const deck = state && state.selectedDeckFull;
    if (deck && deck["卡组原型英文"]) return String(deck["卡组原型英文"]);
    if (state && state.autoMatch && state.autoMatch.archetypeEn) {
      return String(state.autoMatch.archetypeEn);
    }
    return "unknown";
  }

  function resetGame() {
    turnRecords.clear();
    fetchedKeys.clear();
    lastOppSlug = "unknown";
  }

  function onCardPlayed(play) {
    if (!play || play.isCoinCard || !play.name) return;
    const turn = Math.max(1, Number(play.turn) || 1);
    let rec = turnRecords.get(turn);
    if (!rec) {
      rec = { turn, boardSnapshot: null, endBoardSnapshot: null, tactical: null, actualPlays: [] };
      turnRecords.set(turn, rec);
    }
    rec.actualPlays.push({
      entityId: String(play.entityId || ""),
      cardId: String(play.cardId || ""),
      name: String(play.name || ""),
      cost: play.cost != null ? Number(play.cost) : null,
    });
  }

  function onTrackerSnapshot(snapshot, tactical) {
    if (!snapshot || !snapshot.active || snapshot.phase !== "IN_GAME") return;
    const turn = Math.max(1, Number(snapshot.displayTurn) || 1);
    const radar = snapshot.opponent && snapshot.opponent.radar;
    if (radar && radar.slug) lastOppSlug = radar.slug;

    const bs = snapshot.boardSnapshot;
    if (!bs) return;
    let rec = turnRecords.get(turn);
    if (!rec) {
      rec = { turn, boardSnapshot: null, endBoardSnapshot: null, tactical: null, actualPlays: [] };
      turnRecords.set(turn, rec);
    }
    if (bs.isMyTurn) {
      if (!rec.boardSnapshot) rec.boardSnapshot = cloneSnap(bs);
      if (tactical && (!rec.tactical || tactical.hasLethal)) {
        rec.tactical = {
          hasLethal: Boolean(tactical.hasLethal),
          lethalSteps: Array.isArray(tactical.lethalSteps) ? [...tactical.lethalSteps] : [],
          playSuggestion: tactical.playSuggestion || null,
        };
      }
      rec.endBoardSnapshot = cloneSnap(bs);
    } else if (rec.boardSnapshot) {
      rec.endBoardSnapshot = cloneSnap(bs);
    }
  }

  function resolveBlunderReminder(snapshot, radar) {
    if (!radar || (radar.state !== "likely" && radar.state !== "locked") || !radar.slug) {
      return null;
    }
    const mySlug = resolveMySlug();
    const oppSlug = radar.slug;
    lastOppSlug = oppSlug;
    const key = `${mySlug}|${oppSlug}`;

    if (!fetchedKeys.has(key)) {
      fetchedKeys.add(key);
      const local = syncClient.getLocalMatchupBlunders(mySlug, oppSlug);
      matchupCache.set(key, local);
      if (!smokeTest) {
        syncClient
          .fetchMatchupBlunders(mySlug, oppSlug)
          .then((list) => {
            matchupCache.set(key, list);
            if (list.length > local.length) flushTrackerPush();
          })
          .catch(() => {});
      }
    }

    return selectBlunderReminder({
      blunders: matchupCache.get(key) || [],
      currentTurn: Number(snapshot && snapshot.displayTurn) || 0,
      mySlug,
      oppSlug,
      radarState: radar.state,
    });
  }

  function onGameEnd(payload) {
    const isCatchup = Boolean(state && state.watcher && state.watcher.isCatchup);
    const result = payload && payload.result ? String(payload.result) : "unknown";
    const turns = Number(payload && payload.turns) || 0;
    const mySlug = resolveMySlug();
    const oppSlug = (state && state.lastOppRadarSlug) || lastOppSlug || "unknown";
    let status = "";
    if (smokeTest) status = "skip:smoke_test";
    else if (isCatchup) status = "skip:catchup";
    else if (!payload || payload.ignoredMode) status = "skip:ignored_mode";
    else if (result !== "win" && result !== "loss" && result !== "tie") status = "skip:invalid_result";
    else if (turnRecords.size === 0) status = "skip:no_turn_records";

    if (!status) {
      try {
        const blunder = detectGameBlunder(
          {
            matchKey: payload.fingerprint || "",
            mySlug,
            oppSlug,
            oppCls: payload.oppClassZh || "",
            result,
            finalTurn: turns,
            turns: [...turnRecords.values()],
            createdAt: new Date(payload.gameEndTs || Date.now()).toISOString(),
          },
          { cardTextIndex: (state && state.cardTextIndex) || null }
        );
        if (blunder) {
          status = `hit:${blunder.kind}@T${blunder.turn}`;
          syncClient.recordAndSync(blunder).catch(() => {});
        } else {
          status = result === "win" ? "skip:win_no_blunder" : "skip:no_strict_blunder";
        }
      } catch {
        status = "skip:error";
      }
    }
    emitLog(
      `[blunder] end result=${result} turns=${turns} buf=${turnRecords.size} matchup=${mySlug}->${oppSlug} status=${status}`
    );
    try {
      const tel = resolveTelemetry();
      if (tel && typeof tel.logBlunderEnd === "function") {
        tel.logBlunderEnd({
          result,
          turns,
          buf: turnRecords.size,
          mySlug,
          oppSlug,
          status,
        });
      }
    } catch {
      // 遥测失败绝不阻塞主流程
    }
    resetGame();
  }

  return {
    syncClient,
    onCardPlayed,
    onTrackerSnapshot,
    resolveBlunderReminder,
    onGameEnd,
    onGameCreate: resetGame,
  };
}

module.exports = { createBlunderLoop };
