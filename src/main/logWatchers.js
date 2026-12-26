"use strict";

/**
 * 日志监听装配（D49）。
 *
 * 职责只有一件事：把 `Power.log` / `Decks.log` 的**定位 → 轮转/截断判定 → 增量行分发**
 * 串起来。定位策略（显式 `--watch-file` / 自定义目录 / 盘符枚举）与轮询节奏都留在这一处，
 * `main.js` 不再关心哪个文件用 250ms、哪个用 300ms。
 *
 * 依赖全部由外层注入（本文件不 require electron，也不 require 任何 core 模块），
 * 因此可以在纯 Node 环境下直接引用与桩测。
 */

const {
  createSceneSync,
  createAnimationTailGate,
  DEFAULT_TAIL_WINDOW_MS,
} = require("./logSyncGate");

/**
 * @param {object} ctx
 * @param {object} ctx.state                 主进程共享状态（写入 `watcher` / `decksWatcher` / `*Status`）
 * @param {Function} ctx.inspectLogConfig    核心：读 log.config 现状
 * @param {Function} ctx.locateLogsDir       核心：按盘符/自定义目录定位 Logs
 * @param {Function} ctx.PowerLogWatcher     核心：增量监听器构造器
 * @param {string|null} ctx.watchFile        `--watch-file` 显式路径（非空则不定位目录、不监听 Decks.log）
 * @param {string|undefined} ctx.customLogsDir 用户配置的 Logs 目录
 * @param {Function} ctx.onStateChange       状态变了要刷 UI（由外层决定刷哪些）
 * @param {Function} ctx.onRotate            文件轮转/截断后的补偿（重置解析器之外的重算）
 * @returns {{ watcher: object, decksWatcher: object|null }}
 */
function setupLogWatchers(ctx) {
  const {
    state,
    inspectLogConfig,
    locateLogsDir,
    PowerLogWatcher,
    watchFile,
    customLogsDir,
    onStateChange,
    onRotate,
  } = ctx;

  state.logConfigStatus = inspectLogConfig(state.logConfigPath);
  let lastPowerStatusKey = "";
  let lastDecksStatusKey = "";

  if (watchFile) {
    // 显式文件模式：从文件头读（要复现整局），轮询更密，不做目录重扫。
    state.watcher = new PowerLogWatcher({
      explicitFile: watchFile,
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
      // 只从最后一条「选卡组」锚点开始读，历史对局不用重放。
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
      const statusKey = `${(st && st.status) || ""}|${(st && st.filePath) || ""}`;
      if (statusKey === lastDecksStatusKey) return;
      lastDecksStatusKey = statusKey;
      state.decksWatcherStatus = st;
      onStateChange();
    });
    state.decksWatcher.on("file-change", ({ filePath, reason }) => {
      lastDecksStatusKey = null;
      // 轮转/截断后旧行号全失效，解析器必须清空，否则会拿错锚点。
      if (reason === "rotated" || reason === "truncated") {
        state.decksParser.reset();
      }
      state.decksWatcherStatus = {
        ...state.decksWatcherStatus,
        status: "watching",
        filePath,
      };
      onStateChange();
    });
    state.decksWatcher.start();

    // D98：LoadingScreen.log 双日志同步——GAMEPLAY → 大厅时触发切局清理。
    // 启动时先回读末尾 16KB 历史场景（静默不触发切局回调），确保中途进场/开工具也能识别竞技场对局。
    let seedingScene = true;
    state.sceneSync = createSceneSync({
      onLeaveGameplay: (info) => {
        if (!seedingScene && typeof state.onSceneLeaveGameplay === "function") {
          state.onSceneLeaveGameplay(info);
        }
      },
    });
    try {
      const loadingPath = require("path").join(state.logsLocator.logsDir, "LoadingScreen.log");
      if (require("fs").existsSync(loadingPath)) {
        const fsMod = require("fs");
        const st = fsMod.statSync(loadingPath);
        const readSize = Math.min(st.size, 16384);
        if (readSize > 0) {
          const fd = fsMod.openSync(loadingPath, "r");
          try {
            const buf = Buffer.alloc(readSize);
            fsMod.readSync(fd, buf, 0, readSize, st.size - readSize);
            for (const line of buf.toString("utf8").split(/\r?\n/)) {
              state.sceneSync.feedLine(line);
            }
          } finally {
            fsMod.closeSync(fd);
          }
        }
      }
    } catch {
      // 预热失败静默忽略，后续增量监听照常工作
    }
    seedingScene = false;
    state.loadingWatcher = new PowerLogWatcher({
      logsDir: state.logsLocator.logsDir,
      fileName: "LoadingScreen.log",
      startFromTail: true,
      pollIntervalMs: 300,
      rescanIntervalMs: 3000,
      tailAnchorRegex: null,
    });
    state.loadingWatcher.on("line", (line) => {
      state.sceneSync.feedLine(line);
    });
    state.loadingWatcher.start();

    // D98：动画尾门控——PowerTaskList 连锁期间合并高频盘面，安静 280ms 后只推最终态给教练。
    state.coachUpdateGate = createAnimationTailGate({
      windowMs: DEFAULT_TAIL_WINDOW_MS,
      onFlush: (payload) => {
        if (state.coachController && typeof state.coachController.onBoardUpdate === "function") {
          state.coachController.onBoardUpdate(payload);
        }
      },
    });
  }

  state.watcher.on("line", (line) => {
    state.parser.feedLine(line);
  });

  state.watcher.on("status", (st) => {
    const statusKey = `${(st && st.status) || ""}|${(st && st.filePath) || ""}`;
    if (statusKey === lastPowerStatusKey) return;
    lastPowerStatusKey = statusKey;
    state.watcherStatus = st;
    onStateChange();
  });

  state.watcher.on("file-change", ({ filePath, reason }) => {
    lastPowerStatusKey = null;
    if (reason === "rotated" || reason === "truncated") {
      if (state.coachUpdateGate && typeof state.coachUpdateGate.cancel === "function") {
        state.coachUpdateGate.cancel();
      }
      state.parser.reset();
      onRotate();
    }
    state.watcherStatus = {
      ...state.watcherStatus,
      status: "watching",
      filePath,
    };
    onStateChange();
  });

  // 热启动直接交给 PowerLogWatcher：原生查找子目录最新 Power.log，并按尾部 CREATE_GAME 锚点回溯一次；
  // 不预填 currentFile/offset，避免废掉原生 _attachFromRecentGame 或全量同步读大日志。
  state.watcher.start();
  return { watcher: state.watcher, decksWatcher: state.decksWatcher || null };
}

/**
 * 退出时停表。`main.js` 的 `will-quit` 只留一句调用。
 */
function stopLogWatchers(state) {
  if (state.watcher) state.watcher.stop();
  if (state.decksWatcher) state.decksWatcher.stop();
  if (state.loadingWatcher) state.loadingWatcher.stop();
  if (state.coachUpdateGate && typeof state.coachUpdateGate.cancel === "function") {
    state.coachUpdateGate.cancel();
  }
}

module.exports = { setupLogWatchers, stopLogWatchers };
