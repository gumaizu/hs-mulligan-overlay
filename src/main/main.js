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
const { CoachController } = require("./coachController");
// D83：本地 7B / Gemini 云端两条通道的装配与 `.env.local` 加载都在这里。
const { loadLocalEnv, createCoachClients } = require("./coachClients");

// D83：仓库根 `.env.local`（已进 `.gitignore`）只补 `process.env` 空缺，缺失静默。
loadLocalEnv();
const setupTray = require("./tray");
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
// D74：离线复盘装配（目录收集 + 卡表索引 + core 扫描）。
const { createReplayAudit } = require("./replayAudit");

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
  ollamaClient: null,
  cloudClient: null,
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
});

// D74：冒烟不碰真实机器（不查注册表/进程、不扫真实日志）。
const { auditReplay } = createReplayAudit({
  state,
  smokeTest: CLI.smokeTest,
  watchFile: CLI.watchFile,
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

/**
 * 贴牌条落位：实现在 `./windowRestore`（D49）。
 * 这个包装只为保持 `main.js` 内部调用点不变，不承载任何业务判断。
 */
function syncSlotStrip() {
  windowRestore.syncSlotStrip();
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
  // D75：卡组画像（速度标签 / 核心牌）随卡组一起重算；playbooks 只是可选覆盖层。
  const deck = state.selectedDeckFull;
  state.deckProfile = buildDeckProfile({
    deck,
    cardIdIndex: state.dataClient ? state.dataClient.cardIdIndex : null,
    dbfIdIndex: state.dataClient ? state.dataClient.dbfIdIndex : null,
    cardTextIndex: state.cardTextIndex || null,
    playbook: findPlaybook(state.playbooks, {
      deckName: deck ? deck["卡组原型"] : "",
      deckArchetype: deck ? deck["卡组原型"] : "",
      deckClass: deck ? deck["职业"] : "",
    }),
  });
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
  pushPanelState();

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
      pushPanelState();
    }
    flushTrackerPush();
  } catch (err) {
    state.dataStatus = {
      ...state.dataStatus,
      loading: false,
      error: err ? err.message : String(err),
    };
    pushPanelState();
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
    syncSlotStrip,
    pushPanelState,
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
    onStateChange: () => pushPanelState(),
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
  const userDataDir = app.getPath("userData");
  state.configStore = new ConfigStore(path.join(userDataDir, "config.json"));
  // 个人关注牌名（D12）：改完需重启，与 localDataDir 一致。
  state.trackerEngine.setFocusCards(state.configStore.get("focusCards"));
  state.matchHistory = new MatchHistoryStore(path.join(userDataDir, "match-history.json"));
  // D59：卡组攻略卡只读仓库里的示例/自定义 JSON；文件缺失或损坏一律空数组，不挡启动。
  state.playbooks = CLI.smokeTest
    ? []
    : loadPlaybooks(path.join(__dirname, "..", "..", "data", "playbooks.json"));
  const clients = createCoachClients({ configStore: state.configStore, smokeTest: CLI.smokeTest });
  state.ollamaClient = clients.ollamaClient;
  state.cloudClient = clients.cloudClient;
  state.coachController = new CoachController({
    configStore: state.configStore,
    ollamaClient: state.ollamaClient,
    cloudClient: state.cloudClient,
    userDataDir,
    autoDelayMs: CLI.smokeTest ? 600000 : 600,
    discoverDelayMs: CLI.smokeTest ? 600000 : 120,
    onStateChange: (coachState) => {
      if (state.windowManager) {
        state.windowManager.sendTrackerSide("player", "coach:state", coachState);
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
    smokeTest: CLI.smokeTest,
  });

  registerIpcHandlers();
  setupParserEvents();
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
      helpers: { flushTrackerPush, buildTrackerState, pushPanelState },
      fixturePaths: {
        coinMulligan: path.join(__dirname, "../../scripts/fixtures/sample_coin_mulligan.log"),
        trackerGame: path.join(__dirname, "../../scripts/fixtures/sample_tracker_game.log"),
        decksLog: path.join(__dirname, "../../scripts/fixtures/sample_decks.log"),
      },
    });
    return;
  }

  // D72：托盘不再需要 shell / SITE_ORIGIN（「打开站点」已删），只传它真正用到的依赖。
  setupTray(state, {
    app,
    Menu,
    Tray,
    nativeImage,
    ICON_PATH,
    flushTrackerPush,
    loadOnlineData,
  });
  setupLogWatcher();
  await loadOnlineData({ force: false });
  setupLocalDataWatcher();
  // D56：启动即预热，把冷启动加载（实测 36.7s 加载 / 72s 首个请求）挪到玩家还没进对局的时候。
  // 纯后台、不 await：失败静默，绝不阻塞启动。
  if (state.ollamaClient) {
    state.ollamaClient.warmup().catch(() => {});
  }
  // 云端没有权重加载，只在配好密钥时记一笔，方便真机确认走的是哪条通道。
  if (state.cloudClient && state.cloudClient.configured) {
    state.cloudClient.warmup().catch(() => {});
  }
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
