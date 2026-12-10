"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  app,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  shell,
  Tray,
} = require("electron");

const { SITE_ORIGIN, CLASS_COLORS } = require("../core/constants");
const { inspectLogConfig, ensurePowerLogConfig } = require("../core/logConfig");
const { locateLogsDir } = require("../core/logLocator");
const { PowerLogWatcher } = require("../core/logWatcher");
const { PowerLogParser } = require("../core/powerParser");
const { DataClient } = require("../core/dataClient");
const { defaultCandidateDirs: defaultLocalDataDirs } = require("../core/localDataSource");
const { loadCardTextIndex } = require("../core/cardTextIndex");
const {
  DecksLogParser,
  matchDeckByCode,
  matchDeckByClassAndHand,
} = require("../core/deckDetector");
const { TrackerEngine } = require("../core/trackerEngine");
const { MatchHistoryStore } = require("../core/matchHistory");
const { DeviationTracker } = require("../core/deviationTracker");
const { PostgameReviewTracker } = require("../core/postgameReview");
const { evaluateBoard } = require("../core/tacticalEngine");
const { derivePosture, buildKeyTurnWarning, attachPosture } = require("../core/tacticalPosture");
const { evaluateMulligan, getDeckOverviewTips } = require("../core/matcher");
const {
  layoutFor,
  computeStripFrame,
  clampFrameToBounds,
  COMPACT_STRIP_HEIGHT,
} = require("../core/choiceSlots");
const { buildStripData } = require("../core/slotAdvisor");
const { ConfigStore } = require("./configStore");
const { WindowManager } = require("./windowManager");
const { OllamaClient } = require("./ollamaClient");
const { CoachController } = require("./coachController");

// D43：托盘 / 窗口 / 桌面快捷方式共用一套图标资产（纯 Node 生成，零网络请求）。
// 旧的 16x16 data URL 在部分 Windows 托盘上会渲染成空白，换成 256x256 实体文件。
const ICON_PATH = path.join(__dirname, "../../assets/icon.png");
const ICON_ICO_PATH = path.join(__dirname, "../../assets/icon.ico");

function parseCliArgs(argv) {
  const args = argv.slice(1);
  let smokeTest = process.env.HS_SMOKE_TEST === "1";
  let watchFile = null;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--smoke-test") {
      smokeTest = true;
    } else if (a === "--watch-file" && args[i + 1]) {
      watchFile = path.resolve(args[i + 1]);
      i += 1;
    }
  }
  return { smokeTest, watchFile };
}

const CLI = parseCliArgs(process.argv);

// Isolate userData directory in smoke test so user's real config/cache is untouched
let smokeTempDir = null;
if (CLI.smokeTest) {
  smokeTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-overlay-smoke-"));
  app.setPath("userData", path.join(smokeTempDir, "userData"));
}

const state = {
  configStore: null,
  windowManager: null,
  dataClient: null,
  parser: new PowerLogParser(),
  decksParser: new DecksLogParser(),
  trackerEngine: new TrackerEngine({ origin: SITE_ORIGIN }),
  watcher: null,
  decksWatcher: null,
  tray: null,
  hotkeyRegistered: false,
  trackerHotkeyRegistered: false,
  logConfigPath: undefined, // default real path unless overridden in smoke test
  logConfigStatus: null,
  logsLocator: null,
  watcherStatus: { status: "init", logsDir: null, filePath: null },
  decksWatcherStatus: { status: "init", logsDir: null, filePath: null },
  selectedDeckFull: null,
  dataStatus: { loading: true, error: null, syncedAt: null, deckCount: 0, cardIndexSize: 0 },
  mulliganAdvice: null,
  deckOverview: null,
  manualDeckOverrideInGame: false,
  autoMatch: null,
  recentDecksLogMatch: null,
  pendingDecksLogPayload: null,
  matchHistory: null,
  deviationTracker: null,
  postgameTracker: null,
  ollamaClient: null,
  coachController: null,
  lastOppArchetype: null,
  gameSeq: 0,
  _trackerPushTimer: null,
  _refreshTrayMenu: null,
  hotkeyRegistered: false,
  trackerHotkeyRegistered: false,
  aiCoachHotkeyRegistered: false,
  // 贴牌条：上一帧的签名，用来避免每来一次 state 就重设窗口（会闪）。
  slotStripKey: null,
  // 当前贴在卡上的是哪一类（mulligan / discover），null = 没贴。
  // 主面板靠它判断「卡片数据是否已经在牌上」，从而避免重复渲染。
  slotStripKind: null,
};

function summarizeDeckList() {
  return (state.dataClient ? state.dataClient.decks : []).map((d) => ({
    code: d["卡组代码"] || "",
    classZh: d["职业"] || "",
    classEn: d["职业英文"] || "",
    archetype: d["卡组原型"] || "",
    archetypeEn: d["卡组原型英文"] || "",
    partition: d["分区"] || "主流",
    games: Number(d["总场次"] || 0),
    winrate: d["总胜率(%)"] != null ? Number(d["总胜率(%)"]) : null,
  }));
}

function buildRendererState() {
  const cfg = state.configStore ? state.configStore.getAll() : {};
  const game = state.parser.getState();
  const deck = state.selectedDeckFull;

  return {
    mode: state.windowManager ? state.windowManager.getMode() : "mini",
    pinned: Boolean(cfg.pinned),
    hotkey: cfg.hotkey || "Alt+M",
    hotkeyRegistered: state.hotkeyRegistered,
    classColors: CLASS_COLORS,
    siteOrigin: SITE_ORIGIN,
    selectedDeckCode: cfg.selectedDeckCode || (deck ? deck["卡组代码"] : ""),
    selectedDeckMeta: deck
      ? {
          code: deck["卡组代码"] || "",
          classZh: deck["职业"] || "",
          classEn: deck["职业英文"] || "",
          archetype: deck["卡组原型"] || "",
          archetypeEn: deck["卡组原型英文"] || "",
          games: Number(deck["总场次"] || 0),
          winrate: deck["总胜率(%)"] != null ? Number(deck["总胜率(%)"]) : null,
        }
      : null,
    decks: summarizeDeckList(),
    dataStatus: state.dataStatus,
    logConfig: state.logConfigStatus,
    watcherStatus: state.watcherStatus,
    decksWatcherStatus: state.decksWatcherStatus,
    autoMatch: state.autoMatch,
    manualLocked: state.manualDeckOverrideInGame,
    game,
    mulliganAdvice: state.mulliganAdvice,
    deckOverview: state.deckOverview,
    matchStats: state.matchHistory ? state.matchHistory.getStats() : null,
    tactical: buildTacticalState(),
    aiCoach: state.coachController ? state.coachController.getState() : null,
    // 贴牌条是否正在卡上显示：面板据此避免把同一批卡片再渲染一遍（只有 mulligan 有重复）。
    slotStrip: {
      enabled: Boolean(cfg.slotStripEnabled),
      showing: state.slotStripKey !== null,
      kind: state.slotStripKind || null,
    },
  };
}

function buildTacticalState() {
  const board = state.parser.getBoardState();
  return evaluateBoard(board, {
    cardIdIndex: state.dataClient ? state.dataClient.cardIdIndex : null,
  });
}

/**
 * D45 战术定调：把本地四态挂到 tactical 上给横幅用，同时把「防关键回合」并进 warnings。
 * 只读快照，不写任何状态；异常一律吞掉，绝不阻塞 100ms 推送。
 */
function withPosture(tactical, { boardSnapshot, deckName, oppArchetype, oppKeyCards }) {
  if (!tactical || !tactical.active || !tactical.isMyTurn || !boardSnapshot) return tactical;
  try {
    const posture = derivePosture({
      boardSnapshot,
      tactical,
      deckName,
      oppArchetype,
      cardTextIndex: state.cardTextIndex || null,
    });
    attachPosture(tactical, posture);
    const warn = buildKeyTurnWarning({ boardSnapshot, oppKeyCards });
    if (posture && warn) {
      tactical.warnings = [
        ...(tactical.warnings || []),
        { code: "key_turn", severity: "warn", label: warn },
      ];
    }
  } catch {
    // 姿态只是加分项，算不出来就当没有
  }
  return tactical;
}

function pushStateToRenderer() {
  if (state.windowManager) {
    state.windowManager.send("overlay:state", buildRendererState());
  }
  syncSlotStrip();
}

/**
 * 当前该贴什么：发现优先于起手（发现只在游戏内出现，两者不会同时成立）。
 * 返回 null 表示「不该贴」。
 */
function resolveSlotStripData() {
  const game = state.parser.getState();
  if (game.discoverCards && game.discoverCards.length) {
    return buildStripData({
      kind: "discover",
      discoverCards: game.discoverCards,
      cardIdIndex: state.dataClient ? state.dataClient.cardIdIndex : null,
      focusCards: state.configStore ? state.configStore.get("focusCards") : [],
      // 发现胜率是按卡组统计的（shard 里的 `发现牌胜率` 表），所以要把当前卡组传进去。
      deck: state.selectedDeckFull,
    });
  }
  if (game.phase === "MULLIGAN" && state.mulliganAdvice) {
    return buildStripData({ kind: "mulligan", mulliganAdvice: state.mulliganAdvice });
  }
  return null;
}

/**
 * 贴牌条的唯一同步点。
 *
 * 几何按「主屏 bounds × 实测比例」算，拿不到炉石窗口矩形时这就是最稳的近似（D24）；
 * 偏差用 config.slotStripOffset 的 dx/dy 校准，改完下一局生效。
 */
function syncSlotStrip() {
  const wm = state.windowManager;
  if (!wm) return;

  const hide = () => {
    if (state.slotStripKey === null) return;
    state.slotStripKey = null;
    state.slotStripKind = null;
    wm.hideSlotStrip();
  };

  if (!state.configStore || !state.configStore.get("slotStripEnabled")) {
    hide();
    return;
  }

  const data = resolveSlotStripData();
  if (!data) {
    hide();
    return;
  }

  const layout = layoutFor(data.kind, data.slots.length);
  if (!layout) {
    hide();
    return;
  }

  const display = screen.getPrimaryDisplay();
  const offset = state.configStore.get("slotStripOffset") || {};
  const frame = computeStripFrame({
    gameRect: display.bounds,
    layout,
    offsetX: Number(offset.dx) || 0,
    offsetY: Number(offset.dy) || 0,
  });
  if (!frame) {
    hide();
    return;
  }

  // 槽位是窗口内局部坐标，窗口整体被夹回屏幕内时它们会跟着走，不需要重算。
  const clamped = clampFrameToBounds(frame, display.bounds);
  // 两份数据要合起来：frame.slots 只有几何（left/width），data.slots 只有内容。
  const slots = data.slots.map((slot, i) => ({
    ...slot,
    left: frame.slots[i] ? frame.slots[i].left : 0,
    width: frame.slots[i] ? frame.slots[i].width : 0,
  }));

  const key = [
    data.kind,
    clamped.x,
    clamped.bottom,
    clamped.width,
    clamped.maxHeight,
    JSON.stringify(slots),
  ].join("|");
  if (key === state.slotStripKey) return;
  state.slotStripKey = key;
  state.slotStripKind = data.kind;
  // 可用高度不够放放大后的两行时降回紧凑字号（见 COMPACT_STRIP_HEIGHT 注释）。
  wm.showSlotStrip(clamped, {
    kind: data.kind,
    slots,
    compact: clamped.maxHeight < COMPACT_STRIP_HEIGHT,
  });
}

function buildTrackerState() {
  const cfg = state.configStore ? state.configStore.getAll() : {};
  const parserState = state.parser.getTrackerInput();
  const deck = state.selectedDeckFull;
  const deckMeta = deck
    ? {
        code: deck["卡组代码"] || "",
        archetype: deck["卡组原型"] || "",
        classZh: deck["职业"] || "",
      }
    : null;

  const snapshot = state.trackerEngine.buildSnapshot({
    parserState,
    boardState: state.parser.getBoardState(),
    cardIdIndex: state.dataClient ? state.dataClient.cardIdIndex : null,
    dbfIdIndex: state.dataClient ? state.dataClient.dbfIdIndex : null,
    decks: state.dataClient ? state.dataClient.decks : null,
    deckMeta,
  });

  if (
    snapshot.active &&
    snapshot.opponent &&
    snapshot.opponent.prediction &&
    snapshot.opponent.prediction.status === "matched" &&
    snapshot.opponent.prediction.best &&
    snapshot.opponent.prediction.best.archetype
  ) {
    state.lastOppArchetype = snapshot.opponent.prediction.best.archetype;
  }

  return {
    ...snapshot,
    classColors: CLASS_COLORS,
    locked: Boolean(cfg.trackerLocked),
    trackerHotkey: cfg.trackerHotkey || "Alt+D",
    showPlayerTracker: Boolean(cfg.showPlayerTracker),
    showOpponentTracker: Boolean(cfg.showOpponentTracker),
    tactical: buildTacticalState(),
    aiCoach: state.coachController ? state.coachController.getState() : null,
  };
}

function flushTrackerPush() {
  if (state._trackerPushTimer) {
    clearTimeout(state._trackerPushTimer);
    state._trackerPushTimer = null;
  }
  const tactical = buildTacticalState();
  const trackerSnapshot = buildTrackerState();
  // 姿态 / 防关键回合要在三处消费（偏差统计、教练 Prompt、渲染横幅）看到同一份结果，
  // 所以先挂到 tactical 上，再统一用这一份。
  const deckName =
    (state.selectedDeckFull && state.selectedDeckFull["卡组原型"]) ||
    (state.autoMatch && state.autoMatch.userDeckName) ||
    "";
  const oppPred = trackerSnapshot && trackerSnapshot.opponent && trackerSnapshot.opponent.prediction;
  const oppArchetype = (oppPred && oppPred.best && oppPred.best.archetype) || "";
  const oppKeyCards = (oppPred && oppPred.keyCards) || [];
  withPosture(tactical, {
    boardSnapshot: trackerSnapshot ? trackerSnapshot.boardSnapshot : null,
    deckName,
    oppArchetype,
    oppKeyCards,
  });
  if (state.deviationTracker) {
    try {
      state.deviationTracker.onState({
        board: state.parser.getBoardState(),
        tactical,
      });
    } catch {
      // Bookkeeping must never break the overlay
    }
  }
  if (state.coachController) {
    try {
      state.coachController.onBoardUpdate({
        boardSnapshot: trackerSnapshot ? trackerSnapshot.boardSnapshot : null,
        tactical,
        deckName,
        oppArchetype,
        oppKeyCards,
        cardTextIndex: state.cardTextIndex || null,
      });
    } catch {
      // AI coach must never block 100ms push
    }
  }
  if (state.postgameTracker) {
    try {
      state.postgameTracker.onState({
        boardSnapshot: trackerSnapshot ? trackerSnapshot.boardSnapshot : null,
        tactical,
        coachState: state.coachController ? state.coachController.getState() : null,
        // 原始盘面才有 numAttacksThisTurn（判「有没有攻击过」要用）
        board: state.parser.getBoardState(),
      });
    } catch {
      // 局后记录同样不能影响 100ms 推送
    }
  }
  if (state.windowManager) {
    state.windowManager.sendTracker("tracker:state", trackerSnapshot);
    state.windowManager.sendTrackerSide("player", "overlay:tactical", tactical);
    state.windowManager.send("overlay:tactical", tactical);
  }
}

function scheduleTrackerPush() {
  if (state._trackerPushTimer) return;
  state._trackerPushTimer = setTimeout(() => {
    state._trackerPushTimer = null;
    flushTrackerPush();
  }, 100);
}

function recomputeMulliganAdvice() {
  const game = state.parser.getState();
  if (game.phase === "MULLIGAN" && game.mulliganCards.length > 0) {
    state.mulliganAdvice = evaluateMulligan({
      deck: state.selectedDeckFull,
      opponentClassZh: game.opponentClassZh,
      isCoin: Boolean(game.isCoin),
      handCards: game.mulliganCards,
      cardIdIndex: state.dataClient ? state.dataClient.cardIdIndex : null,
    });
  } else {
    state.mulliganAdvice = null;
  }
  state.deckOverview = getDeckOverviewTips(state.selectedDeckFull);
}

async function selectDeckByCode(deckCode, { force = false, isManual = false, autoMatch = undefined } = {}) {
  if (!state.dataClient) return null;
  if (isManual) {
    const phase = state.parser.getState().phase;
    if (phase === "GAME_CREATED" || phase === "MULLIGAN" || phase === "IN_GAME") {
      state.manualDeckOverrideInGame = true;
    }
    state.autoMatch = null;
  } else if (autoMatch !== undefined) {
    state.autoMatch = autoMatch;
  }

  let full = null;
  try {
    full = await state.dataClient.getDeckFull(deckCode, { force });
  } catch (err) {
    full = state.dataClient.decksByCode.get(String(deckCode || "")) || null;
    if (state.dataStatus) {
      state.dataStatus = {
        ...state.dataStatus,
        error: err ? err.message : String(err),
      };
    }
  }
  if (full) {
    state.selectedDeckFull = full;
    state.configStore.set({ selectedDeckCode: full["卡组代码"] || "" });
    recomputeMulliganAdvice();
    pushStateToRenderer();
  }
  return full;
}

async function applyDecksLogMatch(payload) {
  if (!payload || !payload.code || !state.dataClient || !state.dataClient.decks.length) {
    return false;
  }
  if (state.manualDeckOverrideInGame) return false;

  const matched = matchDeckByCode(payload.code, state.dataClient.decks);
  if (!matched || !matched.deck) return false;

  const deck = matched.deck;
  const code = deck["卡组代码"] || "";
  state.recentDecksLogMatch = {
    deckCode: code,
    classZh: deck["职业"] || "",
    matchedAt: Date.now(),
  };

  const autoMatch = {
    source: "decks_log",
    archetype: deck["卡组原型"] || "",
    classZh: deck["职业"] || "",
    overlap: matched.overlap,
    total: matched.total,
    userDeckName: payload.name || "",
    label: `自动匹配：${deck["卡组原型"]} (${matched.overlap}/${matched.total})`,
  };
  await selectDeckByCode(code, { autoMatch });
  return true;
}

async function maybeApplyPowerFallback(expectedGameSeq) {
  if (state.manualDeckOverrideInGame) return false;
  if (!state.dataClient || !state.dataClient.decks.length) return false;

  const game = state.parser.getState();
  const friendlyClassZh = game.friendlyClassZh;
  if (!friendlyClassZh) return false;

  // Skip fallback if Decks.log recently matched a deck in this session window
  const hasFreshDecksMatch =
    state.recentDecksLogMatch && Date.now() - state.recentDecksLogMatch.matchedAt <= 90000;
  if (hasFreshDecksMatch) return false;

  // Only fallback when selected deck class mismatches friendly class (or no deck selected)
  if (state.selectedDeckFull && state.selectedDeckFull["职业"] === friendlyClassZh) {
    return false;
  }

  const handIds = (game.mulliganCards || []).map((c) => c.cardId).filter(Boolean);
  const matched = matchDeckByClassAndHand(
    friendlyClassZh,
    handIds,
    state.dataClient.decks,
    state.dataClient.cardIdIndex
  );
  if (!matched || !matched.deck) return false;

  const code = matched.deck["卡组代码"] || "";
  const full = await state.dataClient.getDeckFull(code);
  if (!full) return false;

  // Guard against async race: user switched manually or a new game started meanwhile
  if (expectedGameSeq !== state.gameSeq || state.manualDeckOverrideInGame) {
    return false;
  }

  state.selectedDeckFull = full;
  state.configStore.set({ selectedDeckCode: code });
  state.autoMatch = {
    source: "power_fallback",
    archetype: full["卡组原型"] || "",
    classZh: full["职业"] || "",
    handHits: matched.handHits,
    handTotal: matched.handTotal,
    label:
      matched.handTotal > 0
        ? `兜底匹配：${full["卡组原型"]} (起手命中 ${matched.handHits}/${matched.handTotal})`
        : `兜底匹配：${full["卡组原型"]} (同职业最热)`,
  };
  recomputeMulliganAdvice();
  pushStateToRenderer();
  return true;
}

/**
 * Auto-refresh after a local scrape.
 *
 * Polls the local payload's mtime+size every few seconds — a stat call, never a
 * network request, so the "zero extra network" rule in AGENTS.md still holds.
 * When the signature changes, re-run the normal sync: it re-reads the local file,
 * compares timestamps with the remote/cache copy, and picks the newer one.
 */
const LOCAL_DATA_POLL_MS = 5000;

function setupLocalDataWatcher() {
  if (!state.dataClient || !state.dataClient.localSourceDirs) return;
  if (state.localDataTimer) return;

  let lastSignature = state.dataClient.peekLocalSignature();
  state.localDataTimer = setInterval(async () => {
    if (state.localDataRefreshing) return;
    let signature = null;
    try {
      signature = state.dataClient.peekLocalSignature();
    } catch {
      return;
    }
    if (!signature || signature === lastSignature) return;
    lastSignature = signature;
    state.localDataRefreshing = true;
    try {
      // force:false keeps the conditional GET, so an unchanged remote costs a 304.
      await loadOnlineData({ force: false });
    } catch {
      // A failed refresh must never disturb the overlay
    } finally {
      state.localDataRefreshing = false;
    }
  }, LOCAL_DATA_POLL_MS);
  if (state.localDataTimer.unref) state.localDataTimer.unref();
}

/**
 * 把印刷攻击力/生命值补进 dbf-map 索引（D38）。
 *
 * 站点 dbf-map 每行只有 `[cardId, name, cost, type, ...]`，没有身材；
 * 而手牌差量提示「5/6(原3/4)」必须知道印刷值。只补缺字段，
 * 绝不覆盖 dbf-map 已有的 name/cost/type，对其他模块行为零变化。
 */
function applyCardBaseStats() {
  const dbfIndex = state.dataClient && state.dataClient.cardIdIndex;
  const baseStats = state.cardBaseStats;
  if (!dbfIndex || !baseStats || baseStats.size === 0) return;
  for (const [cardId, stat] of baseStats) {
    const meta = dbfIndex.get(cardId);
    if (!meta) continue;
    if (meta.atk == null && stat.atk != null) meta.atk = stat.atk;
    if (meta.hp == null && stat.hp != null) meta.hp = stat.hp;
  }
}

async function loadOnlineData({ force = false } = {}) {
  state.dataStatus = {
    ...state.dataStatus,
    loading: true,
    error: null,
  };
  pushStateToRenderer();

  try {
    const [idxRes, dbfRes] = await Promise.all([
      state.dataClient.loadIndex({ force }),
      state.dataClient.loadDbfMap({ force }).catch((err) => ({
        size: state.dataClient.cardIdIndex.size,
        error: err.message,
      })),
    ]);
    applyCardBaseStats();

    const savedCode = state.configStore.get("selectedDeckCode");
    const targetCode =
      savedCode && state.dataClient.decksByCode.has(savedCode)
        ? savedCode
        : idxRes.decks[0]
          ? idxRes.decks[0]["卡组代码"]
          : "";

    if (targetCode) {
      state.selectedDeckFull = await state.dataClient.getDeckFull(targetCode, { force });
      state.configStore.set({ selectedDeckCode: targetCode });
    }

    state.dataStatus = {
      loading: false,
      error: null,
      syncedAt: idxRes.syncedAt,
      dataUpdatedAt: idxRes.dataUpdatedAt,
      deckCount: idxRes.decks.length,
      cardIndexSize: dbfRes.size || state.dataClient.cardIdIndex.size,
      fromCache: Boolean(idxRes.fromCache),
      source: idxRes.source || null,
      localFile: idxRes.localFile || null,
    };
    if (state.pendingDecksLogPayload) {
      state.trackerEngine.setInitialDeckFromCode(state.pendingDecksLogPayload.code, {
        dbfIdIndex: state.dataClient.dbfIdIndex,
        deckName: state.pendingDecksLogPayload.name,
      });
    }
    if (state.pendingDecksLogPayload && !state.manualDeckOverrideInGame) {
      await applyDecksLogMatch(state.pendingDecksLogPayload);
    } else {
      recomputeMulliganAdvice();
      pushStateToRenderer();
    }
    flushTrackerPush();
  } catch (err) {
    state.dataStatus = {
      ...state.dataStatus,
      loading: false,
      error: err ? err.message : String(err),
    };
    pushStateToRenderer();
  }
}

function setupParserEvents() {
  state.decksParser.on("deck:selected", (payload) => {
    state.manualDeckOverrideInGame = false;
    state.pendingDecksLogPayload = payload;
    if (state.dataClient && state.dataClient.dbfIdIndex.size > 0) {
      state.trackerEngine.setInitialDeckFromCode(payload.code, {
        dbfIdIndex: state.dataClient.dbfIdIndex,
        deckName: payload.name,
      });
    }
    applyDecksLogMatch(payload).catch(() => {});
    flushTrackerPush();
  });

  state.parser.on("tracker:update", () => {
    scheduleTrackerPush();
  });

  state.parser.on("card:played", (payload) => {
    if (state.deviationTracker) {
      try {
        state.deviationTracker.onCardPlayed(payload);
      } catch {
        // Ignore bookkeeping errors
      }
    }
    if (state.postgameTracker) {
      try {
        state.postgameTracker.onCardPlayed(payload);
      } catch {
        // Ignore bookkeeping errors
      }
    }
  });

  state.parser.on("hero:power-used", () => {
    if (state.deviationTracker) {
      try {
        state.deviationTracker.onHeroPowerUsed();
      } catch {
        // Ignore bookkeeping errors
      }
    }
    if (state.postgameTracker) {
      try {
        state.postgameTracker.onHeroPowerUsed();
      } catch {
        // Ignore bookkeeping errors
      }
    }
  });

  state.parser.on("mulligan:start", () => {
    recomputeMulliganAdvice();
    // 贴牌条已经把「留/换 + 增益」摆到每张牌正上方了，主面板就别再自动展开——
    // 同一份数据在顶部和卡牌上方各说一遍，还会挡住选牌区（D24）。
    // 贴不出来的情况（没选卡组 / 功能关掉）仍然展开，否则玩家什么都看不到。
    const stripWillShow =
      state.configStore.get("slotStripEnabled") && Boolean(resolveSlotStripData());
    if (state.configStore.get("autoExpand") && !stripWillShow && state.windowManager) {
      state.windowManager.setMode("expanded", { inactive: true });
    }
    if (state.configStore.get("trackerEnabled") && state.windowManager) {
      state.windowManager.showTrackers({ inactive: true });
    }
    pushStateToRenderer();
    flushTrackerPush();
    maybeApplyPowerFallback(state.gameSeq).catch(() => {});

    const missingShardDeck = state.selectedDeckFull;
    if (
      missingShardDeck &&
      !missingShardDeck["先后手留牌"] &&
      missingShardDeck["卡组原型英文"] &&
      state.dataClient
    ) {
      const expectedSeq = state.gameSeq;
      const expectedCode = missingShardDeck["卡组代码"];
      state.dataClient
        .loadArchShard(missingShardDeck["卡组原型英文"])
        .then(() => {
          if (
            expectedSeq === state.gameSeq &&
            state.selectedDeckFull &&
            state.selectedDeckFull["卡组代码"] === expectedCode
          ) {
            recomputeMulliganAdvice();
            pushStateToRenderer();
          }
        })
        .catch(() => {});
    }
  });

  state.parser.on("mulligan:end", () => {
    recomputeMulliganAdvice();
    if (!state.configStore.get("pinned") && state.windowManager) {
      state.windowManager.setMode("mini", { inactive: true });
    }
    pushStateToRenderer();
    flushTrackerPush();
  });

  // 发现选牌只影响贴牌条，不动主面板，所以不走 pushStateToRenderer。
  state.parser.on("discover:start", () => {
    syncSlotStrip();
  });

  state.parser.on("discover:end", () => {
    syncSlotStrip();
  });

  state.parser.on("choice:start", (payload) => {
    if (!state.coachController || !payload || !Array.isArray(payload.cards)) return;
    try {
      const trackerSnapshot = buildTrackerState();
      const deckName =
        (state.selectedDeckFull && state.selectedDeckFull["卡组原型"]) ||
        (state.autoMatch && state.autoMatch.userDeckName) ||
        "";
      const oppPred =
        trackerSnapshot && trackerSnapshot.opponent && trackerSnapshot.opponent.prediction;
      state.coachController.onDiscoverStart({
        choiceId: payload.choiceId,
        cards: payload.cards,
        boardSnapshot: trackerSnapshot ? trackerSnapshot.boardSnapshot : null,
        deckName,
        oppArchetype: (oppPred && oppPred.best && oppPred.best.archetype) || "",
        oppKeyCards: (oppPred && oppPred.keyCards) || [],
        cardIdIndex: state.dataClient ? state.dataClient.cardIdIndex : null,
        entities: state.parser.entities,
        deck: state.selectedDeckFull,
        // D42：发现找牌要判「是不是在斩杀射程内」，必须带上战术态
        tactical: buildTacticalState(),
        // D46：光环随从的效果要从词库取，否则三选一看不到对面的持续收益
        cardTextIndex: state.cardTextIndex || null,
      });
    } catch {
      // Discover coach failure must never break overlay
    }
  });

  state.parser.on("choice:end", () => {
    if (state.coachController) {
      state.coachController.onDiscoverEnd();
    }
  });

  state.parser.on("game:end", (payload) => {
    const isCatchup = Boolean(state.watcher && state.watcher.isCatchup);
    let postgameTurns = null;
    let postgameDeckName = "";
    if (
      state.matchHistory &&
      !isCatchup &&
      payload &&
      !payload.ignoredMode &&
      (payload.result === "win" || payload.result === "loss" || payload.result === "tie")
    ) {
      let oppArchetype = state.lastOppArchetype || "";
      if (!oppArchetype && payload.oppClassZh && state.dataClient) {
        const snap = state.trackerEngine.buildSnapshot({
          parserState: { ...state.parser.getTrackerInput(), phase: "IN_GAME" },
          cardIdIndex: state.dataClient.cardIdIndex,
          dbfIdIndex: state.dataClient.dbfIdIndex,
          decks: state.dataClient.decks,
        });
        if (
          snap &&
          snap.opponent &&
          snap.opponent.prediction &&
          snap.opponent.prediction.status === "matched" &&
          snap.opponent.prediction.best
        ) {
          oppArchetype = snap.opponent.prediction.best.archetype || "";
        }
      }

      const deckName =
        (state.selectedDeckFull && state.selectedDeckFull["卡组原型"]) ||
        (state.autoMatch && state.autoMatch.userDeckName) ||
        (payload.friendlyClassZh ? `未知${payload.friendlyClassZh}` : "未知卡组");

      state.matchHistory.recordMatch({
        fingerprint: payload.fingerprint,
        timestamp: payload.gameEndTs || Date.now(),
        deckName,
        playerClassZh: payload.friendlyClassZh || "",
        oppClassZh: payload.oppClassZh || "",
        oppArchetype,
        isCoin: payload.isCoin,
        result: payload.result,
        turns: payload.turns || 0,
        durationSec: payload.durationSec || 0,
      });

      if (state.deviationTracker) {
        try {
          state.deviationTracker.endGame({
            fingerprint: payload.fingerprint,
            timestamp: payload.gameEndTs || Date.now(),
            deckName,
            playerClassZh: payload.friendlyClassZh || "",
            oppClassZh: payload.oppClassZh || "",
            isCoin: payload.isCoin,
            result: payload.result,
            turns: payload.turns || 0,
            durationSec: payload.durationSec || 0,
            // 赢在自己回合时不会有"对手回合开始"那一跳来关闭回合，只能在这里关；
            // 而最后一次推送可能比最后一张牌早一个节流周期，必须把当前盘面显式传进去。
            finalBoard: state.parser.getBoardState(),
          });
        } catch {
          // Ignore bookkeeping errors
        }
      }

      if (state.postgameTracker) {
        try {
          postgameTurns = state.postgameTracker.endGame({
            result: payload.result,
            finalBoard: state.parser.getBoardState(),
          }).turns;
        } catch {
          postgameTurns = null;
        }
      }
      postgameDeckName = deckName;
    }

    state.lastOppArchetype = null;
    state.manualDeckOverrideInGame = false;
    state.recentDecksLogMatch = null;
    recomputeMulliganAdvice();
    const hasPostgame = Boolean(postgameTurns && postgameTurns.length);
    if (hasPostgame && state.windowManager) {
      // 有复盘就展开：卡片在面板里，缩成迷你条等于没给看
      state.windowManager.setMode("expanded", { inactive: true });
    } else if (!state.configStore.get("pinned") && state.windowManager) {
      state.windowManager.setMode("mini", { inactive: true });
    }
    if (state.windowManager) {
      state.windowManager.hideTrackers();
    }
    if (state.coachController) {
      state.coachController.reset();
      if (hasPostgame) {
        state.coachController
          .startPostgameReview({
            turns: postgameTurns,
            result: payload ? payload.result : "",
            deckName: postgameDeckName,
            oppClassZh: (payload && payload.oppClassZh) || "",
          })
          .catch(() => {});
      }
    }
    pushStateToRenderer();
    flushTrackerPush();
  });

  state.parser.on("game:create", () => {
    state.gameSeq += 1;
    state.lastOppArchetype = null;
    state.manualDeckOverrideInGame = false;
    if (state.coachController) state.coachController.reset();
    if (state.postgameTracker) {
      try {
        state.postgameTracker.reset();
      } catch {
        // Ignore bookkeeping errors
      }
    }
    if (state.deviationTracker) {
      try {
        state.deviationTracker.reset();
      } catch {
        // Ignore bookkeeping errors
      }
    }
    if (
      state.recentDecksLogMatch &&
      Date.now() - state.recentDecksLogMatch.matchedAt > 90000
    ) {
      state.recentDecksLogMatch = null;
    }
    if (state.autoMatch && state.autoMatch.source === "power_fallback") {
      state.autoMatch = null;
    }
    if (state.configStore.get("trackerEnabled") && state.windowManager) {
      state.windowManager.showTrackers({ inactive: true });
    }
    recomputeMulliganAdvice();
    pushStateToRenderer();
    flushTrackerPush();
  });
}

function setupLogWatcher() {
  const customLogsDir = state.configStore.get("customLogsDir");
  state.logConfigStatus = inspectLogConfig(state.logConfigPath);

  if (CLI.watchFile) {
    state.watcher = new PowerLogWatcher({
      explicitFile: CLI.watchFile,
      startFromTail: false,
      pollIntervalMs: 150,
      rescanIntervalMs: 2000,
    });
  } else {
    state.logsLocator = locateLogsDir(customLogsDir);
    state.watcher = new PowerLogWatcher({
      logsDir: state.logsLocator.logsDir,
      fileName: "Power.log",
      startFromTail: true,
      pollIntervalMs: 250,
      rescanIntervalMs: 3000,
    });

    state.decksWatcher = new PowerLogWatcher({
      logsDir: state.logsLocator.logsDir,
      fileName: "Decks.log",
      tailAnchorRegex:
        /(?:Finding Game With Deck|Starting Game With Deck|Playing With Deck|Selected Deck)\s*:/i,
      startFromTail: true,
      pollIntervalMs: 300,
      rescanIntervalMs: 3000,
    });
    state.decksWatcher.on("line", (line) => {
      state.decksParser.feedLine(line);
    });
    state.decksWatcher.on("status", (st) => {
      state.decksWatcherStatus = st;
      pushStateToRenderer();
    });
    state.decksWatcher.on("file-change", ({ filePath, reason }) => {
      if (reason === "rotated" || reason === "truncated") {
        state.decksParser.reset();
      }
      state.decksWatcherStatus = {
        ...state.decksWatcherStatus,
        status: "watching",
        filePath,
      };
      pushStateToRenderer();
    });
    state.decksWatcher.start();
  }

  state.watcher.on("line", (line) => {
    state.parser.feedLine(line);
  });

  state.watcher.on("status", (st) => {
    state.watcherStatus = st;
    pushStateToRenderer();
  });

  state.watcher.on("file-change", ({ filePath, reason }) => {
    if (reason === "rotated" || reason === "truncated") {
      state.parser.reset();
      recomputeMulliganAdvice();
    }
    state.watcherStatus = {
      ...state.watcherStatus,
      status: "watching",
      filePath,
    };
    pushStateToRenderer();
  });

  state.watcher.start();
}

function setupTray() {
  const icon = nativeImage.createFromPath(ICON_PATH);
  if (icon.isEmpty()) throw new Error(`Tray icon is empty: ${ICON_PATH}`);
  state.tray = new Tray(icon);
  state.tray.setToolTip("炉石留牌悬浮窗 (hs-mulligan-overlay)");

  const buildMenu = () => {
    const cfg = state.configStore.getAll();
    return Menu.buildFromTemplate([
      {
        label: `切换留牌窗 (${cfg.hotkey || "Alt+M"})`,
        click: () => state.windowManager && state.windowManager.toggleVisibilityOrMode(),
      },
      {
        label: "展开选牌面板",
        click: () => state.windowManager && state.windowManager.setMode("expanded", { inactive: false }),
      },
      {
        label: "收起为迷你条",
        click: () => state.windowManager && state.windowManager.setMode("mini", { inactive: true }),
      },
      { type: "separator" },
      {
        label: `切换记牌器显隐 (${cfg.trackerHotkey || "Alt+D"})`,
        click: () => {
          if (state.windowManager) {
            state.windowManager.toggleTrackersVisible();
            flushTrackerPush();
          }
        },
      },
      {
        label: "显示我方牌库",
        type: "checkbox",
        checked: Boolean(cfg.showPlayerTracker),
        click: (menuItem) => {
          state.configStore.set({ showPlayerTracker: menuItem.checked });
          if (state.windowManager) {
            state.windowManager.setTrackerSideVisible("player", menuItem.checked);
          }
          flushTrackerPush();
          if (state._refreshTrayMenu) state._refreshTrayMenu();
        },
      },
      {
        label: "显示对手记录",
        type: "checkbox",
        checked: Boolean(cfg.showOpponentTracker),
        click: (menuItem) => {
          state.configStore.set({ showOpponentTracker: menuItem.checked });
          if (state.windowManager) {
            state.windowManager.setTrackerSideVisible("opponent", menuItem.checked);
          }
          flushTrackerPush();
          if (state._refreshTrayMenu) state._refreshTrayMenu();
        },
      },
      {
        label: "锁定记牌器位置（鼠标穿透）",
        type: "checkbox",
        checked: Boolean(cfg.trackerLocked),
        click: (menuItem) => {
          state.configStore.set({ trackerLocked: menuItem.checked });
          if (state.windowManager) {
            state.windowManager.setTrackerLocked(menuItem.checked);
          }
          flushTrackerPush();
          if (state._refreshTrayMenu) state._refreshTrayMenu();
        },
      },
      { type: "separator" },
      {
        label: "刷新线上留牌数据",
        click: () => loadOnlineData({ force: true }),
      },
      {
        label: "打开 hs-mulligan.pages.dev",
        click: () => shell.openExternal(SITE_ORIGIN),
      },
      { type: "separator" },
      {
        label: "退出悬浮窗",
        click: () => app.quit(),
      },
    ]);
  };

  state._refreshTrayMenu = () => {
    if (state.tray) state.tray.setContextMenu(buildMenu());
  };
  state._refreshTrayMenu();
  state.tray.on("click", () => {
    if (state.windowManager) state.windowManager.toggleVisibilityOrMode();
  });
}

function registerHotkey() {
  const hotkey = state.configStore.get("hotkey") || "Alt+M";
  try {
    state.hotkeyRegistered = globalShortcut.register(hotkey, () => {
      if (state.windowManager) {
        state.windowManager.toggleVisibilityOrMode();
      }
    });
  } catch {
    state.hotkeyRegistered = false;
  }

  const trackerHotkey = state.configStore.get("trackerHotkey") || "Alt+D";
  try {
    state.trackerHotkeyRegistered = globalShortcut.register(trackerHotkey, () => {
      if (state.windowManager) {
        state.windowManager.toggleTrackersVisible();
        flushTrackerPush();
      }
    });
  } catch {
    state.trackerHotkeyRegistered = false;
  }

  const aiCoachHotkey = state.configStore.get("aiCoachHotkey") || "Alt+A";
  try {
    state.aiCoachHotkeyRegistered = globalShortcut.register(aiCoachHotkey, () => {
      if (state.coachController) {
        state.coachController.requestManual().catch(() => {});
      }
    });
  } catch {
    state.aiCoachHotkeyRegistered = false;
  }
}

function registerIpcHandlers() {
  ipcMain.handle("overlay:get-state", () => buildRendererState());

  ipcMain.handle("overlay:select-deck", async (_ev, deckCode) => {
    await selectDeckByCode(deckCode, { isManual: true });
    return buildRendererState();
  });

  ipcMain.handle("overlay:refresh-data", async () => {
    await loadOnlineData({ force: true });
    return buildRendererState();
  });

  ipcMain.handle("overlay:inspect-log-config", () => {
    state.logConfigStatus = inspectLogConfig(state.logConfigPath);
    pushStateToRenderer();
    return state.logConfigStatus;
  });

  ipcMain.handle("overlay:fix-log-config", () => {
    const res = ensurePowerLogConfig(state.logConfigPath);
    state.logConfigStatus = res.status;
    pushStateToRenderer();
    return res;
  });

  ipcMain.handle("overlay:choose-logs-dir", async () => {
    const win = state.windowManager ? state.windowManager.win : null;
    const picked = await dialog.showOpenDialog(win, {
      title: "选择炉石传说安装目录或 Logs 目录",
      properties: ["openDirectory"],
    });
    if (picked.canceled || !picked.filePaths || !picked.filePaths[0]) {
      return { canceled: true };
    }
    const chosen = picked.filePaths[0];
    const located = locateLogsDir(chosen);
    const targetLogsDir = located.logsDir || chosen;
    state.configStore.set({ customLogsDir: targetLogsDir });
    if (state.watcher) {
      state.watcher.setLogsDir(targetLogsDir);
    }
    if (state.decksWatcher) {
      state.decksWatcher.setLogsDir(targetLogsDir);
    }
    pushStateToRenderer();
    return { canceled: false, logsDir: targetLogsDir };
  });

  ipcMain.handle("overlay:set-mode", (_ev, mode) => {
    if (state.windowManager) {
      state.windowManager.setMode(mode, { inactive: false });
    }
    pushStateToRenderer();
    return state.windowManager ? state.windowManager.getMode() : "mini";
  });

  ipcMain.handle("overlay:toggle-pin", () => {
    const next = !state.configStore.get("pinned");
    state.configStore.set({ pinned: next });
    pushStateToRenderer();
    return next;
  });

  ipcMain.handle("overlay:set-height", (_ev, height) => {
    if (state.windowManager) {
      state.windowManager.setExpandedHeight(height);
    }
  });

  ipcMain.handle("overlay:hide", () => {
    if (state.windowManager) state.windowManager.hide();
  });

  ipcMain.handle("overlay:open-external", (_ev, url) => {
    if (typeof url === "string" && /^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
  });

  ipcMain.handle("stats:get", () =>
    state.matchHistory ? state.matchHistory.getStats() : null
  );

  ipcMain.handle("deviation:get", () =>
    state.deviationTracker ? state.deviationTracker.getReport() : null
  );

  ipcMain.handle("deviation:clear", () => {
    if (!state.deviationTracker) return null;
    state.deviationTracker.clear();
    pushStateToRenderer();
    return state.deviationTracker.getReport();
  });

  ipcMain.handle("ai-coach:request", async () =>
    state.coachController ? state.coachController.requestManual() : null
  );

  ipcMain.handle("ai-coach:update-config", (_ev, patch) => {
    if (!state.configStore) return null;
    const clean = {};
    if (patch && typeof patch === "object") {
      if (typeof patch.enabled === "boolean") clean.aiCoachEnabled = patch.enabled;
      if (typeof patch.autoTrigger === "boolean") clean.aiCoachAutoTrigger = patch.autoTrigger;
      if (typeof patch.url === "string") clean.aiCoachUrl = patch.url.trim();
      if (typeof patch.model === "string") clean.aiCoachModel = patch.model.trim();
    }
    state.configStore.set(clean);
    const coachState = state.coachController ? state.coachController.syncConfig() : null;
    pushStateToRenderer();
    if (state.windowManager && coachState) {
      state.windowManager.send("overlay:ai-coach", coachState);
      state.windowManager.sendTrackerSide("player", "overlay:ai-coach", coachState);
    }
    return coachState;
  });

  ipcMain.handle("ai-coach:check", async () =>
    state.ollamaClient ? state.ollamaClient.checkHealth() : { ok: false, status: "offline" }
  );

  // 局后复盘卡片的「收起」：清状态 + 缩回迷你条（置顶时保持展开）
  ipcMain.handle("postgame:dismiss", () => {
    const next = state.coachController ? state.coachController.clearPostgame() : null;
    if (!state.configStore.get("pinned") && state.windowManager) {
      state.windowManager.setMode("mini", { inactive: true });
    }
    return next;
  });

  ipcMain.handle("stats:delete", (_ev, id) => {
    if (!state.matchHistory) return null;
    state.matchHistory.deleteMatch(id);
    pushStateToRenderer();
    return state.matchHistory.getStats();
  });

  ipcMain.handle("stats:clear-today", () => {
    if (!state.matchHistory) return null;
    state.matchHistory.clearToday();
    pushStateToRenderer();
    return state.matchHistory.getStats();
  });

  ipcMain.handle("stats:clear-all", () => {
    if (!state.matchHistory) return null;
    state.matchHistory.clearAll();
    pushStateToRenderer();
    return state.matchHistory.getStats();
  });

  ipcMain.handle("tracker:get-state", () => buildTrackerState());

  ipcMain.handle("tracker:set-height", (_ev, payload) => {
    if (state.windowManager && payload && payload.side) {
      state.windowManager.setTrackerContentHeight(payload.side, payload.height);
    }
  });

  ipcMain.handle("tracker:toggle-lock", () => {
    const next = !state.configStore.get("trackerLocked");
    state.configStore.set({ trackerLocked: next });
    if (state.windowManager) {
      state.windowManager.setTrackerLocked(next);
    }
    flushTrackerPush();
    if (state._refreshTrayMenu) state._refreshTrayMenu();
    return next;
  });

  ipcMain.handle("tracker:hide-side", (_ev, side) => {
    if (side === "player") {
      state.configStore.set({ showPlayerTracker: false });
      if (state.windowManager) state.windowManager.setTrackerSideVisible("player", false);
    } else if (side === "opponent") {
      state.configStore.set({ showOpponentTracker: false });
      if (state.windowManager) state.windowManager.setTrackerSideVisible("opponent", false);
    }
    flushTrackerPush();
    if (state._refreshTrayMenu) state._refreshTrayMenu();
  });
}

function seedSmokeFixtureData() {
  const sampleDeck = {
    分区: "主流",
    场次档: "≥1万场",
    职业: "战士",
    职业英文: "warrior",
    卡组原型: "尤格战",
    卡组原型英文: "yogg-warrior",
    卡组代码: "SMOKE_YOGG_WARRIOR",
    总场次: 58450,
    "总胜率(%)": 56.67,
    对阵分布: [
      {
        对手职业: "法师",
        对手职业英文: "mage",
        场次: 4129,
        "胜率(%)": 62.7,
        先手场次: 2083,
        "先手胜率(%)": 69.18,
        后手场次: 2046,
        "后手胜率(%)": 56.11,
      },
    ],
    对手留牌: {
      法师: {
        场次: 4129,
        "胜率(%)": 62.7,
        留: [
          ["BE_572", "托维尔先锋", 84.38, 3.29, 794],
          ["BE_558", "石头护手", 88.89, 1.12, 864],
        ],
        换: [
          ["CORE_REV_990", "赤红深渊", 27.37, -2.45, 266],
          ["BE_561", "起源熔炉", 82.43, -1.98, 788],
        ],
      },
    },
    先后手留牌: {
      后手: {
        场次: 26208,
        "胜率(%)": 50.26,
        卡牌列表: [
          {
            卡牌ID: "BE_558",
            卡牌名称: "石头护手",
            费用: 1,
            "留牌率(%)": 90.54,
            "起手胜率(%)": 55.27,
            "起手胜率增益(%)": 5.01,
            换牌后在手次数: 10181,
          },
          {
            卡牌ID: "BE_561",
            卡牌名称: "起源熔炉",
            费用: 3,
            "留牌率(%)": 85.09,
            "起手胜率(%)": 54.29,
            "起手胜率增益(%)": 4.03,
            换牌后在手次数: 9853,
          },
          {
            卡牌ID: "BE_572",
            卡牌名称: "托维尔先锋",
            费用: 2,
            "留牌率(%)": 81.67,
            "起手胜率(%)": 49.41,
            "起手胜率增益(%)": -0.85,
            换牌后在手次数: 9445,
          },
          {
            卡牌ID: "CORE_REV_990",
            卡牌名称: "赤红深渊",
            费用: 1,
            "留牌率(%)": 30.74,
            "起手胜率(%)": 49.5,
            "起手胜率增益(%)": -0.76,
            换牌后在手次数: 5517,
          },
        ],
      },
      先手: {
        场次: 32242,
        "胜率(%)": 61.88,
        卡牌列表: [],
      },
    },
    // 发现牌胜率（D28）：冒烟里的发现三选一是 烈焰风暴 / 火球术 / 寒冰箭。
    // 第一条样本充足（胜率 + 增益都出），第二条只有胜率（<300 不出增益），第三条不在表里。
    发现牌胜率: [
      {
        卡牌ID: "CS2_032",
        卡牌名称: "烈焰风暴",
        费用: 7,
        发现次数: 1200,
        "发现胜率(%)": 56.4,
        "胜率增益(%)": 2.24,
      },
      {
        卡牌ID: "CS2_029",
        卡牌名称: "火球术",
        费用: 4,
        发现次数: 180,
        "发现胜率(%)": 48.6,
        "胜率增益(%)": -5.27,
      },
      {
        卡牌ID: "CS2_031",
        卡牌名称: "暴风雪",
        费用: 6,
        发现次数: 38,
        "发现胜率(%)": 52.4,
        "胜率增益(%)": 1.8,
      },
    ],
  };

  const encodeDeck = (heroDbf, cardPairs) => {
    const out = [];
    const wv = (v) => {
      let n = v >>> 0;
      while (n >= 0x80) {
        out.push((n & 0x7f) | 0x80);
        n >>>= 7;
      }
      out.push(n);
    };
    wv(0);
    wv(1);
    wv(2);
    wv(1);
    wv(heroDbf);
    const once = [];
    const twice = [];
    for (const [id, c] of cardPairs) {
      if (c === 1) once.push(id);
      else if (c === 2) twice.push(id);
    }
    wv(once.length);
    once.forEach(wv);
    wv(twice.length);
    twice.forEach(wv);
    wv(0);
    return Buffer.from(out).toString("base64");
  };

  const oppMageDeck = {
    分区: "主流",
    场次档: "≥1万场",
    职业: "法师",
    职业英文: "mage",
    卡组原型: "星舰法",
    卡组原型英文: "starship-mage",
    卡组代码: encodeDeck(637, [
      [100011, 2], // 火球术
      [100013, 2], // 暴风雪
      [100014, 1], // 烈焰风暴
      [100015, 2], // 冰霜箭
    ]),
    总场次: 24500,
    "总胜率(%)": 55.2,
  };

  state.dataClient.seedOfflineData({
    indexPayload: {
      自动同步时间: "2026-12-07T00:00:00.000Z",
      数据更新时间: "2026-12-07T00:00:00.000Z",
      总对局样本: 1395246,
      卡组列表: [sampleDeck, oppMageDeck],
    },
    shardDecks: [sampleDeck],
    rawDbfMap: {
      "100001": ["BE_558", "石头护手", 1, "M", 0, 0, 0],
      "100002": ["BE_561", "起源熔炉", 3, "S", 0, 0, 0],
      "100003": ["BE_572", "托维尔先锋", 2, "M", 0, 0, 0],
      "100004": ["CORE_REV_990", "赤红深渊", 1, "L", 0, 0, 0],
      "100005": ["BE_855", "始生怪熊", 3, "M", 0, 0, 0],
      "100006": ["TIME_702", "潮起潮落", 2, "S", 0, 0, 0],
      "100007": ["CATA_136", "艾萨拉的胜利", 1, "S", 0, 0, 0],
      "100008": ["BE_208", "型如泰坦", 2, "S", 0, 0, 0],
      "100009": ["TIME_701", "时光扭曲", 1, "S", 0, 0, 0],
      "100010": ["JAIL_860", "典狱长之佑", 4, "S", 0, 0, 0],
      "100011": ["CORE_CS2_029", "火球术", 4, "S", 0, 1, 0],
      "100012": ["TTN_450t", "疫病", 1, "S", 0, 0, 0],
      "100013": ["CORE_CS2_028", "暴风雪", 6, "S", 0, 1, 0],
      "100014": ["CORE_CS2_032", "烈焰风暴", 7, "S", 0, 1, 0],
      "100015": ["CORE_CS2_024", "冰霜箭", 2, "S", 0, 1, 0],
      "100016": ["TLC_460", "禁忌序列", 1, "S", -1, 0, 0],
      // 奥秘（smoke 用）：对手挂着时 cardId 为空，触发时靠 SHOW_ENTITY 才揭出这张。
      "100017": ["CORE_LOOT_101", "爆炸符文", 3, "S", 0, 0, 0],
    },
  });
  state.selectedDeckFull = sampleDeck;
  state.dataStatus = {
    loading: false,
    error: null,
    syncedAt: "2026-12-07T00:00:00.000Z",
    deckCount: 1,
    cardIndexSize: state.dataClient.cardIdIndex.size,
    fromCache: true,
  };
}

async function runSmokeTest() {
  const failsafe = setTimeout(() => {
    console.error("[SMOKE] FAIL: timed out after 15s");
    app.exit(1);
  }, 15000);

  try {
    // 0. D43 图标资产：PNG 与 ICO 都必须能被 nativeImage 真正解码（托盘空白回归）
    for (const iconPath of [ICON_PATH, ICON_ICO_PATH]) {
      if (!fs.existsSync(iconPath)) throw new Error(`Missing icon asset: ${iconPath}`);
      const img = nativeImage.createFromPath(iconPath);
      if (img.isEmpty()) throw new Error(`nativeImage cannot decode icon: ${iconPath}`);
    }

    // 1. Isolated log.config inspect/write/backup test
    const tmpLogConfig = path.join(smokeTempDir, "log.config");
    fs.writeFileSync(tmpLogConfig, "[Zone]\r\nLogLevel=1\r\nFilePrinting=true\r\n", "utf8");
    state.logConfigPath = tmpLogConfig;
    const before = inspectLogConfig(tmpLogConfig);
    if (before.configured) throw new Error("Expected unconfigured log.config before fix");
    const fixRes = ensurePowerLogConfig(tmpLogConfig);
    if (!fixRes.ok || !fixRes.status.fullyConfigured) {
      throw new Error("ensurePowerLogConfig failed in smoke test");
    }
    const mergedText = fs.readFileSync(tmpLogConfig, "utf8");
    if (
      !mergedText.includes("[Zone]") ||
      !mergedText.includes("[Power]") ||
      !mergedText.includes("[Decks]")
    ) {
      throw new Error("log.config merge did not preserve [Zone] or write [Power] & [Decks]");
    }
    state.logConfigStatus = fixRes.status;

    // 2. Seed data & wait for BrowserWindow load
    seedSmokeFixtureData();
    const win = state.windowManager.win;
    if (win.webContents.isLoading()) {
      await new Promise((resolve) => win.webContents.once("did-finish-load", resolve));
    }

    const hasBridge = await win.webContents.executeJavaScript("typeof window.hsOverlay === 'object'");
    if (!hasBridge) throw new Error("Preload bridge window.hsOverlay missing");

    // 3. Feed sample_coin_mulligan.log up to MULLIGAN：贴牌条顶上去了，主面板保持收起（D24）
    const fixturePath = path.join(__dirname, "../../scripts/fixtures/sample_coin_mulligan.log");
    const lines = fs.readFileSync(fixturePath, "utf8").split(/\r?\n/);
    const sendIdx = lines.findIndex((l) => l.includes("SendChoices"));
    if (sendIdx === -1) throw new Error("Fixture missing SendChoices line");

    for (let i = 0; i < sendIdx; i++) {
      state.parser.feedLine(lines[i]);
    }
    state.parser.flush();

    // 贴牌条能把结论贴到卡牌上方时，主面板不再自动展开（同一份数据不重复摆两遍）
    if (state.windowManager.getMode() !== "mini") {
      throw new Error(
        `贴牌条可见时主面板不应自动展开，实际 '${state.windowManager.getMode()}'`
      );
    }
    const mulliganStripWin = state.windowManager.slotStripWin;
    if (!mulliganStripWin || !mulliganStripWin.isVisible()) {
      throw new Error("起手贴牌条未显示");
    }
    await new Promise((r) => setTimeout(r, 200));
    const mulliganStripDom = await mulliganStripWin.webContents.executeJavaScript(`(() => {
      const slots = Array.from(document.querySelectorAll('#strip .slot'));
      return {
        count: slots.length,
        text: slots.map(s => s.textContent.trim()),
      };
    })()`);
    if (
      mulliganStripDom.count !== 4 ||
      !mulliganStripDom.text.every((t) => t.length > 0) ||
      !/留|换|酌情/.test(mulliganStripDom.text[0])
    ) {
      throw new Error(`起手贴牌条 DOM mismatch: ${JSON.stringify(mulliganStripDom)}`);
    }

    // 面板不再重复渲染同一批卡片：贴牌条在显示时只留一行提示 + 临时展开入口（D26）
    state.windowManager.setMode("expanded", { inactive: true });

    // Allow renderer microtask/DOM update
    await new Promise((r) => setTimeout(r, 250));
    const domCheck = await win.webContents.executeJavaScript(`(() => {
      const cards = Array.from(document.querySelectorAll('.card-tile'));
      return {
        panelVisible: !document.getElementById('expandedPanel').hidden,
        cardCount: cards.length,
        gridHidden: document.getElementById('mulliganGrid').hidden,
        hintVisible: !document.getElementById('stripHint').hidden,
      };
    })()`);

    if (
      !domCheck.panelVisible ||
      domCheck.cardCount !== 0 ||
      !domCheck.gridHidden ||
      !domCheck.hintVisible
    ) {
      throw new Error(`贴牌条显示时面板应去重（隐藏卡片网格 + 显示提示）: ${JSON.stringify(domCheck)}`);
    }

    // 「显示卡片详情」是本局内的退路：条贴歪 / 换显示器时仍能看到完整卡片
    await win.webContents.executeJavaScript(`document.getElementById('showGridBtn').click()`);
    await new Promise((r) => setTimeout(r, 200));
    const domAfterOverride = await win.webContents.executeJavaScript(`(() => {
      const cards = Array.from(document.querySelectorAll('.card-tile'));
      return {
        cardCount: cards.length,
        gridHidden: document.getElementById('mulliganGrid').hidden,
        hintVisible: !document.getElementById('stripHint').hidden,
      };
    })()`);
    if (
      domAfterOverride.cardCount !== 4 ||
      domAfterOverride.gridHidden ||
      domAfterOverride.hintVisible
    ) {
      throw new Error(`显示卡片详情按钮未生效: ${JSON.stringify(domAfterOverride)}`);
    }

    // 4. Feed SendChoices line and verify immediate auto-collapse back to mini
    for (let i = sendIdx; i < lines.length; i++) {
      state.parser.feedLine(lines[i]);
    }
    if (state.windowManager.getMode() !== "mini") {
      throw new Error(`Expected auto-collapse to 'mini' on SendChoices, got '${state.windowManager.getMode()}'`);
    }

    // 5. Verify side tracker windows (player + opponent) with sample_tracker_game.log
    const pWin = state.windowManager.trackerWins.player;
    const oWin = state.windowManager.trackerWins.opponent;
    if (!pWin || !oWin) throw new Error("Side tracker windows were not created");
    for (const tw of [pWin, oWin]) {
      if (tw.webContents.isLoading()) {
        await new Promise((resolve) => tw.webContents.once("did-finish-load", resolve));
      }
    }

    const trackerFixturePath = path.join(__dirname, "../../scripts/fixtures/sample_tracker_game.log");
    const trackerLines = fs.readFileSync(trackerFixturePath, "utf8").split(/\r?\n/);
    const completeIdx = trackerLines.findIndex((l) => l.includes("STATE value=COMPLETE"));
    if (completeIdx === -1) throw new Error("Tracker fixture missing STATE value=COMPLETE");

    // Seed an initial 30-card decklist for player tracker
    const decksFixture = fs.readFileSync(
      path.join(__dirname, "../../scripts/fixtures/sample_decks.log"),
      "utf8"
    );
    state.decksParser.feedText(decksFixture);
    const queued = state.decksParser.getLastDeck();
    // Map synthetic deck using our seeded dbfIds for smoke verification
    state.trackerEngine.initialDeckCounts = new Map([
      ["BE_855", 2],
      ["TIME_702", 2],
      ["CATA_136", 2],
      ["BE_208", 2],
      ["TIME_701", 2],
      ["JAIL_860", 2],
    ]);
    state.trackerEngine.initialDeckName = (queued && queued.name) || "测试卡组";
    state.trackerEngine.hasInitialDeck = true;
    // 关注名单（D12）：命中后该行应出现取整后的抽到概率
    state.trackerEngine.setFocusCards(["始生怪熊"]);

    for (let i = 0; i < completeIdx; i++) {
      state.parser.feedLine(trackerLines[i]);
    }
    state.parser.flush();
    flushTrackerPush();
    await new Promise((r) => setTimeout(r, 250));

    const playerDom = await pWin.webContents.executeJavaScript(`(() => ({
      title: document.getElementById('trackerTitle')?.textContent?.trim() || '',
      summary: document.getElementById('trackerSummary')?.textContent?.trim() || '',
      rows: document.querySelectorAll('.tracker-card-row').length,
      probCount: document.querySelectorAll('#trackerList .row-prob').length,
      probText: Array.from(document.querySelectorAll('#trackerList .row-prob')).map(el => el.textContent.trim()),
    }))()`);
    const oppDom = await oWin.webContents.executeJavaScript(`(() => ({
      title: document.getElementById('trackerTitle')?.textContent?.trim() || '',
      handBadges: Array.from(document.querySelectorAll('.hand-pill')).map(el => el.textContent.trim()),
      rows: document.querySelectorAll('#trackerList .tracker-card-row').length,
      predictVisible: !document.getElementById('oppPredictBar')?.hidden,
      predictText: document.getElementById('oppPredictBar')?.textContent?.trim() || '',
      threatsVisible: !document.getElementById('oppThreatsPanel')?.hidden,
      playedBarVisible: !document.getElementById('oppPlayedBar')?.hidden,
      playedBarText: document.getElementById('oppPlayedBar')?.textContent?.trim() || '',
      listCollapsed: document.getElementById('trackerList')?.hidden === true,
      threatRows: Array.from(document.querySelectorAll('#oppThreatsBody .threat-row')).map(el => ({
        name: el.querySelector('.row-name')?.textContent?.trim() || '',
        count: el.querySelector('.row-count')?.textContent?.trim() || '',
        state: el.className,
      })),
    }))()`);

    if (
      playerDom.rows < 6 ||
      playerDom.probCount < 1 ||
      !playerDom.probText.every((t) => /^<1%$|^\d+%$/.test(t)) ||
      oppDom.handBadges.length < 3 ||
      oppDom.rows < 1 ||
      !oppDom.predictVisible ||
      !oppDom.predictText.includes("星舰法") ||
      !oppDom.predictText.includes("推测") ||
      !oppDom.threatsVisible ||
      oppDom.threatRows.length < 3 ||
      !oppDom.playedBarVisible ||
      !oppDom.playedBarText.includes("已出") ||
      !oppDom.listCollapsed
    ) {
      throw new Error(
        `Tracker DOM mismatch: player=${JSON.stringify(playerDom)}, opp=${JSON.stringify(oppDom)}`
      );
    }
    const fireballThreat = oppDom.threatRows.find((r) => r.name === "火球术");
    if (!fireballThreat || fireballThreat.count !== "1") {
      throw new Error(`Expected remaining 火球术 count '1' in smoke test, got ${JSON.stringify(oppDom.threatRows)}`);
    }

    // 5b. 奥秘候选（D18/D21）：对手挂一个法师奥秘 → 出一行候选；触发后转「已触发」
    const secretSmokeLines = [
      "D 11:47:51.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=777 CardID=",
      "D 11:47:51.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2",
      "D 11:47:51.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=SPELL",
      "D 11:47:51.0000000 GameState.DebugPrintPower() -     tag=CLASS value=MAGE",
      "D 11:47:51.0000000 GameState.DebugPrintPower() -     tag=ZONE value=SECRET",
      "D 11:47:51.0000000 GameState.DebugPrintPower() -     tag=COST value=3",
      "D 11:47:51.0000000 GameState.DebugPrintPower() -     tag=TAG_LAST_KNOWN_COST_IN_HAND value=3",
      "D 11:47:51.0000000 GameState.DebugPrintPower() -     tag=SECRET value=1",
    ];
    for (const line of secretSmokeLines) {
      state.parser.feedLine(line);
    }
    flushTrackerPush();
    await new Promise((r) => setTimeout(r, 200));

    const secretDom = await oWin.webContents.executeJavaScript(`(() => ({
      visible: !document.getElementById('oppSecretBar')?.hidden,
      rows: document.querySelectorAll('#oppSecretBar .secret-row').length,
      tags: Array.from(document.querySelectorAll('#oppSecretBar .secret-tag')).map(el => el.textContent.trim()),
      cands: Array.from(document.querySelectorAll('#oppSecretBar .secret-cands')).map(el => el.textContent.trim()),
      countPills: document.querySelectorAll('.hand-pill.secret-count').length,
    }))()`);
    // 候选名至少一个、超额的用「+N」收口；挂着时手牌条仍保留「奥秘 1」计数（D15）。
    if (
      !secretDom.visible ||
      secretDom.rows !== 1 ||
      secretDom.tags[0] !== "奥秘" ||
      !secretDom.cands[0] ||
      !/\+\d+$/.test(secretDom.cands[0]) ||
      secretDom.countPills !== 1
    ) {
      throw new Error(`Secret candidate DOM mismatch: ${JSON.stringify(secretDom)}`);
    }

    state.parser.feedLine(
      "D 11:47:52.0000000 GameState.DebugPrintPower() -     SHOW_ENTITY - Updating Entity=[entityName=UNKNOWN ENTITY [cardType=INVALID] id=777 zone=SECRET zonePos=1 cardId= player=2] CardID=CORE_LOOT_101"
    );
    state.parser.feedLine(
      "D 11:47:52.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=[entityName=UNKNOWN ENTITY [cardType=INVALID] id=777 zone=SECRET zonePos=1 cardId= player=2] tag=ZONE value=GRAVEYARD"
    );
    flushTrackerPush();
    await new Promise((r) => setTimeout(r, 200));

    const secretAfterDom = await oWin.webContents.executeJavaScript(`(() => ({
      visible: !document.getElementById('oppSecretBar')?.hidden,
      tags: Array.from(document.querySelectorAll('#oppSecretBar .secret-tag')).map(el => el.textContent.trim()),
      text: document.getElementById('oppSecretBar')?.textContent?.trim() || '',
      countPills: document.querySelectorAll('.hand-pill.secret-count').length,
    }))()`);
    // 触发后：候选行消失、只剩「已触发 爆炸符文」，手牌条的奥秘计数归零。
    if (
      !secretAfterDom.visible ||
      !secretAfterDom.tags.includes("已触发") ||
      !secretAfterDom.text.includes("爆炸符文") ||
      secretAfterDom.countPills !== 0
    ) {
      throw new Error(`Triggered secret DOM mismatch: ${JSON.stringify(secretAfterDom)}`);
    }

    // 5c. 贴牌条（D24/D25）：发现三选一 → 3 个槽位贴到量出来的位置，选完自动收起
    const stripWin = state.windowManager.slotStripWin;
    if (!stripWin) throw new Error("slotStrip window was not created");
    if (stripWin.webContents.isLoading()) {
      await new Promise((resolve) => stripWin.webContents.once("did-finish-load", resolve));
    }
    const discoverSmokeLines = [
      "D 11:48:00.0000000 GameState.DebugPrintEntityChoices() - id=9 Player=PlayerOne#1234 TaskList= ChoiceType=GENERAL CountMin=1 CountMax=1",
      "D 11:48:00.0000000 GameState.DebugPrintEntityChoices() - Source=[entityName=UNKNOWN ENTITY [cardType=INVALID] id=68 zone=SETASIDE zonePos=0 cardId= player=1]",
      "D 11:48:00.0000000 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=烈焰风暴 id=801 zone=SETASIDE zonePos=1 cardId=CS2_032 player=1]",
      "D 11:48:00.0000000 GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=火球术 id=802 zone=SETASIDE zonePos=2 cardId=CS2_029 player=1]",
      "D 11:48:00.0000000 GameState.DebugPrintEntityChoices() -   Entities[2]=[entityName=寒冰箭 id=803 zone=SETASIDE zonePos=3 cardId=CS2_024 player=1]",
      "D 11:48:00.0000000 GameState.DebugPrintPower() -     tag=TURN value=6",
    ];
    for (const line of discoverSmokeLines) {
      state.parser.feedLine(line);
    }
    await new Promise((r) => setTimeout(r, 250));

    const stripDom = await stripWin.webContents.executeJavaScript(`(() => {
      const slots = Array.from(document.querySelectorAll('#strip .slot'));
      return {
        count: slots.length,
        lefts: slots.map(s => s.style.left),
        widths: slots.map(s => s.style.width),
        text: slots.map(s => s.textContent.trim()),
      };
    })()`);
    const stripLayout = layoutFor("discover", 3);
    const stripFrame = computeStripFrame({
      gameRect: screen.getPrimaryDisplay().bounds,
      layout: stripLayout,
    });
    const stripBounds = stripWin.getBounds();
    if (
      stripDom.count !== 3 ||
      !stripWin.isVisible() ||
      !stripDom.text.every((t) => t.length > 0) ||
      // 烈焰风暴在 AOE 规格表里 → 关键牌星标；同时命中发现牌胜率表（1200 次）→ 胜率 + 增益
      !stripDom.text[0].includes("★") ||
      !stripDom.text[0].includes("发现 56%") ||
      !stripDom.text[0].includes("+2.2%") ||
      stripDom.text[0].includes("全服") ||
      // 火球术只有 180 次样本：出胜率、不出增益（<300）
      !stripDom.text[1].includes("发现 49%") ||
      stripDom.text[1].includes("+") ||
      // 寒冰箭不在表里：明说「无统计」，不能留白也不能编一个数出来
      !stripDom.text[2].includes("无统计") ||
      stripDom.text[2].includes("发现") ||
      stripBounds.width !== stripFrame.width ||
      stripBounds.height !== stripFrame.maxHeight ||
      stripBounds.y !== stripFrame.bottom - stripFrame.maxHeight
    ) {
      throw new Error(
        `Slot strip mismatch: dom=${JSON.stringify(stripDom)} bounds=${JSON.stringify(
          stripBounds
        )} frame=${JSON.stringify(stripFrame)}`
      );
    }
    // 选完就收起，不能留在屏幕上
    state.parser.feedLine("D 11:48:05.0000000 GameState.SendChoices() - id=9 ChoiceType=GENERAL");
    await new Promise((r) => setTimeout(r, 150));
    if (stripWin.isVisible()) {
      throw new Error("Slot strip should be hidden after discover ends");
    }

    // 5d. 小样本档（30~99 次 → `发现 52%·38`）+ 回溯刷新（复用实体 ID 后刷新成火球术）
    const lowSampleSmokeLines = [
      "D 11:48:06.0000000 GameState.DebugPrintEntityChoices() - id=10 Player=PlayerOne#1234 TaskList= ChoiceType=GENERAL CountMin=1 CountMax=1",
      "D 11:48:06.0000000 GameState.DebugPrintEntityChoices() - Source=[entityName=UNKNOWN ENTITY [cardType=INVALID] id=68 zone=SETASIDE zonePos=0 cardId= player=1]",
      "D 11:48:06.0000000 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=烈焰风暴 id=801 zone=SETASIDE zonePos=1 cardId=CS2_032 player=1]",
      "D 11:48:06.0000000 GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=暴风雪 id=804 zone=SETASIDE zonePos=2 cardId=CS2_031 player=1]",
      "D 11:48:06.0000000 GameState.DebugPrintEntityChoices() -   Entities[2]=[entityName=寒冰箭 id=803 zone=SETASIDE zonePos=3 cardId=CS2_024 player=1]",
      "D 11:48:06.0000000 GameState.DebugPrintPower() -     tag=TURN value=7",
    ];
    for (const line of lowSampleSmokeLines) state.parser.feedLine(line);
    await new Promise((r) => setTimeout(r, 200));

    const lowSampleDom = await stripWin.webContents.executeJavaScript(`(() => {
      const slots = Array.from(document.querySelectorAll('#strip .slot'));
      return {
        count: slots.length,
        text: slots.map(s => s.textContent.trim()),
        lowSpans: document.querySelectorAll('#strip .disc-low').length,
      };
    })()`);
    if (
      lowSampleDom.count !== 3 ||
      !lowSampleDom.text[0].includes("发现 56%") ||
      !lowSampleDom.text[0].includes("+2.2%") ||
      // 暴风雪 38 次：小样本档 `发现 52%·38`，不出增益
      !lowSampleDom.text[1].includes("发现 52%·38") ||
      lowSampleDom.text[1].includes("+") ||
      lowSampleDom.lowSpans !== 1 ||
      // 寒冰箭无统计
      !lowSampleDom.text[2].includes("无统计") ||
      lowSampleDom.text.some((t) => t.includes("全服"))
    ) {
      throw new Error(`Discover low-sample mismatch: ${JSON.stringify(lowSampleDom)}`);
    }

    const rewindSmokeLines = [
      "D 11:48:07.0000000 GameState.SendChoices() - id=10 ChoiceType=GENERAL",
      "D 11:48:08.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Updating [entityName=暴风雪 id=804 zone=HAND zonePos=4 cardId=CS2_031 player=1] CardID=CORE_CS2_029",
      "D 11:48:08.0000000 GameState.DebugPrintPower() -     tag=ZONE value=SETASIDE",
      "D 11:48:08.1000000 GameState.DebugPrintEntityChoices() - id=10 Player=PlayerOne#1234 TaskList= ChoiceType=GENERAL CountMin=1 CountMax=1",
      "D 11:48:08.1000000 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=烈焰风暴 id=801 zone=SETASIDE zonePos=1 cardId=CS2_032 player=1]",
      "D 11:48:08.1000000 GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=暴风雪 id=804 zone=HAND zonePos=4 cardId=CS2_031 player=1]",
      "D 11:48:08.1000000 GameState.DebugPrintEntityChoices() -   Entities[2]=[entityName=寒冰箭 id=803 zone=SETASIDE zonePos=3 cardId=CS2_024 player=1]",
      "D 11:48:08.1000000 ChoiceCardMgr.WaitThenShowChoices() - id=10 WAIT for taskList 199",
    ];
    for (const line of rewindSmokeLines) state.parser.feedLine(line);
    await new Promise((r) => setTimeout(r, 250));

    const fallbackDom = await stripWin.webContents.executeJavaScript(`(() => {
      const slots = Array.from(document.querySelectorAll('#strip .slot'));
      return {
        count: slots.length,
        text: slots.map(s => s.textContent.trim()),
        lowSpans: document.querySelectorAll('#strip .disc-low').length,
      };
    })()`);
    if (
      fallbackDom.count !== 3 ||
      !fallbackDom.text[0].includes("发现 56%") ||
      !fallbackDom.text[0].includes("+2.2%") ||
      // 回溯重写 id=804 为 火球术（本套 180 次 49%，正常档）
      !fallbackDom.text[1].includes("发现 49%") ||
      fallbackDom.lowSpans !== 0 ||
      !fallbackDom.text[2].includes("无统计") ||
      fallbackDom.text.some((t) => t.includes("全服"))
    ) {
      throw new Error(`Discover rewind mismatch: ${JSON.stringify(fallbackDom)}`);
    }
    state.parser.feedLine("D 11:48:09.0000000 GameState.SendChoices() - id=10 ChoiceType=GENERAL");
    await new Promise((r) => setTimeout(r, 150));
    if (stripWin.isVisible()) {
      throw new Error("Slot strip should be hidden after rewind discover ends");
    }

    // Inject non-lethal my-turn state with playable Quest first to verify 💡 playSuggestion UI
    const suggestSmokeLines = [
      "D 11:47:48.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=CURRENT_PLAYER value=1",
      "D 11:47:48.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=RESOURCES value=1",
      "D 11:47:48.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=RESOURCES_USED value=0",
      "D 11:47:48.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=66 tag=HEALTH value=30",
      "D 11:47:48.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=66 tag=DAMAGE value=0",
      "D 11:47:48.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=899 CardID=TLC_460",
      "D 11:47:48.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
      "D 11:47:48.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=SPELL",
      "D 11:47:48.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
      "D 11:47:48.0000000 GameState.DebugPrintPower() -     tag=COST value=1",
      "D 11:47:48.0000000 GameState.DebugPrintPower() -     tag=QUEST value=1",
    ];
    for (const line of suggestSmokeLines) {
      state.parser.feedLine(line);
    }
    flushTrackerPush();
    await new Promise((r) => setTimeout(r, 150));

    const sugMiniDom = await win.webContents.executeJavaScript(`(() => ({
      visible: !document.getElementById('miniTacticalBadge')?.hidden,
      text: document.getElementById('miniTacticalBadge')?.textContent?.trim() || '',
      isSuggest: document.getElementById('miniTacticalBadge')?.classList.contains('suggest') || false,
    }))()`);
    if (!sugMiniDom.visible || !sugMiniDom.isSuggest || !sugMiniDom.text.includes("挂任务：禁忌序列")) {
      throw new Error(`Suggest mini badge mismatch: ${JSON.stringify(sugMiniDom)}`);
    }

    await win.webContents.executeJavaScript(`document.getElementById('miniTacticalBadge').click()`);
    await new Promise((r) => setTimeout(r, 180));
    const sugBarDom = await win.webContents.executeJavaScript(`(() => ({
      barVisible: !document.getElementById('tacticalBar')?.hidden,
      stepsVisible: !document.getElementById('tacticalStepsBox')?.hidden,
      stepsText: document.getElementById('tacticalStepsBox')?.textContent?.trim() || '',
    }))()`);
    if (!sugBarDom.barVisible || !sugBarDom.stepsVisible || !sugBarDom.stepsText.includes("禁忌序列")) {
      throw new Error(`Suggest bar/steps DOM mismatch: ${JSON.stringify(sugBarDom)}`);
    }

    // Smoke check right-side player tracker AI Coach ready & offline rendering without hitting live Ollama
    const readyCoachMock = {
      status: "ready",
      enabled: true,
      pick: "A",
      steps: ["挂任务：禁忌序列", "点英雄技能"],
      reason: "优先启动任务进度并打满费用",
      latencyMs: 410,
      model: "qwen2.5:3b",
    };    state.windowManager.send("overlay:ai-coach", readyCoachMock);
    state.windowManager.sendTrackerSide("player", "overlay:ai-coach", readyCoachMock);
    await new Promise((r) => setTimeout(r, 100));
    const pCoachReadyDom = await pWin.webContents.executeJavaScript(`(() => {
      const card = document.getElementById('trackerCoachCard');
      return {
        visible: Boolean(card && !card.hidden),
        isReady: Boolean(card && card.classList.contains('ready')),
        hasRefresh: Boolean(card && card.querySelector("[data-action='refresh-coach']")),
        stepCount: card ? card.querySelectorAll('.coach-order-step').length : 0,
        text: card ? card.textContent.trim() : '',
      };
    })()`);
    if (
      !pCoachReadyDom.visible ||
      !pCoachReadyDom.isReady ||
      !pCoachReadyDom.hasRefresh ||
      pCoachReadyDom.stepCount !== 2 ||
      !pCoachReadyDom.text.includes("AI 教练") ||
      !pCoachReadyDom.text.includes("挂任务") ||
      !pCoachReadyDom.text.includes("英雄技能")
    ) {
      throw new Error(`Player tracker AI Coach ready DOM mismatch: ${JSON.stringify(pCoachReadyDom)}`);
    }

    // 方案 C（模型自主提的方案）标题必须与 A/B 区分开
    const autoCoachMock = { ...readyCoachMock, pick: "C", steps: ["寒冰箭 解 3/2 海盗", "点英雄技能"] };
    state.windowManager.send("overlay:ai-coach", autoCoachMock);
    state.windowManager.sendTrackerSide("player", "overlay:ai-coach", autoCoachMock);
    await new Promise((r) => setTimeout(r, 100));
    const pCoachAutoDom = await pWin.webContents.executeJavaScript(`(() => {
      const card = document.getElementById('trackerCoachCard');
      return { text: card ? card.textContent.trim() : '' };
    })()`);
    if (!pCoachAutoDom.text.includes("AI 教练 · 自主方案")) {
      throw new Error(`AI Coach 方案C 标题应为「自主方案」: ${JSON.stringify(pCoachAutoDom)}`);
    }

    // Smoke check Discover -> Normal card switch on right-side player tracker
    const discoverCoachMock = {
      mode: "discover",
      status: "ready",
      enabled: true,
      choiceId: 77,
      pick: 2,
      cardName: "寒冰箭",
      reason: "低费直伤兼顾解场与抢血",
      latencyMs: 390,
      model: "qwen2.5:3b",
    };
    state.windowManager.send("overlay:ai-coach", discoverCoachMock);
    state.windowManager.sendTrackerSide("player", "overlay:ai-coach", discoverCoachMock);
    await new Promise((r) => setTimeout(r, 100));
    const pCoachDiscoverDom = await pWin.webContents.executeJavaScript(`(() => {
      const card = document.getElementById('trackerCoachCard');
      return {
        visible: Boolean(card && !card.hidden),
        isDiscover: Boolean(card && card.classList.contains('discover')),
        text: card ? card.textContent.trim() : '',
      };
    })()`);
    if (
      !pCoachDiscoverDom.visible ||
      !pCoachDiscoverDom.isDiscover ||
      !pCoachDiscoverDom.text.includes("AI 发现") ||
      !pCoachDiscoverDom.text.includes("推荐选第 2 张 · 寒冰箭")
    ) {
      throw new Error(`Player tracker AI Discover DOM mismatch: ${JSON.stringify(pCoachDiscoverDom)}`);
    }

    state.windowManager.send("overlay:ai-coach", readyCoachMock);
    state.windowManager.sendTrackerSide("player", "overlay:ai-coach", readyCoachMock);
    await new Promise((r) => setTimeout(r, 80));
    const pCoachBackDom = await pWin.webContents.executeJavaScript(`(() => {
      const card = document.getElementById('trackerCoachCard');
      return {
        isReady: Boolean(card && card.classList.contains('ready')),
        isDiscover: Boolean(card && card.classList.contains('discover')),
      };
    })()`);
    if (!pCoachBackDom.isReady || pCoachBackDom.isDiscover) {
      throw new Error(`Player tracker Discover -> Normal switch mismatch: ${JSON.stringify(pCoachBackDom)}`);
    }

    const offlineCoachMock = {
      status: "offline",
      enabled: true,
      reason: "offline",
      model: "qwen2.5:3b",
    };
    state.windowManager.send("overlay:ai-coach", offlineCoachMock);
    state.windowManager.sendTrackerSide("player", "overlay:ai-coach", offlineCoachMock);
    await new Promise((r) => setTimeout(r, 100));
    const pCoachOffDom = await pWin.webContents.executeJavaScript(`(() => {
      const card = document.getElementById('trackerCoachCard');
      return {
        visible: Boolean(card && !card.hidden),
        isOffline: Boolean(card && card.classList.contains('offline')),
        text: card ? card.textContent.trim() : '',
      };
    })()`);
    if (
      !pCoachOffDom.visible ||
      !pCoachOffDom.isOffline ||
      !pCoachOffDom.text.includes("未连接") ||
      !pCoachOffDom.text.includes("禁忌序列")
    ) {
      throw new Error(`Player tracker AI Coach offline DOM mismatch: ${JSON.stringify(pCoachOffDom)}`);
    }

    state.parser.feedLine("D 11:47:49.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=899 tag=ZONE value=SECRET");
    await state.windowManager.setMode("mini", { inactive: true });

    // Inject my-turn combat board state for tactical lethal + 9-card mill warning check
    const tacticalSmokeLines = [
      "D 11:47:50.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=CURRENT_PLAYER value=1",
      "D 11:47:50.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=RESOURCES value=6",
      "D 11:47:50.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=RESOURCES_USED value=0",
      "D 11:47:50.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=66 tag=HEALTH value=30",
      "D 11:47:50.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=66 tag=DAMAGE value=22",
      "D 11:47:50.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=900 CardID=BE_855",
      "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
      "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=MINION",
      "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY",
      "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=ATK value=5",
      "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=HEALTH value=5",
      "D 11:47:50.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=901 CardID=CORE_CS2_029",
      "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
      "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=SPELL",
      "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
      "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=COST value=4",
      "D 11:47:50.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=902 CardID=BE_558",
      "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
      "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
      "D 11:47:50.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=903 CardID=BE_558",
      "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
      "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
      "D 11:47:50.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=904 CardID=BE_558",
      "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
      "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
      "D 11:47:50.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=905 CardID=BE_558",
      "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
      "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
      "D 11:47:50.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=906 CardID=BE_558",
      "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
      "D 11:47:50.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
    ];
    for (const line of tacticalSmokeLines) {
      state.parser.feedLine(line);
    }
    flushTrackerPush();
    await new Promise((r) => setTimeout(r, 150));

    const tacMiniDom = await win.webContents.executeJavaScript(`(() => ({
      visible: !document.getElementById('miniTacticalBadge')?.hidden,
      text: document.getElementById('miniTacticalBadge')?.textContent?.trim() || '',
      isLethal: document.getElementById('miniTacticalBadge')?.classList.contains('lethal') || false,
    }))()`);
    if (!tacMiniDom.visible || !tacMiniDom.isLethal || !tacMiniDom.text.includes("斩杀") || !tacMiniDom.text.includes("9张")) {
      throw new Error(`Tactical mini badge mismatch: ${JSON.stringify(tacMiniDom)}`);
    }

    await win.webContents.executeJavaScript(`document.getElementById('miniTacticalBadge').click()`);
    await new Promise((r) => setTimeout(r, 180));
    const tacBarDom = await win.webContents.executeJavaScript(`(() => ({
      barVisible: !document.getElementById('tacticalBar')?.hidden,
      stepsVisible: !document.getElementById('tacticalStepsBox')?.hidden,
      stepsText: document.getElementById('tacticalStepsBox')?.textContent?.trim() || '',
      warnText: document.getElementById('tacticalWarnings')?.textContent?.trim() || '',
      coachBtnHidden: Boolean(document.getElementById('aiCoachBtn')?.hidden),
    }))()`);
    if (
      !tacBarDom.barVisible ||
      !tacBarDom.stepsVisible ||
      !tacBarDom.stepsText.includes("火球术") ||
      !tacBarDom.warnText.includes("9张防爆牌") ||
      !tacBarDom.coachBtnHidden
    ) {
      throw new Error(`Tactical bar/steps DOM mismatch: ${JSON.stringify(tacBarDom)}`);
    }
    const pCoachLethalDom = await pWin.webContents.executeJavaScript(`(() => {
      const card = document.getElementById('trackerCoachCard');
      return {
        visible: Boolean(card && !card.hidden),
        isLethal: Boolean(card && card.classList.contains('lethal')),
        text: card ? card.textContent.trim() : '',
      };
    })()`);
    if (
      !pCoachLethalDom.visible ||
      !pCoachLethalDom.isLethal ||
      !pCoachLethalDom.text.includes("可斩杀") ||
      !pCoachLethalDom.text.includes("火球术") ||
      pCoachLethalDom.text.includes("AI 教练")
    ) {
      throw new Error(`Player tracker lethal card DOM mismatch: ${JSON.stringify(pCoachLethalDom)}`);
    }
    await state.windowManager.setMode("mini", { inactive: true });

    state.parser.feedLine("D 11:47:59.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=PlayerOne#1234 tag=PLAYSTATE value=WON");
    state.parser.feedLine("D 11:47:59.1000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=OpponentAI tag=PLAYSTATE value=LOST");
    for (let i = completeIdx; i < trackerLines.length; i++) {
      state.parser.feedLine(trackerLines[i]);
    }
    flushTrackerPush();
    const afterEnd = buildTrackerState();
    if (afterEnd.active) {
      throw new Error("Expected tracker state active=false after STATE=COMPLETE");
    }

    const smokeStats = state.matchHistory ? state.matchHistory.getStats() : null;
    if (
      !smokeStats ||
      smokeStats.today.wins !== 1 ||
      smokeStats.recent.length !== 1 ||
      smokeStats.recent[0].oppArchetype !== "星舰法"
    ) {
      throw new Error(`MatchHistory smoke check failed: ${JSON.stringify(smokeStats)}`);
    }

    await new Promise((r) => setTimeout(r, 150));
    const statsMiniDom = await win.webContents.executeJavaScript(`(() => ({
      miniText: document.getElementById('miniStatsBtn')?.textContent?.trim() || '',
    }))()`);
    if (!statsMiniDom.miniText.includes("今日 1胜0负 100%")) {
      throw new Error(`Expected mini stats badge '今日 1胜0负 100%', got '${statsMiniDom.miniText}'`);
    }

    await win.webContents.executeJavaScript(`document.getElementById('miniStatsBtn').click()`);
    await new Promise((r) => setTimeout(r, 200));
    const statsDrawerDom = await win.webContents.executeJavaScript(`(() => ({
      drawerVisible: !document.getElementById('statsDrawer')?.hidden,
      kpiText: document.getElementById('statsKpiGrid')?.textContent?.trim() || '',
    }))()`);
    if (!statsDrawerDom.drawerVisible || !statsDrawerDom.kpiText.includes("100%")) {
      throw new Error(`Expected statsDrawer visible with 100% KPI, got ${JSON.stringify(statsDrawerDom)}`);
    }

    // Deviation review: drive one synthetic deviated turn through the real pipeline
    state.deviationTracker.reset();
    state.deviationTracker.onState({
      board: {
        active: true,
        isMyTurn: true,
        turn: 2,
        displayTurn: 1,
        availableMana: 3,
        friendlyMinions: [],
        opponentMinions: [],
        handCount: 1,
      },
      tactical: {
        active: true,
        isMyTurn: true,
        hasLethal: false,
        playSuggestion: {
          summary: "",
          steps: [],
          reason: "",
          plan: {
            plays: [{ cardId: "CS2_029", name: "火球术", cost: 4, isHeroPower: false }],
            useCoin: false,
            tradeSteps: [],
          },
        },
      },
    });
    state.deviationTracker.onCardPlayed({ cardId: "GAME_005", name: "幸运币", cost: 0, isCoinCard: true });
    state.deviationTracker.onCardPlayed({ cardId: "CS2_032", name: "烈焰风暴", cost: 7, isCoinCard: false });
    state.deviationTracker.onState({
      board: { active: true, isMyTurn: false, turn: 3, displayTurn: 2, availableMana: 3 },
      tactical: null,
    });
    state.deviationTracker.endGame({ result: "loss", turns: 4, fingerprint: "seed:smoke-dev" });

    const smokeDeviation = state.deviationTracker.getReport();
    if (
      !smokeDeviation ||
      smokeDeviation.games < 1 ||
      !smokeDeviation.heldMana ||
      smokeDeviation.heldMana.turns < 1
    ) {
      throw new Error(`Deviation report smoke check failed: ${JSON.stringify(smokeDeviation)}`);
    }

    await win.webContents.executeJavaScript(`document.getElementById('statsTabDeviation').click()`);
    await new Promise((r) => setTimeout(r, 300));
    const devPanelDom = await win.webContents.executeJavaScript(`(() => ({
      tabActive: document.getElementById('statsTabDeviation')?.classList.contains('active') || false,
      bodyVisible: !document.getElementById('statsDeviationBody')?.hidden,
      bodyText: document.getElementById('statsDeviationBody')?.textContent?.trim() || '',
    }))()`);
    if (
      !devPanelDom.tabActive ||
      !devPanelDom.bodyVisible ||
      !devPanelDom.bodyText.includes("偏差回合率") ||
      !devPanelDom.bodyText.includes("留手") ||
      !devPanelDom.bodyText.includes("火球术")
    ) {
      throw new Error(`Deviation panel DOM mismatch: ${JSON.stringify(devPanelDom)}`);
    }
    state.deviationTracker.clear();
    await win.webContents.executeJavaScript(`document.getElementById('statsTabOverview').click()`);
    await new Promise((r) => setTimeout(r, 150));

    state.matchHistory.deleteMatch(smokeStats.recent[0].id);
    pushStateToRenderer();
    await new Promise((r) => setTimeout(r, 120));
    const statsAfterDelete = await win.webContents.executeJavaScript(
      `document.getElementById('miniStatsBtn')?.textContent?.trim() || ''`
    );
    if (statsAfterDelete !== "今日 0场") {
      throw new Error(`Expected mini stats badge reset to '今日 0场', got '${statsAfterDelete}'`);
    }

    // 局后复盘（D40）：真实管线走一遍 —— 记录漏斩回合 → 单次请求（smoke 是离线 stub）
    // → 静默降级成本地兜底卡片 → 收起后缩回迷你条。
    state.postgameTracker.reset();
    const pgSnap = {
      active: true,
      isMyTurn: true,
      turn: 15,
      displayTurn: 8,
      mana: { avail: 8, max: 8 },
      availableMana: 8,
      me: { hp: 12, armor: 0, hand: [], minions: [] },
      opp: { hp: 5, armor: 0, minions: [] },
    };
    state.postgameTracker.onState({
      boardSnapshot: pgSnap,
      tactical: { hasLethal: true, lethalSteps: ["火球术打脸"] },
      coachState: null,
    });
    state.postgameTracker.onState({
      boardSnapshot: { ...pgSnap, isMyTurn: false },
      tactical: null,
      coachState: null,
    });
    const smokePostgameTurns = state.postgameTracker.endGame({ result: "loss" }).turns;
    if (!smokePostgameTurns.length) {
      throw new Error("Postgame tracker 应记下漏斩回合");
    }
    state.windowManager.setMode("expanded", { inactive: true });
    await state.coachController.startPostgameReview({
      turns: smokePostgameTurns,
      result: "loss",
      deckName: "任务法",
      oppClassZh: "星舰法",
    });
    pushStateToRenderer();
    await new Promise((r) => setTimeout(r, 220));
    const postgameDom = await win.webContents.executeJavaScript(`(() => {
      const card = document.getElementById('postgameCard');
      return {
        visible: Boolean(card && !card.hidden),
        title: document.getElementById('postgameTitle')?.textContent?.trim() || '',
        text: card ? card.textContent.trim() : '',
        items: card ? card.querySelectorAll('.postgame-item').length : 0,
      };
    })()`);
    if (
      !postgameDom.visible ||
      !postgameDom.title.includes("局后复盘") ||
      !postgameDom.title.includes("本地") ||
      !postgameDom.text.includes("T8") ||
      postgameDom.items < 1
    ) {
      throw new Error(`Postgame card DOM mismatch: ${JSON.stringify(postgameDom)}`);
    }
    await win.webContents.executeJavaScript(`document.getElementById('postgameDismissBtn').click()`);
    await new Promise((r) => setTimeout(r, 220));
    const postgameAfter = await win.webContents.executeJavaScript(`(() => ({
      cardHidden: Boolean(document.getElementById('postgameCard')?.hidden),
      miniVisible: !document.getElementById('miniBar')?.hidden,
    }))()`);
    if (!postgameAfter.cardHidden || !postgameAfter.miniVisible) {
      throw new Error(`Postgame dismiss should hide card and collapse to mini: ${JSON.stringify(postgameAfter)}`);
    }

    console.log(
      `[SMOKE] PASS: icons PNG+ICO decoded OK | log.config merge OK | preload OK | MULLIGAN panel stayed mini + strip ${mulliganStripDom.count} slots (panel deduped: ${domCheck.cardCount} cards, hint=${domCheck.hintVisible}, override -> ${domAfterOverride.cardCount} cards) | SendChoices collapsed | Tracker player=${playerDom.rows} rows, opp=${oppDom.rows} played & ${oppDom.handBadges.length} hand (${oppDom.handBadges.join(",")}) | Secret candidates (${secretDom.cands[0]}) -> triggered (${secretAfterDom.text}) | Discover strip (${stripDom.count} slots @ ${stripBounds.width}x${stripBounds.height}) + deck-only/rewind | Play suggestion & Tactical lethal/mill warn OK | Stats recorded & deleted | Deviation review OK | Postgame review OK (${postgameDom.items} 条, 本地兜底) | hotkey=${state.hotkeyRegistered ? "registered" : "busy-nonfatal"}`
    );
    clearTimeout(failsafe);
    try {
      fs.rmSync(smokeTempDir, { recursive: true, force: true });
    } catch {
      // Ignore temp cleanup errors
    }
    app.exit(0);
  } catch (err) {
    clearTimeout(failsafe);
    console.error("[SMOKE] FAIL:", err && err.stack ? err.stack : err);
    try {
      if (smokeTempDir) fs.rmSync(smokeTempDir, { recursive: true, force: true });
    } catch {
      // Ignore
    }
    app.exit(1);
  }
}

app.whenReady().then(async () => {
  const userDataDir = app.getPath("userData");
  state.configStore = new ConfigStore(path.join(userDataDir, "config.json"));
  // 个人关注牌名（D12）：改完需重启，与 localDataDir 一致。
  state.trackerEngine.setFocusCards(state.configStore.get("focusCards"));
  state.matchHistory = new MatchHistoryStore(path.join(userDataDir, "match-history.json"));
  state.deviationTracker = new DeviationTracker({
    filePath: path.join(userDataDir, "deviation-log.jsonl"),
  });
  // 局后复盘只活在内存里（每局一份），不落盘：下一局 game:create 直接丢。
  state.postgameTracker = new PostgameReviewTracker();
  state.ollamaClient = new OllamaClient({
    baseUrl: state.configStore.get("aiCoachUrl"),
    model: state.configStore.get("aiCoachModel"),
    fetchImpl: CLI.smokeTest
      ? async () => {
          throw new Error("smoke offline stub");
        }
      : null,
  });
  state.coachController = new CoachController({
    configStore: state.configStore,
    ollamaClient: state.ollamaClient,
    autoDelayMs: CLI.smokeTest ? 600000 : 600,
    discoverDelayMs: CLI.smokeTest ? 600000 : 120,
    onStateChange: (coachState) => {
      if (state.windowManager) {
        state.windowManager.send("overlay:ai-coach", coachState);
        state.windowManager.sendTrackerSide("player", "overlay:ai-coach", coachState);
      }
    },
  });
  // 兄弟仓库本地 payload 目录：显式配置优先，否则按默认布局探测；smoke 不碰真实仓库。
  const localDirs = CLI.smokeTest
    ? []
    : state.configStore.get("localDataDir")
      ? [state.configStore.get("localDataDir")]
      : defaultLocalDataDirs();
  state.dataClient = new DataClient({
    origin: SITE_ORIGIN,
    cacheDir: path.join(userDataDir, "data-cache"),
    // Read-only consumption of the sibling scraper repo. An explicit
    // `localDataDir` config wins; otherwise probe the default sibling layout.
    // Smoke stays hermetic: no probing of the real repo during tests.
    localSourceDirs: localDirs,
  });
  // 卡牌效果文本只用于 AI 教练 Prompt，缺文件就是空 Map（教练退化成只看身材），绝不阻塞启动。
  const cardText = localDirs.length
    ? loadCardTextIndex({ dirs: localDirs })
    : { map: new Map(), baseStats: new Map() };
  state.cardTextIndex = cardText.map;
  // 站点 dbf-map 没有攻击力/生命值，AI 教练的「5/6(原3/4)」差量提示要靠印刷值。
  // dbf-map 是异步加载的，这里先存着，等 loadOnlineData 拉完再补（见 applyCardBaseStats）。
  state.cardBaseStats = cardText.baseStats || new Map();

  state.windowManager = new WindowManager({
    configStore: state.configStore,
    preloadPath: path.join(__dirname, "preload.js"),
    htmlPath: path.join(__dirname, "../renderer/index.html"),
    smokeTest: CLI.smokeTest,
  });
  state.windowManager.setModeChangeListener(() => {
    pushStateToRenderer();
  });

  registerIpcHandlers();
  setupParserEvents();
  state.windowManager.create();
  state.windowManager.createTrackers(path.join(__dirname, "../renderer/tracker.html"));
  state.windowManager.createSlotStrip(path.join(__dirname, "../renderer/slotStrip.html"));
  registerHotkey();

  if (CLI.smokeTest) {
    await runSmokeTest();
    return;
  }

  setupTray();
  setupLogWatcher();
  await loadOnlineData({ force: false });
  setupLocalDataWatcher();
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  if (state.coachController) state.coachController.dispose();
  if (state.watcher) state.watcher.stop();
  if (state.decksWatcher) state.decksWatcher.stop();
  if (state.localDataTimer) clearInterval(state.localDataTimer);
});

app.on("window-all-closed", (e) => {
  // Keep alive in system tray unless smoke test or explicit quit
  if (!CLI.smokeTest) {
    e.preventDefault();
  }
});
