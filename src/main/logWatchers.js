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
      state.decksWatcherStatus = st;
      onStateChange();
    });
    state.decksWatcher.on("file-change", ({ filePath, reason }) => {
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
  }

  state.watcher.on("line", (line) => {
    state.parser.feedLine(line);
  });

  state.watcher.on("status", (st) => {
    state.watcherStatus = st;
    onStateChange();
  });

  state.watcher.on("file-change", ({ filePath, reason }) => {
    if (reason === "rotated" || reason === "truncated") {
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

  state.watcher.start();
  return { watcher: state.watcher, decksWatcher: state.decksWatcher || null };
}

/**
 * 退出时停表。`main.js` 的 `will-quit` 只留一句调用。
 */
function stopLogWatchers(state) {
  if (state.watcher) state.watcher.stop();
  if (state.decksWatcher) state.decksWatcher.stop();
}

module.exports = { setupLogWatchers, stopLogWatchers };
