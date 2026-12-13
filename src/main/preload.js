"use strict";

const { contextBridge, ipcRenderer } = require("electron");

/**
 * 渲染层桥（D73）。
 *
 * 主悬浮窗下线后，`overlay:*` 那批窗口控制（set-mode / toggle-pin / set-height / hide /
 * open-external）不再存在；面板相关通道统一成 `panel:*`，推送通道是 `panel:state` /
 * `coach:state` / `tactical:state` / `tracker:state`。
 */
contextBridge.exposeInMainWorld("hsOverlay", {
  // 面板（我方记牌窗的 战绩 / 设置 / 卡组）
  getPanelState: () => ipcRenderer.invoke("panel:get-state"),
  selectDeck: (deckCode) => ipcRenderer.invoke("panel:select-deck", deckCode),
  refreshData: () => ipcRenderer.invoke("panel:refresh-data"),
  inspectLogConfig: () => ipcRenderer.invoke("panel:inspect-log-config"),
  fixLogConfig: () => ipcRenderer.invoke("panel:fix-log-config"),
  chooseLogsDir: () => ipcRenderer.invoke("panel:choose-logs-dir"),
  getMatchStats: () => ipcRenderer.invoke("stats:get"),
  // D74：离线复盘最近对局（纯本地扫日志，零网络、不调 Ollama）
  auditReplay: () => ipcRenderer.invoke("panel:audit-replay"),
  deleteMatch: (id) => ipcRenderer.invoke("stats:delete", id),
  clearTodayMatches: () => ipcRenderer.invoke("stats:clear-today"),
  clearAllMatches: () => ipcRenderer.invoke("stats:clear-all"),
  onPanel: (listener) => {
    if (typeof listener !== "function") return () => {};
    const wrapped = (_event, payload) => listener(payload);
    ipcRenderer.on("panel:state", wrapped);
    return () => ipcRenderer.removeListener("panel:state", wrapped);
  },
  onView: (listener) => {
    if (typeof listener !== "function") return () => {};
    const wrapped = (_event, payload) => listener(payload);
    ipcRenderer.on("panel:view", wrapped);
    return () => ipcRenderer.removeListener("panel:view", wrapped);
  },

  // AI 教练
  requestAiCoach: () => ipcRenderer.invoke("ai-coach:request"),
  updateAiCoachConfig: (patch) => ipcRenderer.invoke("ai-coach:update-config", patch),
  checkAiCoachHealth: () => ipcRenderer.invoke("ai-coach:check"),
  onAiCoach: (listener) => {
    if (typeof listener !== "function") return () => {};
    const wrapped = (_event, payload) => listener(payload);
    ipcRenderer.on("coach:state", wrapped);
    return () => ipcRenderer.removeListener("coach:state", wrapped);
  },
  onTactical: (listener) => {
    if (typeof listener !== "function") return () => {};
    const wrapped = (_event, payload) => listener(payload);
    ipcRenderer.on("tactical:state", wrapped);
    return () => ipcRenderer.removeListener("tactical:state", wrapped);
  },

  // 记牌窗
  getTrackerState: () => ipcRenderer.invoke("tracker:get-state"),
  setTrackerHeight: (side, height) => ipcRenderer.invoke("tracker:set-height", { side, height }),
  toggleTrackerLock: () => ipcRenderer.invoke("tracker:toggle-lock"),
  hideTrackerSide: (side) => ipcRenderer.invoke("tracker:hide-side", side),
  onTrackerState: (listener) => {
    if (typeof listener !== "function") return () => {};
    const wrapped = (_event, payload) => listener(payload);
    ipcRenderer.on("tracker:state", wrapped);
    return () => ipcRenderer.removeListener("tracker:state", wrapped);
  },

  // 贴牌条只收数据、不回传（尺寸由主进程按几何算好，渲染层不做任何 IPC 反压）。
  onSlotStrip: (listener) => {
    if (typeof listener !== "function") return () => {};
    const wrapped = (_event, payload) => listener(payload);
    ipcRenderer.on("slotstrip:data", wrapped);
    return () => ipcRenderer.removeListener("slotstrip:data", wrapped);
  },

  // 16:9 透明视觉指引层（默认关闭）
  toggleVisualGuide: (enabled) => ipcRenderer.invoke("guide:toggle", enabled),
  getVisualGuideState: () => ipcRenderer.invoke("guide:get-state"),
  onGuideFrame: (listener) => {
    if (typeof listener !== "function") return () => {};
    const wrapped = (_event, payload) => listener(payload);
    ipcRenderer.on("guide:frame", wrapped);
    return () => ipcRenderer.removeListener("guide:frame", wrapped);
  },
});
