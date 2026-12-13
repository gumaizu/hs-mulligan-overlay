"use strict";

/**
 * 轻量节流工具（实战性能优化 D90）。
 *
 * 两个纯函数，零 Electron / 零网络依赖，可在纯 Node 下桩测：
 *  - trailingThrottle：窗口内多次触发只保留最后一个定时器，到点补跑一次最新调用。
 *    复杂场面 Power.log 短时间吐几十行时，把「每行的重绘推送」合并成一帧。
 *  - DeadlineBudget：同步计算的时间预算上限。超时后 `expired()` 为真，
 *    调用方据此 break 循环、用已算出的候选返回，防止主线程被同步计算卡死。
 */

/**
 * @param {Function} fn       被节流的函数
 * @param {number}   waitMs   节流窗口（80~120ms）
 * @param {object}   [opts]
 * @param {Function} [opts.setTimeoutImpl]  可注入的 setTimeout（测试用）
 * @param {Function} [opts.clearTimeoutImpl] 可注入的 clearTimeout（测试用）
 * @returns {Function & { cancel: Function, flush: Function }}
 */
function trailingThrottle(fn, waitMs, opts = {}) {
  const setT = opts.setTimeoutImpl || ((f, ms) => setTimeout(f, ms));
  const clearT = opts.clearTimeoutImpl || ((id) => clearTimeout(id));
  let timer = null;
  let lastArgs = null;
  let lastThis = null;

  function throttled(...args) {
    lastArgs = args;
    lastThis = this;
    if (timer) return;
    timer = setT(() => {
      timer = null;
      const a = lastArgs;
      const self = lastThis;
      lastArgs = null;
      lastThis = null;
      fn.apply(self, a || []);
    }, waitMs);
  }
  throttled.cancel = () => {
    if (timer) {
      clearT(timer);
      timer = null;
    }
    lastArgs = null;
    lastThis = null;
  };
  /** 立即补跑一次（跳过窗口），用于退出/热键等需要同步生效的场景。 */
  throttled.flush = () => {
    if (timer) {
      clearT(timer);
      timer = null;
    }
    if (lastArgs) {
      const a = lastArgs;
      const self = lastThis;
      lastArgs = null;
      lastThis = null;
      fn.apply(self, a || []);
    }
  };
  return throttled;
}

/**
 * 同步计算的时间预算。用 Date.now()（无需 performance 全局，纯 Node 可用）。
 * @param {number} budgetMs 预算上限（如 35）
 * @param {Function} [nowImpl] 可注入时钟（测试用）
 */
function createDeadline(budgetMs, nowImpl) {
  const now = nowImpl || (() => Date.now());
  const start = now();
  return {
    get elapsed() {
      return now() - start;
    },
    expired() {
      return now() - start >= budgetMs;
    },
    remaining() {
      return Math.max(0, budgetMs - (now() - start));
    },
  };
}

module.exports = { trailingThrottle, createDeadline };
