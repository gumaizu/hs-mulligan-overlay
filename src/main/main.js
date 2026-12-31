"use strict";

const path = require("path");
const {
  app,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  net,
  screen,
  Tray,
} = require("electron");

const { CLASS_COLORS } = require("../core/constants");
const { trailingThrottle } = require("../core/throttle");
const { inspectLogConfig, ensurePowerLogConfig } = require("../core/logConfig");
const { locateLogsDir } = require("../core/logLocator");
const { PowerLogWatcher } = require("../core/logWatcher");
const { liveIntelAdapter } = require("../core/powerParser");
const {
  resolveStateMetaMatch,
  buildMulliganMetaHint,
} = require("../core/metaFeedClient");
const { defaultCandidateDirs: defaultLocalDataDirs } = require("../core/localDataSource");
const { loadCardTextIndexAsync } = require("../core/cardTextIndex");
const { loadPlaybooks, resolvePlaybookHints, findPlaybook } = require("../core/deckPlaybook");
const { buildDeckProfile } = require("../core/deckProfile");
const { createPlaybookHint } = require("./playbookHint");
const {
  matchDeckByCode,
  matchDeckByCardIds,
  matchDeckByClassAndHand,
} = require("../core/deckDetector");
const { MatchHistoryStore } = require("../core/matchHistory");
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
const { setupCoach } = require("./coachWiring");
const { loadPackagedEnv, resolveFactsPath, setupSingleInstance, prepareUserData } = require("./packagedEnv");
const { setupTray } = require("./tray");
// D49：日志监听 / 全局热键 / 贴牌条落位各成一块，依赖全部显式注入（三份都不 require electron）。
const { setupLogWatchers, stopLogWatchers } = require("./logWatchers");
const { registerHotkeys, unregisterHotkeys } = require("./hotkeys");
const { createWindowRestore } = require("./windowRestore");
// D50：解析事件与 IPC 路由各成一块（同样零 electron 直接引用，依赖全注入）。
const { setupParserEvents: setupParserEventsModule } = require("./parserEvents");
const { registerIpcHandlers: registerIpcHandlersModule } = require("./ipcHandlers");
// D51：渲染态 / 记牌推送 / 卡组选择三块。
const { createRendererState } = require("./rendererState");
const { createTrackerPush } = require("./trackerPush");
const { createDeckSelection } = require("./deckSelection");
const { createDataSync } = require("./dataSync");
const { setupHub, disposeHub } = require("./hubBootstrap");
// D74：离线复盘装配（目录收集 + 卡表索引 + core 扫描）。
const { createReplayAudit } = require("./replayAudit");
const { applyLoopbackProxyBypass, bindCloseGuard } = require("./desktopGuards");
const {
  parseCliArgs,
  prepareSmokeUserData,
  createInitialState,
  resolveOpponentRadar,
  writeDataDiag,
  initRuntimeClients,
  attachLiveIntelToTracker,
  startBackgroundWarmup,
} = require("./mainHelpers");

// D48：冒烟夹具与三段断言整段搬到 scripts/smoke/（主进程只剩一句调用）。
// 拆出去的文件不参与运行时代码路径，只在 --smoke-test 下被 require。
const runSmokeTest = require("../../scripts/smoke");
const seedSmokeFixtureData = require("../../scripts/smoke/fixtures");

// D43：托盘 / 窗口 / 桌面快捷方式共用一套图标资产（纯 Node 生成，零网络请求）。
// 旧的 16x16 data URL 在部分 Windows 托盘上会渲染成空白，换成 256x256 实体文件。
const ICON_PATH = path.join(__dirname, "../../assets/icon.png");
const ICON_ICO_PATH = path.join(__dirname, "../../assets/icon.ico");

const CLI = parseCliArgs(process.argv);
applyLoopbackProxyBypass(app);

if (!CLI.smokeTest) prepareUserData({ app });
// Isolate userData directory in smoke test so user's real config/cache is untouched
const smokeTempDir = CLI.smokeTest ? prepareSmokeUserData(app) : null;

const state = createInitialState();

setupSingleInstance({ app, smokeTest: CLI.smokeTest, onSecondInstance: () => { if (state.hub) state.hub.show(); } });
// 贴牌条落位与显隐的唯一实现（D49）。state 是稳定引用，工厂只存不放。
const windowRestore = createWindowRestore({
  state,
  screen,
  buildStripData,
  // D75：发现打分要当前盘面；用闭包延迟取，避开「贴牌条先建、记牌推送后建」的装配顺序。
  getTrackerSnapshot: () => buildTrackerState(),
  layoutFor,
  computeStripFrame,
  clampFrameToBounds,
  COMPACT_STRIP_HEIGHT,
});

// D51：渲染态 / 记牌推送 / 卡组选择三块（同样零 electron 直接引用，依赖全注入）。
// D73：主悬浮窗下线后只剩「我方记牌窗面板」一份投影，buildRendererState 改名 buildPanelState。
const rendererState = createRendererState({
  state,
  CLASS_COLORS,
  evaluateBoard,
  derivePosture,
  buildKeyTurnWarning,
  attachPosture,
});
const { buildPanelState, buildTacticalState, withPosture } = rendererState;

// D59 卡组攻略：出牌与发现共用同一个 resolver（装配在 playbookHint.js），匹配口径只有一处。
state.resolvePlaybookHint = createPlaybookHint({ state, resolvePlaybookHints }).resolvePlaybookHint;

const { buildTrackerState, flushTrackerPush, scheduleTrackerPush } = createTrackerPush({
  state,
  CLASS_COLORS,
  buildTacticalState,
  withPosture,
  resolvePlaybookHint: state.resolvePlaybookHint,
  resolveMetaMatch: () => resolveStateMetaMatch(state),
  buildMulliganMetaHint,
  resolveOpponentRadar: (snapshot) => resolveOpponentRadar(state, snapshot),
  intel: () => liveIntelAdapter.getSnapshot(),
  resolveBlunderReminder: (snap, radar) =>
    state.blunderLoop ? state.blunderLoop.resolveBlunderReminder(snap, radar) : null,
  onTrackerSnapshot: (snap, tac) => {
    if (state.blunderLoop) state.blunderLoop.onTrackerSnapshot(snap, tac);
  },
});

// D74：冒烟不碰真实机器（不查注册表/进程、不扫真实日志）。
const { auditReplay } = createReplayAudit({
  state,
  smokeTest: CLI.smokeTest,
  watchFile: CLI.watchFile,
});

const {
  recomputeMulliganAdvice,
  loadCardTextAsync,
  hydrateInitialData,
  loadOnlineData,
  stopDataSync,
  setupLocalDataWatcher,
} = createDataSync({
  state,
  evaluateMulligan,
  getDeckOverviewTips,
  buildDeckProfile,
  findPlaybook,
  loadCardTextIndexAsync,
  pushPanelState,
  flushTrackerPush,
  applyDecksLogMatch: (payload, signal) => applyDecksLogMatch(payload, signal),
  // P1：数据加载诊断走 stderr（运行时重定向到日志文件，避免 stdout 管道 EPIPE）。
  diag: writeDataDiag,
});

const { selectDeckByCode, applyDecksLogMatch, applyMemoryDeckMatch, maybeApplyPowerFallback } = createDeckSelection({
  state,
  matchDeckByCode,
  matchDeckByCardIds,
  matchDeckByClassAndHand,
  recomputeMulliganAdvice,
  pushPanelState,
});

// D73：面板态只发我方记牌窗（主窗已下线，没有第二个消费者了）。
// D90：高频 update 走 100ms trailing 合并；显式同步推送时先取消排队中的旧帧。
const schedulePanelState = trailingThrottle(() => pushPanelState(), 100);

function pushPanelState() {
  schedulePanelState.cancel();
  if (state.windowManager) {
    state.windowManager.sendTrackerSide("player", "panel:state", buildPanelState());
  }
  syncSlotStrip();
}

function syncSlotStrip() {
  windowRestore.syncSlotStrip();
}

function setupParserEvents() {
  setupParserEventsModule({
    state,
    applyDecksLogMatch,
    flushTrackerPush,
    scheduleTrackerPush,
    recomputeMulliganAdvice,
    syncSlotStrip,
    pushPanelState,
    maybeApplyPowerFallback,
    buildTrackerState,
    buildTacticalState,
    resolveMetaMatch: () => resolveStateMetaMatch(state),
  });
}

function setupLogWatcher() {
  setupLogWatchers({
    state,
    inspectLogConfig,
    locateLogsDir,
    PowerLogWatcher,
    watchFile: CLI.watchFile,
    customLogsDir: (state.bootLogs && state.bootLogs.logsDir) || state.configStore.get("customLogsDir"),
    onStateChange: () => schedulePanelState(),
    onRotate: () => {
      if (typeof state.onPowerLogRotate === "function") state.onPowerLogRotate();
      recomputeMulliganAdvice();
    },
  });
}

function registerHotkey() {
  const { toggleArenaDraftScan } = require("./arenaDraftOcr");
  registerHotkeys({
    state,
    globalShortcut,
    flushTrackerPush,
    onArenaDraftHotkey: () =>
      toggleArenaDraftScan({
        state,
        screen,
        syncSlotStrip,
        isForeground: () => !state.windowManager || state.windowManager._guardAllowsOverlay(),
      }),
  });
}

function registerIpcHandlers() {
  registerIpcHandlersModule({
    ipcMain,
    dialog,
    state,
    buildPanelState,
    buildTrackerState,
    selectDeckByCode,
    loadOnlineData,
    inspectLogConfig,
    ensurePowerLogConfig,
    locateLogsDir,
    pushPanelState,
    flushTrackerPush,
    auditReplay,
  });
}

app.whenReady().then(async () => {
  loadPackagedEnv({ app, smokeTest: CLI.smokeTest }); const userDataDir = app.getPath("userData");
  if (!CLI.smokeTest) {
    try { const st = inspectLogConfig(); if (st.exists && !st.arenaConfigured) ensurePowerLogConfig(st.path); } catch {}
  }
  state.configStore = new ConfigStore(path.join(userDataDir, "config.json"));
  // 个人关注牌名（D12）：改完需重启，与 localDataDir 一致。
  state.trackerEngine.setFocusCards(state.configStore.get("focusCards"));
  state.matchHistory = new MatchHistoryStore(path.join(userDataDir, "match-history.json"));
  // D59：卡组攻略卡只读仓库里的示例/自定义 JSON；文件缺失或损坏一律空数组，不挡启动。
  state.playbooks = CLI.smokeTest
    ? []
    : loadPlaybooks(path.join(__dirname, "..", "..", "data", "playbooks.json"));
  const cloudFetch =
    !CLI.smokeTest && net && typeof net.fetch === "function"
      ? (url, init) => net.fetch(url, init)
      : null;
  // D86：三客户端 + 控制器装配整体搬到 `coachWiring`（main.js 已顶到 20KB）。
  setupCoach({
    state,
    userDataDir,
    smokeTest: CLI.smokeTest,
    cloudFetch,
    onPanelChange: pushPanelState,
  });
  // 兄弟仓库本地 payload 目录：显式配置优先，否则按默认布局探测；smoke 不碰真实仓库。
  const localDirs = CLI.smokeTest
    ? []
    : state.configStore.get("localDataDir")
      ? [state.configStore.get("localDataDir")]
      : (app.isPackaged ? [resolveFactsPath({ app })] : defaultLocalDataDirs());
  initRuntimeClients({
    state,
    userDataDir,
    smokeTest: CLI.smokeTest,
    localDirs,
    cloudFetch,
    resolveMetaMatch: () => resolveStateMetaMatch(state),
    flushTrackerPush,
  });

  state.windowManager = new WindowManager({
    configStore: state.configStore,
    preloadPath: path.join(__dirname, "preload.js"),
    slotStripHtmlPath: path.join(__dirname, "../renderer/slotStrip.html"),
    smokeTest: CLI.smokeTest,
    onDisplayChange: () => {
      state.slotStripKey = null;
      syncSlotStrip();
    },
  });
  attachLiveIntelToTracker(state.windowManager, liveIntelAdapter);

  registerIpcHandlers();
  setupParserEvents();
  state.windowManager.createTrackers(path.join(__dirname, "../renderer/tracker.html"));
  registerHotkey();
  state.hub = setupHub({ app, ipcMain, state, userDataDir, smokeTest: CLI.smokeTest, flushTrackerPush, loadOnlineData, selectDeckByCode });
  bindCloseGuard({ app, state, isSmoke: CLI.smokeTest });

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
      helpers: { flushTrackerPush, buildTrackerState, pushPanelState },
      fixturePaths: {
        coinMulligan: path.join(__dirname, "../../scripts/fixtures/sample_coin_mulligan.log"),
        trackerGame: path.join(__dirname, "../../scripts/fixtures/sample_tracker_game.log"),
        decksLog: path.join(__dirname, "../../scripts/fixtures/sample_decks.log"),
      },
    });
    return;
  }

  // D94：唯一托盘由 setupHub 创建；这里只把旧悬浮窗控制项并入同一右键菜单。
  setupTray(state, { app, flushTrackerPush, loadOnlineData });
  require("./diagnosticsBridge").wireDiagnostics({ app, state, userDataDir });
  setupLogWatcher();
  setupLocalDataWatcher();
  startBackgroundWarmup({
    state,
    localDirs,
    userDataDir,
    loadCardTextAsync,
    hydrateInitialData,
    loadOnlineData,
    pushPanelState,
    flushTrackerPush,
  });
});

// before-quit 先于各窗口的 close，提前停止恢复和前台轮询。
app.on("before-quit", () => state.windowManager?.dispose());
app.on("before-quit", stopDataSync);

app.on("will-quit", () => {
  stopDataSync();
  schedulePanelState.cancel();
  if (state._trackerPushTimer) {
    clearTimeout(state._trackerPushTimer);
    state._trackerPushTimer = null;
  }
  require("./arenaDraftOcr").clearArenaDraftState(state);
  if (state.windowManager && typeof state.windowManager.dispose === "function") {
    state.windowManager.dispose();
  }
  disposeHub(state);
  unregisterHotkeys(globalShortcut);
  if (state.coachController) state.coachController.dispose();
  stopLogWatchers(state);
  if (state.localDataTimer) {
    clearInterval(state.localDataTimer);
    state.localDataTimer = null;
  }
});

app.on("window-all-closed", (e) => {
  // Keep alive in system tray unless smoke test or explicit quit
  if (!CLI.smokeTest) {
    e.preventDefault();
  }
});
