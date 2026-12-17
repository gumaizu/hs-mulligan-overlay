"use strict";

/**
 * D96：打包态日志启动增强（纯 Node/只读，依赖注入）。
 *  · 保存路径 → 注册表 → 运行中的 Hearthstone.exe → 常见盘符，找到 Logs 即返回；
 *  · 对已在进行的对局，从最后一个 CREATE_GAME（且之后无 GAME_END）补扫当前局。
 */

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { locateLogsDir } = require("../core/logLocator");

const REG_KEYS = [
  "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Hearthstone",
  "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Hearthstone",
  "HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Hearthstone",
  "HKLM\\SOFTWARE\\WOW6432Node\\Blizzard Entertainment\\Hearthstone",
  "HKLM\\SOFTWARE\\Blizzard Entertainment\\Hearthstone",
];
const DRIVE_SUFFIXES = [
  "Battle.net\\Hearthstone\\Logs",
  "Hearthstone\\Logs",
  "Program Files (x86)\\Hearthstone\\Logs",
  "Program Files\\Hearthstone\\Logs",
  "Games\\Hearthstone\\Logs",
];

function isDir(dir, fsImpl) {
  try { return Boolean(dir) && fsImpl.statSync(dir).isDirectory(); } catch { return false; }
}

function regInstallDirs(execSync) {
  const out = [];
  for (const key of REG_KEYS) {
    try {
      const text = execSync("reg", ["query", key, "/v", "InstallLocation"], { encoding: "utf8", timeout: 2000, windowsHide: true });
      const m = text.match(/InstallLocation\s+REG_\w+\s+(.+)/i);
      if (m && m[1]) out.push(m[1].trim().replace(/^"|"$/g, ""));
    } catch { /* 缺键忽略 */ }
  }
  return out;
}

function runningHearthDirs(execSync) {
  try {
    const text = execSync("tasklist", ["/FI", "IMAGENAME eq Hearthstone.exe", "/FO", "CSV", "/NH"], { encoding: "utf8", timeout: 2000, windowsHide: true });
    if (!/Hearthstone\.exe/i.test(text)) return [];
    const rows = execSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", "Get-Process -Name Hearthstone -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Path"], { encoding: "utf8", timeout: 2500, windowsHide: true });
    return rows.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).map((p) => path.dirname(p));
  } catch { return []; }
}

function resolveBootLogsDir({ customDir = "", fsImpl = fs, execFileSyncImpl = execFileSync, platform = process.platform, locator = locateLogsDir } = {}) {
  let base = null;
  try { base = locator(customDir, { fsImpl, execFileSyncImpl }); } catch { base = null; }
  if (base && base.found && base.logsDir) return { ...base, source: base.source || "core" };
  const candidates = Array.isArray(base && base.candidates) ? base.candidates.slice() : [];
  const seen = new Set(candidates.map((c) => String(c).toLowerCase()));
  const add = (dir, source) => {
    if (!dir) return false;
    const abs = path.resolve(dir), key = abs.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key); candidates.push(abs);
    if (isDir(abs, fsImpl)) return { found: true, logsDir: abs, source, candidates };
    return false;
  };
  const saved = String(customDir || "").trim();
  if (saved) { const hit = add(path.join(saved, "Logs"), "custom-saved") || add(saved, "custom-saved"); if (hit && hit.found) return hit; }
  if (platform === "win32") {
    for (const dir of regInstallDirs(execFileSyncImpl)) { const hit = add(path.join(dir, "Logs"), "registry"); if (hit && hit.found) return hit; }
    for (const dir of runningHearthDirs(execFileSyncImpl)) { const hit = add(path.join(dir, "Logs"), "process"); if (hit && hit.found) return hit; }
    for (const drive of ["C", "D", "E", "F"]) {
      for (const suffix of DRIVE_SUFFIXES) {
        const hit = add(`${drive}:\\${suffix}`, "drive-scan");
        if (hit && hit.found) return hit;
      }
    }
  }
  return { found: false, logsDir: null, source: null, candidates };
}

function scanActiveGame({ logsDir = "", fileName = "Power.log", fsImpl = fs, feedLine = null } = {}) {
  if (!logsDir || typeof feedLine !== "function") return { scanned: false, reason: "no_feed" };
  let text = "";
  try { text = fsImpl.readFileSync(path.join(logsDir, fileName), "utf8"); } catch { return { scanned: false, reason: "no_file" }; }
  const lines = text.split(/\r?\n/);
  let start = -1, end = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (/CREATE_GAME/.test(lines[i])) start = i;
    if (/GAME_END/.test(lines[i])) end = i;
  }
  if (start < 0) return { scanned: false, reason: "no_create_game" };
  if (end > start) return { scanned: false, reason: "game_already_ended" };
  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (line) feedLine(line);
  }
  return { scanned: true, fromLine: start + 1, lines: lines.length - start };
}

module.exports = { resolveBootLogsDir, scanActiveGame, REG_KEYS, DRIVE_SUFFIXES };
