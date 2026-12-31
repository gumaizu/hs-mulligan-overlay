"use strict";

/**
 * 双日志同步门控（D98）：LoadingScreen.log 切局感知 + 动画尾门控防抖。
 *
 * 思路借鉴 HearthPilot 的 overlay.py + menu_tracker.py：
 *   - 除 Power.log 外同时监听同目录的 LoadingScreen.log；当 OnSceneLoaded 显示
 *     prevMode=GAMEPLAY → 非对局大厅（HUB / TOURNAMENT / COLLECTION / PACKOPENING…）
 *     时触发切局清理，避免结算退出后悬浮窗残留上一局画面；
 *   - 动画尾门控：PowerTaskList 连锁倾泻期间合并高频中间态，等状态安静 windowMs
 *     （默认 280ms；测试可传 0 同步执行）后再把最终盘面交给教练。
 *
 * 纯 Node、零 Electron 依赖；本模块不直接碰文件系统（日志由外层 watcher 喂行，
 * LoadingScreen.log 不存在时自然静默降级，不影响单元测试）。
 */

const DEFAULT_TAIL_WINDOW_MS = 280;
const RE_SCENE_LOADED = /LoadingScreen\.OnSceneLoaded\(\)\s*-\s*prevMode=(\w+)\s+currMode=(\w+)/;
const RE_SCENE_PRE_UNLOAD = /LoadingScreen\.OnScenePreUnload\(\)\s*-\s*prevMode=(\w+)\s+nextMode=(\w+)/;

const { modeFromSceneTransition, MATCH_MODE_UNKNOWN } = require("../core/matchIdentity");

/**
 * 切局感知：喂入 LoadingScreen.log 的行，维护当前场景与入场来源。
 * - `OnScenePreUnload` 仅更新 `pendingNext`，绝不覆写 `entryFromScene`（修复 B01-P0①）；
 * - `* → GAMEPLAY` 递增 `entrySeq` 并回调 `onEnterGameplay`；
 * - `GAMEPLAY → 非 GAMEPLAY` 回调 `onLeaveGameplay` 并透传本次离场的 `entrySeq`。
 */
function createSceneSync({ onLeaveGameplay = null, onEnterGameplay = null } = {}) {
  let scene = "";
  let prevScene = "";
  let entryFromScene = "";
  let pendingNext = "";
  let entrySeq = 0;

  function getMatchMode() {
    if (scene !== "GAMEPLAY") return MATCH_MODE_UNKNOWN;
    return modeFromSceneTransition(entryFromScene, scene);
  }

  function getEntrySnapshot() {
    return {
      inGameplay: scene === "GAMEPLAY",
      from: entryFromScene,
      to: scene,
      entrySeq,
      mode: getMatchMode(),
    };
  }

  function feedLine(line) {
    const text = String(line == null ? "" : line);
    const pre = RE_SCENE_PRE_UNLOAD.exec(text);
    if (pre) {
      pendingNext = pre[2] || "";
      return { type: "preunload", from: pre[1] || "", to: pre[2] || "", entrySeq };
    }
    const m = RE_SCENE_LOADED.exec(text);
    if (!m) return null;
    const from = m[1] || scene;
    const to = m[2] || "";
    if (!to) return null;
    prevScene = from;
    scene = to;
    pendingNext = "";
    if (to === "GAMEPLAY" && from !== "GAMEPLAY") {
      entryFromScene = from;
      entrySeq += 1;
      const mode = modeFromSceneTransition(from, to);
      const info = { from, to, entrySeq, mode };
      try {
        if (typeof onEnterGameplay === "function") onEnterGameplay(info);
      } catch {
        // 入场通知失败绝不能影响后续日志解析
      }
      return { type: "enter_gameplay", ...info };
    }
    if (from === "GAMEPLAY" && to !== "GAMEPLAY") {
      const leavingEntrySeq = entrySeq;
      entryFromScene = "";
      try {
        if (typeof onLeaveGameplay === "function") {
          onLeaveGameplay({ from, to, entrySeq: leavingEntrySeq });
        }
      } catch {
        // 切局清理失败绝不能影响后续日志解析
      }
      return { type: "leave_gameplay", from, to, entrySeq: leavingEntrySeq };
    }
    return { type: "scene", from, to };
  }

  return {
    feedLine,
    getScene: () => scene,
    getPrevScene: () => prevScene,
    getEntryFromScene: () => entryFromScene,
    getPendingNext: () => pendingNext,
    getEntrySeq: () => entrySeq,
    getMatchMode,
    getEntrySnapshot,
    isArenaMatch: () => scene === "GAMEPLAY" && entryFromScene === "DRAFT",
    reset: () => {
      scene = "";
      prevScene = "";
      entryFromScene = "";
      pendingNext = "";
      entrySeq = 0;
    },
  };
}

/**
 * 动画尾门控（trailing debounce）：每次 push 重置定时器，安静 windowMs 后只把
 * 最后一帧交给 onFlush；windowMs <= 0 时同步执行（测试用）。
 */
function createAnimationTailGate({
  windowMs = DEFAULT_TAIL_WINDOW_MS,
  onFlush = null,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const delay = Math.max(0, Number(windowMs) || 0);
  let timer = null;
  let latest = null;
  let pending = false;

  function clearPendingTimer() {
    if (timer != null) {
      try {
        clearTimer(timer);
      } catch {
        // ignore
      }
      timer = null;
    }
  }

  function flush() {
    clearPendingTimer();
    if (!pending) return false;
    const payload = latest;
    latest = null;
    pending = false;
    try {
      if (typeof onFlush === "function") onFlush(payload);
    } catch {
      // 教练推送失败绝不阻塞主流程
    }
    return true;
  }

  function push(payload) {
    latest = payload;
    pending = true;
    if (delay <= 0) {
      flush();
      return true;
    }
    clearPendingTimer();
    timer = setTimer(() => {
      timer = null;
      flush();
    }, delay);
    return false;
  }

  function cancel() {
    clearPendingTimer();
    latest = null;
    pending = false;
  }

  return {
    push,
    flush,
    cancel,
    isPending: () => pending,
    windowMs: delay,
  };
}

module.exports = {
  DEFAULT_TAIL_WINDOW_MS,
  createSceneSync,
  createAnimationTailGate,
};
