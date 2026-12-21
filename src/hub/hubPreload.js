"use strict";

const { contextBridge, ipcRenderer } = require("electron");

/** 圣光罗盘渲染层桥：只暴露必要 IPC，不暴露任何 Node/Electron 能力。 */
const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

function on(channel, listener) {
  if (typeof listener !== "function") return () => {};
  const wrapped = (_event, payload) => listener(payload);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

contextBridge.exposeInMainWorld("lightCompass", {
  getStatus: () => invoke("hub:status"),
  listHistory: () => invoke("hub:history:list"),
  getHistoryDigest: (opts) => invoke("hub:history:digest", opts),
  getHistory: (id) => invoke("hub:history:get", id),
  deleteHistory: (id) => invoke("hub:history:delete", id),
  importDeck: (code) => invoke("hub:import-deck", code),
  toggleOverlay: () => invoke("hub:toggle-overlay"),
  saveApiKey: (key) => invoke("hub:save-api-key", key),
  refreshCloud: (opts) => invoke("hub:refresh-cloud", opts),
  focusMatch: (id) => invoke("hub:focus-match", id),
  minimizeHub: () => invoke("hub:win-minimize"),
  toggleMaximizeHub: () => invoke("hub:win-toggle-maximize"),
  toggleFullscreenHub: () => invoke("hub:win-toggle-fullscreen"),
  closeHubToTray: () => invoke("hub:win-close"),
  getWindowState: () => invoke("hub:win-state"),
  onHistoryUpdated: (listener) => on("hub:history:updated", listener),
  onFocusMatch: (listener) => on("hub:focus-match", listener),
  onStatusUpdated: (listener) => on("hub:status-updated", listener),
  onRefresh: (listener) => on("hub:refresh", listener),
  onWindowState: (listener) => on("hub:window-state", listener),
});
