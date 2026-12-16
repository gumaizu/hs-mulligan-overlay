"use strict";

/**
 * 圣光罗盘主进程 IPC（零 Electron 直接依赖，依赖全部注入，便于单测）。
 *
 * 通道：
 *   hub:status / hub:history:list / hub:history:get / hub:history:delete
 *   hub:import-deck / hub:toggle-overlay / hub:focus-match / hub:save-api-key
 */

const fs = require("fs");
const path = require("path");

const ENV_KEY_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;

function maskKey(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s) return "";
  if (s.length <= 8) return "****";
  return `${s.slice(0, 4)}...${s.slice(-4)}`;
}

function upsertEnvFile(fsImpl, filePath, updates) {
  const keys = Object.keys(updates || {});
  let lines = [];
  try {
    if (fsImpl.existsSync(filePath)) lines = String(fsImpl.readFileSync(filePath, "utf8")).split(/\r?\n/);
  } catch {
    lines = [];
  }
  const out = [];
  const seen = new Set();
  for (const line of lines) {
    const m = ENV_KEY_RE.exec(line);
    if (m && keys.includes(m[1])) {
      const k = m[1];
      if (seen.has(k)) continue;
      seen.add(k);
      const v = updates[k];
      if (v !== "" && v != null) out.push(`${k}=${v}`);
      continue;
    }
    out.push(line);
  }
  for (const k of keys) {
    if (seen.has(k)) continue;
    const v = updates[k];
    if (v !== "" && v != null) out.push(`${k}=${v}`);
  }
  const text = out.join("\n").replace(/\n+$/, "") + "\n";
  try {
    fsImpl.mkdirSync(path.dirname(filePath), { recursive: true });
  } catch {
    // ignore
  }
  fsImpl.writeFileSync(filePath, text, "utf8");
}

function buildHubStatus(state) {
  const s = state || {};
  const ws = s.watcherStatus || {};
  const logsStatus = String(ws.status || (s.watcher ? "watching" : "init"));
  const listening = Boolean(s.watcher) && logsStatus !== "error";
  const cloud = s.cloudClient || null;
  const configured = Boolean(cloud && cloud.configured);
  const key = (cloud && cloud.apiKey) || process.env.GEMINI_API_KEY || "";
  const deck = s.selectedDeckFull || null;
  let overlayVisible = false;
  try {
    if (s.windowManager && typeof s.windowManager.isAnyTrackerVisible === "function") {
      overlayVisible = Boolean(s.windowManager.isAnyTrackerVisible());
    }
  } catch {
    overlayVisible = false;
  }
  return {
    logs: { status: logsStatus, listening, logsDir: ws.logsDir || ws.filePath || "" },
    api: { configured, model: (cloud && cloud.model) || process.env.COACH_MODEL || "", masked: maskKey(key) },
    overlay: { visible: overlayVisible },
    deck: {
      code: s.myDeckCode || (s.configStore && typeof s.configStore.get === "function" ? s.configStore.get("selectedDeckCode") : "") || "",
      name: (deck && (deck["卡组原型"] || deck["卡组名称"])) || (s.autoMatch && s.autoMatch.archetype) || "",
    },
  };
}

function registerHubIpc({
  ipcMain,
  state,
  hubWindow = null,
  store = null,
  envFilePath = "",
  fsImpl = fs,
  selectDeckByCode = null,
  flushTrackerPush = null,
} = {}) {
  const history = store || (state && state.reviewHistory) || null;
  const emit = () => {
    if (typeof flushTrackerPush !== "function") return;
    try {
      flushTrackerPush();
    } catch {
      // ignore
    }
  };

  const handlers = {
    "hub:status": () => ({ ok: true, ...buildHubStatus(state) }),

    "hub:history:list": () => ({ ok: true, entries: history ? history.summaries() : [] }),

    "hub:history:get": (_ev, id) => ({ ok: true, entry: history ? history.get(id) : null }),

    "hub:history:delete": (_ev, id) => {
      const deleted = history ? history.delete(id) : false;
      return { ok: true, deleted, entries: history ? history.summaries() : [] };
    },

    "hub:import-deck": async (_ev, rawCode) => {
      const code = String(rawCode == null ? "" : rawCode).trim().slice(0, 500);
      if (!code) return { ok: false, message: "请输入卡组代码" };
      if (typeof selectDeckByCode !== "function") return { ok: false, message: "卡组数据尚未就绪" };
      let full = null;
      try {
        full = await selectDeckByCode(code, { isManual: true });
      } catch (err) {
        return { ok: false, message: `导入失败：${(err && err.message) || String(err)}` };
      }
      if (!full) return { ok: false, message: "未匹配到该卡组代码，请检查后重试" };
      if (state) state.myDeckCode = code;
      emit();
      const name = full["卡组原型"] || full["卡组名称"] || "";
      return {
        ok: true,
        code,
        name,
        classZh: full["职业"] || "",
        message: `已导入：${name || code.slice(0, 12)}`,
      };
    },

    "hub:toggle-overlay": () => {
      const wm = state && state.windowManager;
      if (!wm || typeof wm.toggleTrackersVisible !== "function") return { ok: false, visible: false };
      let visible = false;
      try {
        visible = Boolean(wm.toggleTrackersVisible());
      } catch {
        visible = false;
      }
      emit();
      try {
        if (typeof state._refreshTrayMenu === "function") state._refreshTrayMenu();
      } catch {
        // ignore
      }
      if (hubWindow && typeof hubWindow.refreshTrayMenu === "function") hubWindow.refreshTrayMenu();
      return { ok: true, visible };
    },

    "hub:focus-match": (_ev, matchId) => {
      if (!hubWindow) return { ok: false };
      const id = String(matchId == null ? "" : matchId);
      if (typeof hubWindow.focusMatch === "function") hubWindow.focusMatch(id);
      else if (typeof hubWindow.show === "function") hubWindow.show();
      return { ok: true, id };
    },

    "hub:save-api-key": (_ev, rawKey) => {
      const key = String(rawKey == null ? "" : rawKey).replace(/\s+/g, "").trim().slice(0, 300);
      if (!key) return { ok: false, configured: false, masked: "", message: "请输入 Gemini API Key" };
      const updates = { COACH_PROVIDER: "gemini", GEMINI_API_KEY: key };
      try {
        if (envFilePath) upsertEnvFile(fsImpl, envFilePath, updates);
      } catch {
        return { ok: false, configured: false, masked: "", message: "写入配置失败" };
      }
      process.env.COACH_PROVIDER = "gemini";
      process.env.GEMINI_API_KEY = key;
      let configured = false;
      try {
        if (state && state.coachController && typeof state.coachController.syncConfig === "function") {
          state.coachController.syncConfig();
        } else if (state && state.cloudClient && typeof state.cloudClient.configure === "function") {
          state.cloudClient.configure({ apiKey: key });
        }
        configured = Boolean(state && state.cloudClient && state.cloudClient.configured);
      } catch {
        configured = false;
      }
      const masked = maskKey(key);
      return {
        ok: true,
        configured,
        masked,
        message: configured ? `已保存：${masked}` : "已写入配置，但密钥未通过校验",
      };
    },
  };

  for (const [channel, fn] of Object.entries(handlers)) ipcMain.handle(channel, fn);
  return handlers;
}

module.exports = { registerHubIpc, buildHubStatus, maskKey, upsertEnvFile };
