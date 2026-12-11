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
const setupTray = require("./tray");
// D49：日志监听 / 全局热键 / 贴牌条落位各成一块，依赖全部显式注入（三份都不 require electron）。
const { setupLogWatchers, stopLogWatchers } = require("./logWatchers");
const { registerHotkeys, unregisterHotkeys } = require("./hotkeys");
const { createWindowRestore } = require("./windowRestore");
// D50：解析事件与 IPC 路由各成一块（同样零 electron 直接引用，依赖全注入）。
const { setupParserEvents: setupParserEventsModule } = require("./parserEvents");
const { registerIpcHandlers: registerIpcHandlersModule } = require("./ipcHandlers");

// D48：冒烟夹具与三段断言整段搬到 scripts/smoke/（主进程只剩一句调用）。
// 拆出去的文件不参与运行时代码路径，只在 --smoke-test 下被 require。
const runSmokeTest = require("../../scripts/smoke");
const seedSmokeFixtureData = require("../../scripts/smoke/fixtures");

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
  aiCoachHotkeyRegistered: false,
  // 贴牌条：上一帧的签名，用来避免每来一次 state 就重设窗口（会闪）。
  slotStripKey: null,
  // 当前贴在卡上的是哪一类（mulligan / discover），null = 没贴。
  // 主面板靠它判断「卡片数据是否已经在牌上」，从而避免重复渲染。
  slotStripKind: null,
};

// 贴牌条落位与显隐的唯一实现（D49）。state 是稳定引用，工厂只存不放。
const windowRestore = createWindowRestore({
  state,
  screen,
  buildStripData,
  layoutFor,
  computeStripFrame,
  clampFrameToBounds,
  COMPACT_STRIP_HEIGHT,
});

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
 * 当前该贴什么 / 贴牌条落位：实现在 `./windowRestore`（D49）。
 * 这两个包装只为保持 `main.js` 内部调用点不变，不承载任何业务判断。
 */
function resolveSlotStripData() {
  return windowRestore.resolveSlotStripData();
}

function syncSlotStrip() {
  windowRestore.syncSlotStrip();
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

/**
 * 解析事件装配：实现在 `./parserEvents`（D50）。
 */
function setupParserEvents() {
  setupParserEventsModule({
    state,
    applyDecksLogMatch,
    flushTrackerPush,
    scheduleTrackerPush,
    recomputeMulliganAdvice,
    resolveSlotStripData,
    syncSlotStrip,
    pushStateToRenderer,
    maybeApplyPowerFallback,
    buildTrackerState,
    buildTacticalState,
  });
}

/**
 * 日志监听装配：实现在 `./logWatchers`（D49）。
 * 这里只负责把「当前该用哪个目录、轮转后要重算什么」告诉它。
 */
function setupLogWatcher() {
  setupLogWatchers({
    state,
    inspectLogConfig,
    locateLogsDir,
    PowerLogWatcher,
    watchFile: CLI.watchFile,
    customLogsDir: state.configStore.get("customLogsDir"),
    onStateChange: () => pushStateToRenderer(),
    onRotate: () => recomputeMulliganAdvice(),
  });
}

/**
 * 全局热键：实现在 `./hotkeys`（D49）。
 */
function registerHotkey() {
  registerHotkeys({ state, globalShortcut, flushTrackerPush });
}

/**
 * IPC 路由：实现在 `./ipcHandlers`（D50）。
 */
function registerIpcHandlers() {
  registerIpcHandlersModule({
    ipcMain,
    dialog,
    shell,
    state,
    buildRendererState,
    buildTrackerState,
    selectDeckByCode,
    loadOnlineData,
    inspectLogConfig,
    ensurePowerLogConfig,
    locateLogsDir,
    pushStateToRenderer,
    flushTrackerPush,
  });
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
    await runSmokeTest({
      app,
      nativeImage,
      screen,
      state,
      ICON_PATH,
      ICON_ICO_PATH,
      smokeTempDir,
      seedSmokeFixtureData,
      // 这三只是 main 自己的内部函数，无法被 scripts/smoke 直接 require，只能显式传入
      helpers: { flushTrackerPush, buildTrackerState, pushStateToRenderer },
      fixturePaths: {
        coinMulligan: path.join(__dirname, "../../scripts/fixtures/sample_coin_mulligan.log"),
        trackerGame: path.join(__dirname, "../../scripts/fixtures/sample_tracker_game.log"),
        decksLog: path.join(__dirname, "../../scripts/fixtures/sample_decks.log"),
      },
    });
    return;
  }

  setupTray(state, {
    app,
    Menu,
    Tray,
    nativeImage,
    shell,
    ICON_PATH,
    SITE_ORIGIN,
    flushTrackerPush,
    loadOnlineData,
  });
  setupLogWatcher();
  await loadOnlineData({ force: false });
  setupLocalDataWatcher();
});

app.on("will-quit", () => {
  unregisterHotkeys(globalShortcut);
  if (state.coachController) state.coachController.dispose();
  stopLogWatchers(state);
  if (state.localDataTimer) clearInterval(state.localDataTimer);
});

app.on("window-all-closed", (e) => {
  // Keep alive in system tray unless smoke test or explicit quit
  if (!CLI.smokeTest) {
    e.preventDefault();
  }
});
