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
  net,
  screen,
  Tray,
} = require("electron");

const { SITE_ORIGIN, CLASS_COLORS } = require("../core/constants");
const { trailingThrottle } = require("../core/throttle");
const { inspectLogConfig, ensurePowerLogConfig } = require("../core/logConfig");
const { locateLogsDir } = require("../core/logLocator");
const { PowerLogWatcher } = require("../core/logWatcher");
const { PowerLogParser, liveIntelAdapter } = require("../core/powerParser");
const { DataClient } = require("../core/dataClient");
const {
  MetaFeedClient,
  resolveStateMetaMatch,
  buildMulliganMetaHint,
} = require("../core/metaFeedClient");
const { OpponentRadarClient } = require("../core/opponentRadarClient");
const { detectOpponentArchetype } = require("../core/opponentDetector");
const { evaluateThreatAlert } = require("../core/threatAlert");
const { buildCardNameIndex } = require("../core/combatInsights");
const { defaultCandidateDirs: defaultLocalDataDirs } = require("../core/localDataSource");
const { loadCardTextIndexAsync } = require("../core/cardTextIndex");
const { loadPlaybooks, resolvePlaybookHints, findPlaybook } = require("../core/deckPlaybook");
const { buildDeckProfile } = require("../core/deckProfile");
const { createPlaybookHint } = require("./playbookHint");
const {
  DecksLogParser,
  matchDeckByCode,
  matchDeckByClassAndHand,
} = require("../core/deckDetector");
const { TrackerEngine } = require("../core/trackerEngine");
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
// D83：本地 7B / Gemini 云端两条通道的装配与 `.env.local` 加载都在这里。
const { shouldWarmupOllama } = require("./coachClients");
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
const { createBlunderLoop } = require("./blunderWiring");
const { setupHub, disposeHub } = require("./hubBootstrap");
// D74：离线复盘装配（目录收集 + 卡表索引 + core 扫描）。
const { createReplayAudit } = require("./replayAudit");
const { applyLoopbackProxyBypass, bindCloseGuard } = require("./desktopGuards");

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
applyLoopbackProxyBypass(app);

if (!CLI.smokeTest) prepareUserData({ app });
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
  metaFeedClient: null,
  opponentRadarClient: null,
  parser: new PowerLogParser(),
  decksParser: new DecksLogParser(),
  trackerEngine: new TrackerEngine({ origin: SITE_ORIGIN }),
  watcher: null,
  decksWatcher: null,
  tray: null,
  trackerHotkeyRegistered: false,
  logConfigPath: undefined, // default real path unless overridden in smoke test
  logConfigStatus: null,
  logsLocator: null,
  watcherStatus: { status: "init", logsDir: null, filePath: null },
  decksWatcherStatus: { status: "init", logsDir: null, filePath: null },
  selectedDeckFull: null,
  dataStatus: { loading: true, error: null, syncedAt: null, deckCount: 0, cardIndexSize: 0 },
  mulliganAdvice: null,
  // D86：起手 AI 结论（逐张留换 + 锚点），只用于贴牌条覆盖显示，不参与任何统计。
  mulliganAi: null,
  deckOverview: null,
  manualDeckOverrideInGame: false,
  autoMatch: null,
  recentDecksLogMatch: null,
  pendingDecksLogPayload: null,
  matchHistory: null,
  ollamaClient: null,
  cloudClient: null,
  coachController: null,
  blunderLoop: null,
  lastOppArchetype: null,
  lastOppRadarSlug: null,
  _radarCatalogCache: null,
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

function resolveOpponentRadar(snapshot) {
  if (!snapshot || !snapshot.active || !snapshot.opponent || !state.opponentRadarClient) return null;
  const radarDecks = state.opponentRadarClient.getDecks();
  if (!radarDecks.length) return null;

  const opp = snapshot.opponent;
  const revealed = [
    ...(Array.isArray(opp.playedCards) ? opp.playedCards : []),
    ...(Array.isArray(opp.hand) ? opp.hand.filter((h) => h && h.name && !h.isCreated) : []),
  ];
  const detection = detectOpponentArchetype({
    oppClassZh: opp.classZh || snapshot.opponentClassZh || "",
    revealedCards: revealed,
    radarDecks,
  });

  const cardIdIndex = state.dataClient && state.dataClient.cardIdIndex ? state.dataClient.cardIdIndex : null;
  const textSize = state.cardTextIndex ? state.cardTextIndex.size : 0;
  const cardSize = cardIdIndex ? cardIdIndex.size : 0;
  let cardCatalog = null;
  if (cardIdIndex && cardSize > 0) {
    const cached = state._radarCatalogCache;
    if (!cached || cached.cardSize !== cardSize || cached.textSize !== textSize) {
      state._radarCatalogCache = {
        cardSize,
        textSize,
        catalog: buildCardNameIndex({
          cardIdIndex,
          cardTextIndex: { map: state.cardTextIndex, baseStats: state.cardBaseStats },
        }),
      };
    }
    cardCatalog = state._radarCatalogCache.catalog;
  }

  const mana = snapshot.boardSnapshot && snapshot.boardSnapshot.mana;
  return evaluateThreatAlert({
    detection,
    oppMaxMana: mana ? mana.oppMax : 0,
    oppHand: opp.hand || [],
    oppPlayedCards: opp.playedCards || [],
    cardCatalog,
  });
}

const { buildTrackerState, flushTrackerPush, scheduleTrackerPush } = createTrackerPush({
  state,
  CLASS_COLORS,
  buildTacticalState,
  withPosture,
  resolvePlaybookHint: state.resolvePlaybookHint,
  resolveMetaMatch: () => resolveStateMetaMatch(state),
  buildMulliganMetaHint,
  resolveOpponentRadar,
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
  applyDecksLogMatch: (payload) => applyDecksLogMatch(payload),
  // P1：数据加载诊断走 stderr（运行时重定向到日志文件，避免 stdout 管道 EPIPE）。
  diag: (reason, detail) => {
    try {
      process.stderr.write(`[data-diag] ${reason}${detail ? ` ${detail}` : ""}\n`);
    } catch {
      // 诊断日志绝不阻塞主流程
    }
  },
});

const { selectDeckByCode, applyDecksLogMatch, maybeApplyPowerFallback } = createDeckSelection({
  state,
  matchDeckByCode,
  matchDeckByClassAndHand,
  recomputeMulliganAdvice,
  pushPanelState,
});

// D73：面板态只发我方记牌窗（主窗已下线，没有第二个消费者了）。
function pushPanelState() {
  if (state.windowManager) {
    state.windowManager.sendTrackerSide("player", "panel:state", buildPanelState());
  }
  syncSlotStrip();
}

// D90：高频 update 走 100ms trailing 合并，显式事件仍同步推送。
const schedulePanelState = trailingThrottle(() => pushPanelState(), 100);

/**
 * 贴牌条落位：实现在 `./windowRestore`（D49）。
 * 这个包装只为保持 `main.js` 内部调用点不变，不承载任何业务判断。
 */
function syncSlotStrip() {
  windowRestore.syncSlotStrip();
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
    syncSlotStrip,
    pushPanelState,
    maybeApplyPowerFallback,
    buildTrackerState,
    buildTacticalState,
    resolveMetaMatch: () => resolveStateMetaMatch(state),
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
    customLogsDir: (state.bootLogs && state.bootLogs.logsDir) || state.configStore.get("customLogsDir"),
    onStateChange: () => schedulePanelState(),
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
  state.dataClient = new DataClient({
    origin: SITE_ORIGIN,
    cacheDir: path.join(userDataDir, "data-cache"),
    // Read-only consumption of the sibling scraper repo. An explicit
    // `localDataDir` config wins; otherwise probe the default sibling layout.
    // Smoke stays hermetic: no probing of the real repo during tests.
    localSourceDirs: localDirs,
    // P1：留牌数据 / dbf-map 与云端教练共用 Electron `net.fetch`（走系统代理）。
    // smoke 下 `cloudFetch` 为 null，DataClient 回退 `globalThis.fetch`，单测仍可 mock。
    fetchImpl: cloudFetch || undefined,
  });
  state.metaFeedClient = new MetaFeedClient({
    cacheFile: path.join(userDataDir, "meta-feed-cache.json"),
    fetchImpl: cloudFetch || undefined,
  });
  state.opponentRadarClient = new OpponentRadarClient({
    cacheFile: path.join(userDataDir, "opponent-radar-cache.json"),
    fetchImpl: cloudFetch || undefined,
  });
  state.blunderLoop = createBlunderLoop({
    state,
    userDataDir,
    smokeTest: CLI.smokeTest,
    cloudFetch,
    resolveMetaMatch: () => resolveStateMetaMatch(state),
    flushTrackerPush,
  });
  state.cardTextIndex = new Map();
  state.cardBaseStats = new Map();

  state.windowManager = new WindowManager({
    configStore: state.configStore,
    preloadPath: path.join(__dirname, "preload.js"),
    slotStripHtmlPath: path.join(__dirname, "../renderer/slotStrip.html"),
    smokeTest: CLI.smokeTest,
  });
  const _st = state.windowManager.sendTracker.bind(state.windowManager);
  state.windowManager.sendTracker = (c, p) => { if (c === "tracker:state" && p) p.overlayIntel = liveIntelAdapter.getSnapshot(); return _st(c, p); };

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
  // 全量卡表延后到建窗与托盘就绪之后再异步读取（带磁盘签名缓存），绝不阻塞首屏。
  if (localDirs.length) {
    setImmediate(() => {
      loadCardTextAsync({ dirs: localDirs, cacheDir: path.join(userDataDir, "data-cache") }).catch(() => {});
    });
  }
  // 本地/磁盘缓存先行渲染 UI，远端静默后台同步，不卡主启动链路。
  hydrateInitialData()
    .then((hydrated) => loadOnlineData({ force: false, silent: hydrated }))
    .catch(() => {});
  state.metaFeedClient.hydrateFromCache();
  state.metaFeedClient
    .load()
    .then(() => {
      pushPanelState();
      flushTrackerPush();
    })
    .catch(() => {});
  state.opponentRadarClient.hydrateFromCache();
  state.opponentRadarClient
    .load()
    .then(() => {
      flushTrackerPush();
    })
    .catch(() => {});
  // 云端已配好时跳过启动期本地 Ollama 7B 预热，避免无谓拉起 5GB 权重导致显存/内存卡顿。
  if (shouldWarmupOllama({ ollamaClient: state.ollamaClient, cloudClient: state.cloudClient })) {
    state.ollamaClient.warmup().catch(() => {});
  }
  // 云端没有权重加载，只在配好密钥时记一笔，方便真机确认走的是哪条通道。
  if (state.cloudClient && state.cloudClient.configured) {
    state.cloudClient.warmup().catch(() => {});
  }
});

app.on("will-quit", () => {
  disposeHub(state);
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
