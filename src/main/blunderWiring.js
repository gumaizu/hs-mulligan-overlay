"use strict";

/** 二期闭环主进程装配（零 Electron 依赖）。 */

const path = require("path");
const { detectGameBlunder } = require("../core/blunderDetector");
const { BlunderSyncClient } = require("../core/blunderSyncClient");
const { selectBlunderReminder } = require("../core/blunderAlert");
const { createCoachTelemetry } = require("./coachTelemetry");
const {
  createHindsightCollector,
  runPostGameHindsightReview,
} = require("../core/postGameHindsightReview");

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
  pushPanelState = null,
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
  const reviewedKeys = new Set();
  const hindsight = createHindsightCollector();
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
    hindsight.reset();
  }

  // 云端复盘晚于结算帧：写入 state 后补推面板与记牌态。
  function pushReviewState(showWindow = false) {
    if (showWindow && state && state.windowManager) {
      try {
        if (typeof state.windowManager.showTrackers === "function") {
          state.windowManager.showTrackers({ inactive: true });
        }
        if (typeof state.windowManager.setTrackerSideVisible === "function") {
          state.windowManager.setTrackerSideVisible("player", true);
        }
      } catch {
        // 窗口显隐失败绝不能影响复盘推送
      }
    }
    try {
      if (typeof pushPanelState === "function") pushPanelState();
      else if (state && typeof state.pushPanelState === "function") state.pushPanelState();
    } catch {
      // 补推失败绝不能影响局末收尾
    }
    try {
      if (typeof flushTrackerPush === "function") flushTrackerPush();
    } catch {
      // ignore
    }
  }

  // 新对局开始：上一局的复盘卡片不得残留在起手留牌阶段，清空后同步推送。
  function onGameCreate() {
    resetGame();
    if (state && state.lastPostGameReview) {
      state.lastPostGameReview = null;
      pushReviewState(false);
    }
  }

  // 离开对局回到大厅/收藏：只清采集器，保留已生成的赛后复盘卡片直至玩家手动关闭或下一局开始。
  function onSceneLeave() {
    resetGame();
  }

  // 圣光罗盘：复盘写入后同步落盘并通知主客户端刷新列表、自动选中最新一局。
  function saveReview(rv, game, payload) {
    try {
      const st = state && state.reviewHistory;
      if (!st || typeof st.add !== "function") return;
      const s = state || {}, mySlug = resolveMySlug(), oppSlug = s.lastOppRadarSlug || lastOppSlug || "unknown", deck = s.selectedDeckFull;
      const entry = st.add({
        id: String(rv.gameKey || (game && game.key) || (rv.ts ? `ts:${rv.ts}` : "")).trim(),
        endedAt: new Date(Number(payload && payload.gameEndTs) || rv.ts || Date.now()).toISOString(),
        result: rv.result || (game && game.result) || "unknown",
        turns: Number((game && game.finalTurn) || rv.finalTurn) || 0,
        mySlug, myName: (deck && (deck["卡组原型"] || deck["卡组名称"])) || (s.autoMatch && (s.autoMatch.userDeckName || s.autoMatch.archetype)) || mySlug,
        oppSlug, oppName: s.lastOppArchetype || rv.oppArchetype || (game && game.oppArchetype) || oppSlug,
        status: rv.status || "", reviewReason: rv.reviewReason || "", review: rv,
      });
      if (entry && s.hub && typeof s.hub.onReviewSaved === "function") s.hub.onReviewSaved(entry);
    } catch {
      // ignore
    }
  }

  function emergencyReview(game, reason, err) {
    const rz = game.result === "loss" ? "负" : game.result === "win" ? "胜" : game.result === "tie" ? "平" : "未知";
    const msg = String((err && err.message) || err || "").slice(0, 40);
    const ft = Number(game.finalTurn) || 0;
    return {
      ok: false,
      source: "local",
      status: "error",
      gameKey: game.key,
      result: game.result,
      finalTurn: ft,
      turningPoints: game.turns || [],
      localIssues: game.localIssues || [],
      review: null,
      card:
        `赛后复盘（${rz}·T${ft}·本地保底）\n` +
        `本局定位：${rz} · T${ft}${game.oppArchetype ? " · 敌方 " + game.oppArchetype : ""}\n` +
        `核心问题：${msg ? "复盘流程异常：" + msg : "本局未记录到可分析的回合数据"}\n` +
        `改进建议：请结合回放复盘关键回合的出牌与留牌顺序`,
      ts: Date.now(),
      oppArchetype: game.oppArchetype || "",
      reviewReason: reason || "",
    };
  }

  function onCardPlayed(play) {
    if (play) {
      try {
        hindsight.recordPlay(play);
      } catch {
        // ignore
      }
    }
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
    try {
      hindsight.recordSnapshot(snapshot);
    } catch {
      // ignore
    }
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
    const rawResult = payload && payload.result ? String(payload.result).toLowerCase() : "unknown";
    // CONCEDE/CONCEDED 别名兜底为 loss。
    const result = rawResult === "concede" || rawResult === "conceded" ? "loss" : rawResult;
    const turns = Number(payload && payload.turns) || 0;
    const mySlug = resolveMySlug();
    const oppSlug = (state && state.lastOppRadarSlug) || lastOppSlug || "unknown";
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
        blunder = detectGameBlunder(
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
        } else if (lossReview) {
          status = "review:loss_postgame_review";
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
    // 赛后复盘：每局最多 1 次云端请求，失败降级本地。
    const reviewReason = blunder ? "strict_blunder" : lossReview ? "loss_postgame_review" : "";
    if (
      !smokeTest &&
      !isCatchup &&
      payload &&
      !payload.ignoredMode &&
      (result === "win" || result === "loss" || result === "tie") &&
      (result !== "loss" || Boolean(blunder) || lossReview)
    ) {
      try {
        const game = hindsight.buildGame(payload, {
          myDeckName:
            (state && state.selectedDeckFull && state.selectedDeckFull["卡组原型"]) ||
            (state && state.autoMatch && state.autoMatch.userDeckName) ||
            "",
          oppArchetype: (state && state.lastOppArchetype) || "",
          localIssues: blunder
            ? [
                {
                  type: blunder.kind,
                  turn: blunder.turn,
                  detail: `${blunder.actualPlay || ""} → ${blunder.bestPlay || ""}${blunder.tip ? "；" + blunder.tip : ""}`,
                },
              ]
            : [],
        });
        if (!game.turns.length && lossReview) {
          // 无快照也给满 5 回合败局保底复盘。
          game.turns = [{ turn: Math.max(1, turns), myHp: 0, oppHp: 0, myAtk: 0, oppAtk: 0, myHand: [], myPlays: [], oppPlays: [] }];
        }
        if (game.turns.length) {
          if (state) state.lastHindsightGame = game;
          const cloud = state && state.cloudClient;
          const seqAtEnd = state ? state.gameSeq : undefined;
          runPostGameHindsightReview({ game, cloudClient: cloud || null, seenKeys: reviewedKeys })
            .then((review) => {
              if (!state) return;
              if (review.status === "already_reviewed") return;
              // 已开新局则旧局复盘作废。
              if (seqAtEnd !== undefined && state.gameSeq !== seqAtEnd) return;
              let finalReview = review;
              const hasContent =
                Boolean(finalReview.card) ||
                Boolean(
                  finalReview.review &&
                    (finalReview.review.summary ||
                      (Array.isArray(finalReview.review.points) && finalReview.review.points.length))
                );
              if (!hasContent) finalReview = emergencyReview(game, reviewReason, null);
              finalReview.ts = Date.now();
              finalReview.oppArchetype = (game && game.oppArchetype) || "";
              finalReview.reviewReason = reviewReason;
              state.lastPostGameReview = finalReview;
              saveReview(finalReview, game, payload);
              pushReviewState(true);
              emitLog(
                `[hindsight] result=${finalReview.result} source=${finalReview.source} status=${finalReview.status} reason=${reviewReason || "none"} points=${(finalReview.turningPoints || []).length}`
              );
            })
            .catch((err) => {
              if (!state) return;
              if (seqAtEnd !== undefined && state.gameSeq !== seqAtEnd) return;
              const fb = emergencyReview(game, reviewReason, err);
              state.lastPostGameReview = fb;
              saveReview(fb, game, payload);
              pushReviewState(true);
              emitLog(
                `[hindsight] result=${fb.result} source=${fb.source} status=${fb.status} reason=${reviewReason || "none"} points=${(fb.turningPoints || []).length}`
              );
            });
        }
      } catch {
        // 复盘失败绝不能影响局末收尾
      }
    }
    resetGame();
  }

  return {
    syncClient,
    onCardPlayed,
    onTrackerSnapshot,
    resolveBlunderReminder,
    onGameEnd,
    onGameCreate,
    onSceneLeave,
  };
}

module.exports = { createBlunderLoop };
