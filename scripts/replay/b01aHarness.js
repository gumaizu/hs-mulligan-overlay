"use strict";

const { fs, path, mkEmitter, mkSpy } = require("./helpers");
const { createSceneSync } = require("../../src/main/logSyncGate");
const { setupParserEvents } = require("../../src/main/parserEvents");
const { createBlunderLoop } = require("../../src/main/blunderWiring");
const { MatchHistoryStore: JsonMatchHistory } = require("../../src/core/matchHistory");
const { MatchHistoryStore } = require("../../src/main/matchHistoryStore");
const { createMatchIdentity } = require("../../src/core/matchIdentity");

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

function mkSnap(turn, isArena = false) {
  return {
    active: true, phase: "IN_GAME", displayTurn: turn, isArena,
    boardSnapshot: {
      active: true, displayTurn: turn, isMyTurn: turn % 2 === 1,
      mana: { avail: 4, max: 4 },
      me: { hp: 20, armor: 0, minions: [], hand: [] },
      opp: { hp: 18, armor: 0, minions: [] },
    },
    opponent: {
      playedCards: [{ cardId: "O1", name: "血沼迅猛龙", cost: 2 }],
      prediction: { best: { archetype: "快攻猎" } },
      radar: { slug: "face-hunter", state: "locked" },
    },
  };
}

function createHarness(tmpDir, opts = {}) {
  const parser = Object.assign(mkEmitter(), {
    phase: opts.phase || "IDLE",
    entities: new Map([[1, { id: 1, cardId: "K1", zone: "HAND", controller: 1 }]]),
    localPlayerId: 1, displayTurn: 6, mainGameStarted: true,
    getState() { return { phase: this.phase, mulliganCards: [], discoverCards: [] }; },
    getTrackerInput() { return { phase: this.phase, friendlyClassZh: "法师", opponentClassZh: "猎人" }; },
    getBoardState() { return { active: this.phase === "IN_GAME" }; },
    reset() { this.phase = "IDLE"; this.resetCalls = (this.resetCalls || 0) + 1; },
  });
  const decksParser = mkEmitter();
  const spy = mkSpy();
  const dir = fs.mkdtempSync(path.join(tmpDir, "game-"));
  const matchHistory = opts.matchHistory || new JsonMatchHistory(path.join(dir, "history.json"));
  const reviewHistory = new MatchHistoryStore(path.join(dir, "review.jsonl"));
  let resolveCloud = null;
  const cloudClient = opts.cloudClient !== undefined ? opts.cloudClient : {
    configured: true,
    generatePostGameReview: () => new Promise((resolve) => {
      resolveCloud = () => resolve({
        ok: true, status: "ready",
        advice: { summary: "T5 失误", points: [{ turn: 5, verdict: "关键伏笔", reason: "漏解场", lesson: "先解场" }] },
      });
    }),
  };
  const state = {
    parser, decksParser, gameSeq: 0,
    matchIdentity: createMatchIdentity(),
    matchHistory, reviewHistory, cloudClient,
    configStore: { get: () => true, getAll: () => ({}) },
    windowManager: {
      setMatchActive: spy.fn("setMatchActive"),
      hideTrackers: spy.fn("hideTrackers"),
      showTrackers: spy.fn("showTrackers"),
      setTrackerSideVisible: spy.fn("setSide"),
      hideSlotStrip: spy.fn("hideSlotStrip"),
    },
    trackerEngine: { buildSnapshot: opts.buildSnapshot || (() => ({ opponent: { prediction: { status: "matched", best: { archetype: "快攻猎" } } } })) },
    coachController: { reset: spy.fn("coachReset"), finishGame: () => {}, onMulliganEnd: () => {}, onDiscoverEnd: () => {} },
    selectedDeckFull: { 卡组原型: "直伤法", 卡组原型英文: "burn-mage", 职业: "法师" },
    autoMatch: opts.autoMatch === undefined ? { userDeckName: "直伤法", archetypeEn: "burn-mage" } : opts.autoMatch,
    lastOppArchetype: "快攻猎",
    lastOppRadarSlug: "face-hunter",
    watcher: { isCatchup: false },
    loadingWatcher: { isCatchup: false },
  };
  const sceneSync = createSceneSync({
    onEnterGameplay: (info) => state.onSceneEnterGameplay(info),
    onLeaveGameplay: (info) => state.onSceneLeaveGameplay(info),
  });
  state.sceneSync = sceneSync;
  const loop = createBlunderLoop({ state, userDataDir: dir, smokeTest: false, log: () => {}, telemetry: { logBlunderEnd: () => {} } });
  state.blunderLoop = loop;
  setupParserEvents({
    state, applyDecksLogMatch: async () => {}, flushTrackerPush: spy.fn("flush"),
    scheduleTrackerPush: () => {}, recomputeMulliganAdvice: spy.fn("recompute"),
    syncSlotStrip: () => {}, pushPanelState: spy.fn("panel"),
    maybeApplyPowerFallback: async () => {}, buildTrackerState: () => ({}), buildTacticalState: () => ({}),
  });
  return { state, parser, sceneSync, loop, spy, matchHistory, reviewHistory, releaseCloud: () => resolveCloud && resolveCloud() };
}

function feedScene(sceneSync, prev, next, kind = "Loaded") {
  if (kind === "PreUnload") {
    sceneSync.feedLine(`D 12:00:00.000 LoadingScreen.OnScenePreUnload() - prevMode=${prev} nextMode=${next}`);
  } else {
    sceneSync.feedLine(`D 12:00:00.000 LoadingScreen.OnSceneLoaded() - prevMode=${prev} currMode=${next}`);
  }
}

function playTurns(loop, isArena) {
  loop.onTrackerSnapshot(mkSnap(5, isArena), { hasLethal: false, lethalSteps: [], playSuggestion: null });
  loop.onTrackerSnapshot(mkSnap(6, isArena), { hasLethal: false, lethalSteps: [], playSuggestion: null });
  loop.onCardPlayed({ name: "火球术", cardId: "CS2_029", turn: 5 });
}

module.exports = { createHarness, feedScene, mkSnap, playTurns, wait };
