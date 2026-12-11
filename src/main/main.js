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
