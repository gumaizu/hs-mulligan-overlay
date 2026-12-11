"use strict";

/**
 * 「复盘最近对局」的主进程装配（D74）。
 *
 * 只做三件事：把当前配置的日志目录收集起来、第一次点击时建一份本地卡表索引、
 * 把两者交给 `core/replayAuditScan`。判定与文案全在 core 里，这里不写业务。
 *
 * 本文件不 require electron（依赖全注入），可以在纯 Node 下用桩测。
 */
const path = require("path");
const { scanReplayLogs } = require("../core/replayAuditScan");
const { buildCardIdIndexFromLocal } = require("../core/cardTextIndex");

/**
 * @param {object} ctx
 * @param {object} ctx.state              主进程共享状态（读 watcherStatus / logsLocator / configStore）
 * @param {boolean} [ctx.smokeTest]       冒烟模式：不碰真实机器（不查注册表/进程、不扫真实日志）
 * @param {string} [ctx.watchFile]        `--watch-file` 显式指定的日志文件
 * @param {Function} [ctx.buildIndex]     卡表索引工厂（测试注入点）
 */
function createReplayAudit({ state, smokeTest = false, watchFile = null, buildIndex } = {}) {
  const build = typeof buildIndex === "function" ? buildIndex : buildCardIdIndexFromLocal;
  let cardIndex;

  /**
   * 候选日志目录，按当前配置现算、不缓存——玩家刚在设置里换了目录，下一次点击就该扫新目录。
   */
  function resolveAuditDirs() {
    if (smokeTest) return [];
    const dirs = [];
    const add = (d) => {
      if (d && !dirs.includes(d)) dirs.push(d);
    };
    add(state.watcherStatus && state.watcherStatus.logsDir);
    add(state.decksWatcherStatus && state.decksWatcherStatus.logsDir);
    add(state.logsLocator && state.logsLocator.logsDir);
    add(state.configStore ? state.configStore.get("customLogsDir") : null);
    if (watchFile) add(path.dirname(watchFile));
    return dirs;
  }

  /** 纯本地读盘 + 纯函数判定：零网络、零窗口、不碰 Ollama。 */
  function auditReplay() {
    if (cardIndex === undefined) {
      try {
        cardIndex = build({ dirs: smokeTest ? [] : null });
      } catch {
        cardIndex = null; // 卡表缺失仍可复盘，只是推荐侧信息少一些
      }
    }
    return scanReplayLogs({ dirs: resolveAuditDirs(), cardIdIndex: cardIndex });
  }

  return { auditReplay, resolveAuditDirs };
}

module.exports = { createReplayAudit };
