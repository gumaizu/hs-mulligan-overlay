"use strict";

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const COMMON_INSTALL_DIRS = [
  "C:\\Program Files (x86)\\Hearthstone",
  "C:\\Program Files\\Hearthstone",
  "D:\\Hearthstone",
  "E:\\Hearthstone",
  "F:\\Hearthstone",
  "D:\\Games\\Hearthstone",
  "C:\\Games\\Hearthstone",
  "D:\\Program Files (x86)\\Hearthstone",
  "D:\\Program Files\\Hearthstone",
  "E:\\Games\\Hearthstone",
];

/**
 * Battle.net 客户端的默认装法：`{盘符}:\Battle.net\Hearthstone`（本机实测就是 D 盘）。
 * 上面那 10 条全是「单独装游戏」的历史习惯路径，一条都盖不到这种目录。
 * 5 次 statSync 成本可忽略，比递归扫盘靠谱得多（见 D22）。
 */
const BATTLE_NET_DRIVES = ["C", "D", "E", "F", "G"];

function battleNetInstallDirs() {
  return BATTLE_NET_DRIVES.map((drive) => `${drive}:\\Battle.net\\Hearthstone`);
}

function safeIsDir(dirPath) {
  try {
    return Boolean(dirPath) && fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function queryRegistryInstallLocation() {
  if (process.platform !== "win32") return [];
  const keys = [
    "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Hearthstone",
    "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Hearthstone",
    "HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Hearthstone",
  ];
  const results = [];
  for (const key of keys) {
    try {
      const out = execFileSync("reg", ["query", key, "/v", "InstallLocation"], {
        encoding: "utf8",
        timeout: 2000,
        windowsHide: true,
      });
      const m = out.match(/InstallLocation\s+REG_\w+\s+(.+)/i);
      if (m && m[1]) {
        const cleaned = m[1].trim().replace(/^"|"$/g, "");
        if (cleaned) results.push(cleaned);
      }
    } catch {
      // Ignore missing registry keys
    }
  }
  return results;
}

function queryRunningHearthstoneDir() {
  if (process.platform !== "win32") return [];
  try {
    const out = execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-Process -Name Hearthstone -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Path",
      ],
      {
        encoding: "utf8",
        timeout: 2500,
        windowsHide: true,
      }
    );
    return out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((exePath) => path.dirname(exePath));
  } catch {
    return [];
  }
}

function locateLogsDir(customDir = "") {
  const candidates = [];
  const addCandidate = (dir, source) => {
    if (!dir) return;
    const normalized = path.resolve(dir);
    candidates.push({ dir: normalized, source });
  };

  if (customDir) {
    const trimmed = String(customDir).trim();
    if (safeIsDir(trimmed)) {
      const subLogs = path.join(trimmed, "Logs");
      if (safeIsDir(subLogs) && path.basename(trimmed).toLowerCase() !== "logs") {
        addCandidate(subLogs, "custom");
      } else {
        addCandidate(trimmed, "custom");
      }
    }
  }

  for (const regDir of queryRegistryInstallLocation()) {
    addCandidate(path.join(regDir, "Logs"), "registry");
  }

  for (const procDir of queryRunningHearthstoneDir()) {
    addCandidate(path.join(procDir, "Logs"), "process");
  }

  for (const dir of COMMON_INSTALL_DIRS) {
    addCandidate(path.join(dir, "Logs"), "common");
  }

  // Battle.net 默认装法要单独枚举盘符，不能写进 COMMON_INSTALL_DIRS（那是定值列表）。
  for (const dir of battleNetInstallDirs()) {
    addCandidate(path.join(dir, "Logs"), "battle-net");
  }

  const uniqueCandidates = [];
  const seen = new Set();
  for (const c of candidates) {
    const key = c.dir.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueCandidates.push(c);
  }

  for (const c of uniqueCandidates) {
    if (safeIsDir(c.dir)) {
      return {
        found: true,
        logsDir: c.dir,
        source: c.source,
        candidates: uniqueCandidates.map((x) => x.dir),
      };
    }
  }

  return {
    found: false,
    logsDir: null,
    source: null,
    candidates: uniqueCandidates.map((x) => x.dir),
  };
}

function findLatestLogFile(logsDir, fileName = "Power.log") {
  if (!safeIsDir(logsDir)) return null;
  const found = [];

  const checkFile = (filePath) => {
    try {
      const st = fs.statSync(filePath);
      if (st.isFile()) {
        found.push({
          filePath,
          mtimeMs: st.mtimeMs,
          size: st.size,
        });
      }
    } catch {
      // Ignore unreadable entries
    }
  };

  checkFile(path.join(logsDir, fileName));

  let entries = [];
  try {
    entries = fs.readdirSync(logsDir, { withFileTypes: true });
  } catch {
    entries = [];
  }

  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    checkFile(path.join(logsDir, ent.name, fileName));
  }

  if (found.length === 0) return null;
  found.sort((a, b) => b.mtimeMs - a.mtimeMs || b.size - a.size);
  return found[0];
}

module.exports = {
  locateLogsDir,
  findLatestLogFile,
  battleNetInstallDirs,
};
