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

function safeIsDir(dirPath, onError) {
  try {
    return Boolean(dirPath) && fs.statSync(dirPath).isDirectory();
  } catch (err) {
    if (onError && err.code !== "ENOENT") onError(err, dirPath);
    return false;
  }
}

function queryRegistryInstallLocation(execSync = execFileSync) {
  if (process.platform !== "win32" || typeof execSync !== "function") return [];
  const keys = [
    "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Hearthstone",
    "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Hearthstone",
    "HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Hearthstone",
  ];
  const results = [];
  for (const key of keys) {
    try {
      const out = execSync("reg", ["query", key, "/v", "InstallLocation"], {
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

function queryRunningHearthstoneDir(execSync = execFileSync) {
  if (process.platform !== "win32" || typeof execSync !== "function") return [];
  try {
    const out = execSync(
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

function locateLogsDir(customDir = "", opts = {}) {
  const isDirImpl = typeof opts.isDirImpl === "function" ? opts.isDirImpl : safeIsDir;
  const execSyncImpl = typeof opts.execFileSyncImpl === "function" ? opts.execFileSyncImpl : execFileSync;
  const uniqueCandidates = [];
  const seen = new Set();
  const addCandidate = (dir, source) => {
    if (!dir) return null;
    const normalized = path.resolve(dir);
    const key = normalized.toLowerCase();
    if (seen.has(key)) return null;
    seen.add(key);
    const entry = { dir: normalized, source };
    uniqueCandidates.push(entry);
    return entry;
  };
  const hitResult = (entry) => ({
    found: true,
    logsDir: entry.dir,
    source: entry.source,
    candidates: uniqueCandidates.map((x) => x.dir),
  });

  if (customDir) {
    const trimmed = String(customDir).trim();
    if (isDirImpl(trimmed)) {
      const subLogs = path.join(trimmed, "Logs");
      if (isDirImpl(subLogs) && path.basename(trimmed).toLowerCase() !== "logs") {
        addCandidate(subLogs, "custom");
      } else {
        addCandidate(trimmed, "custom");
      }
    }
  }

  for (const dir of COMMON_INSTALL_DIRS) {
    addCandidate(path.join(dir, "Logs"), "common");
  }

  // Battle.net 默认装法要单独枚举盘符，不能写进 COMMON_INSTALL_DIRS（那是定值列表）。
  for (const dir of battleNetInstallDirs()) {
    addCandidate(path.join(dir, "Logs"), "battle-net");
  }

  // 第 1–2 层纯 stat 命中即短路返回，避免启动期无条件拉起 reg.exe / powershell.exe。
  for (const c of uniqueCandidates) {
    if (isDirImpl(c.dir)) return hitResult(c);
  }

  for (const regDir of queryRegistryInstallLocation(execSyncImpl)) {
    const entry = addCandidate(path.join(regDir, "Logs"), "registry");
    if (entry && isDirImpl(entry.dir)) return hitResult(entry);
  }

  for (const procDir of queryRunningHearthstoneDir(execSyncImpl)) {
    const entry = addCandidate(path.join(procDir, "Logs"), "process");
    if (entry && isDirImpl(entry.dir)) return hitResult(entry);
  }

  return {
    found: false,
    logsDir: null,
    source: null,
    candidates: uniqueCandidates.map((x) => x.dir),
  };
}

function findLatestLogFile(logsDir, fileName = "Power.log", onError) {
  if (!safeIsDir(logsDir, onError)) return null;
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
    } catch (err) {
      if (onError && err.code !== "ENOENT") onError(err, filePath);
    }
  };

  checkFile(path.join(logsDir, fileName));

  let entries = [];
  try {
    entries = fs.readdirSync(logsDir, { withFileTypes: true });
  } catch (err) {
    if (onError && err.code !== "ENOENT") onError(err, logsDir);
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
