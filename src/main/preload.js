"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("hsOverlay", {
  getState: () => ipcRenderer.invoke("overlay:get-state"),
  selectDeck: (deckCode) => ipcRenderer.invoke("overlay:select-deck", deckCode),
  refreshData: () => ipcRenderer.invoke("overlay:refresh-data"),
  inspectLogConfig: () => ipcRenderer.invoke("overlay:inspect-log-config"),
  fixLogConfig: () => ipcRenderer.invoke("overlay:fix-log-config"),
  chooseLogsDir: () => ipcRenderer.invoke("overlay:choose-logs-dir"),
  setMode: (mode) => ipcRenderer.invoke("overlay:set-mode", mode),
  togglePin: () => ipcRenderer.invoke("overlay:toggle-pin"),
  setContentHeight: (height) => ipcRenderer.invoke("overlay:set-height", height),
  hideWindow: () => ipcRenderer.invoke("overlay:hide"),
  openExternal: (url) => ipcRenderer.invoke("overlay:open-external", url),
  getMatchStats: () => ipcRenderer.invoke("stats:get"),
  deleteMatch: (id) => ipcRenderer.invoke("stats:delete", id),
  clearTodayMatches: () => ipcRenderer.invoke("stats:clear-today"),
  clearAllMatches: () => ipcRenderer.invoke("stats:clear-all"),
  getDeviationReport: () => ipcRenderer.invoke("deviation:get"),
  clearDeviationLog: () => ipcRenderer.invoke("deviation:clear"),
  requestAiCoach: () => ipcRenderer.invoke("ai-coach:request"),
  dismissPostgame: () => ipcRenderer.invoke("postgame:dismiss"),
  updateAiCoachConfig: (patch) => ipcRenderer.invoke("ai-coach:update-config", patch),
  checkAiCoachHealth: () => ipcRenderer.invoke("ai-coach:check"),
  onAiCoach: (listener) => {
    if (typeof listener !== "function") return () => {};
    const wrapped = (_event, payload) => listener(payload);
    ipcRenderer.on("overlay:ai-coach", wrapped);
    return () => ipcRenderer.removeListener("overlay:ai-coach", wrapped);
  },
  onState: (listener) => {
    if (typeof listener !== "function") return () => {};
    const wrapped = (_event, payload) => listener(payload);
    ipcRenderer.on("overlay:state", wrapped);
    return () => ipcRenderer.removeListener("overlay:state", wrapped);
  },
  onTactical: (listener) => {
    if (typeof listener !== "function") return () => {};
    const wrapped = (_event, payload) => listener(payload);
    ipcRenderer.on("overlay:tactical", wrapped);
    return () => ipcRenderer.removeListener("overlay:tactical", wrapped);
  },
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
});
