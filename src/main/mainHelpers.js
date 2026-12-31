"use strict";

/**
 * 主进程纯辅助与客户端装配（从 `main.js` 无损拆出，零 Electron 顶层依赖）。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const { SITE_ORIGIN } = require("../core/constants");
const { PowerLogParser } = require("../core/powerParser");
const { DecksLogParser } = require("../core/deckDetector");
const { TrackerEngine } = require("../core/trackerEngine");
const { DataClient } = require("../core/dataClient");
const { MetaFeedClient } = require("../core/metaFeedClient");
const { OpponentRadarClient } = require("../core/opponentRadarClient");
const { detectOpponentArchetype } = require("../core/opponentDetector");
const { evaluateThreatAlert } = require("../core/threatAlert");
const { buildCardNameIndex } = require("../core/combatInsights");
const { shouldWarmupOllama } = require("./coachClients");
const { createBlunderLoop } = require("./blunderWiring");
const { createMatchIdentity } = require("../core/matchIdentity");

function parseCliArgs(argv, env = process.env) {
  const args = argv.slice(1);
  let smokeTest = env.HS_SMOKE_TEST === "1";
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

function prepareSmokeUserData(app) {
  const smokeTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-overlay-smoke-"));
  app.setPath("userData", path.join(smokeTempDir, "userData"));
  return smokeTempDir;
}

function createInitialState() {
  return {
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
    matchIdentity: createMatchIdentity(),
    _trackerPushTimer: null,
    _refreshTrayMenu: null,
    aiCoachHotkeyRegistered: false,
    // 贴牌条：上一帧的签名，用来避免每来一次 state 就重设窗口（会闪）。
    slotStripKey: null,
    // 当前贴在卡上的是哪一类（mulligan / discover），null = 没贴。
    // 主面板靠它判断「卡片数据是否已经在牌上」，从而避免重复渲染。
    slotStripKind: null,
  };
}

function resolveOpponentRadar(state, snapshot) {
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

function writeDataDiag(reason, detail) {
  try {
    process.stderr.write(`[data-diag] ${reason}${detail ? ` ${detail}` : ""}\n`);
  } catch {
    // 诊断日志绝不阻塞主流程
  }
}

function initRuntimeClients({
  state,
  userDataDir,
  smokeTest,
  localDirs,
  cloudFetch,
  resolveMetaMatch,
  flushTrackerPush,
}) {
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
    smokeTest,
    cloudFetch,
    resolveMetaMatch,
    flushTrackerPush,
  });
  state.cardTextIndex = new Map();
  state.cardBaseStats = new Map();
}

function attachLiveIntelToTracker(windowManager, liveIntelAdapter) {
  const sendTracker = windowManager.sendTracker.bind(windowManager);
  windowManager.sendTracker = (channel, payload) => {
    if (channel === "tracker:state" && payload) {
      payload.overlayIntel = payload.active === false ? null : liveIntelAdapter.getSnapshot();
    }
    return sendTracker(channel, payload);
  };
}

function startBackgroundWarmup({
  state,
  localDirs,
  userDataDir,
  loadCardTextAsync,
  hydrateInitialData,
  loadOnlineData,
  pushPanelState,
  flushTrackerPush,
}) {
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
}

module.exports = {
  parseCliArgs,
  prepareSmokeUserData,
  createInitialState,
  resolveOpponentRadar,
  writeDataDiag,
  initRuntimeClients,
  attachLiveIntelToTracker,
  startBackgroundWarmup,
};
