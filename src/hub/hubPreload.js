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
  getHistory: (id) => invoke("hub:history:get", id),
  deleteHistory: (id) => invoke("hub:history:delete", id),
  importDeck: (code) => invoke("hub:import-deck", code),
  toggleOverlay: () => invoke("hub:toggle-overlay"),
  saveApiKey: (key) => invoke("hub:save-api-key", key),
  focusMatch: (id) => invoke("hub:focus-match", id),
  onHistoryUpdated: (listener) => on("hub:history:updated", listener),
  onFocusMatch: (listener) => on("hub:focus-match", listener),
  onStatusUpdated: (listener) => on("hub:status-updated", listener),
  onRefresh: (listener) => on("hub:refresh", listener),
});
