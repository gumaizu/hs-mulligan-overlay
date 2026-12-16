"use strict";

// 39 节夹具：临时日志目录、快照时机合成日志与主进程装配状态。

const fs = require("fs");
const os = require("os");
const path = require("path");

function mkTmpLogs(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-audit-"));
  for (const [name, text, mtime] of files) {
    const full = path.join(dir, name);
    fs.writeFileSync(full, text, "utf8");
    if (mtime) fs.utimesSync(full, mtime, mtime);
  }
  return dir;
}

/** 基于真实 fixture 合成：TURN 跳变时法力=0，随后刷新到 6 并抽一张，再打首张牌。 */
function snapshotTimingLog(fixturesDir) {
  const base = fs.readFileSync(path.join(fixturesDir, "sample_play_deviation.log"), "utf8").split(/\r?\n/);
  const lines = [];
  for (const l of base) {
    lines.push(l);
    if (l.includes("tag=TURN value=1")) {
      lines.push("D 22:10:10.1500000 GameState.DebugPrintPower() - TAG_CHANGE Entity=LocalHero#5123 tag=RESOURCES value=0");
    }
  }
  const playIdx = lines.findIndex((l) => l.includes("TAG_CHANGE Entity=100 tag=ZONE value=PLAY"));
  if (playIdx > 0) {
    lines.splice(
      playIdx,
      0,
      "D 22:10:19.9000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=LocalHero#5123 tag=RESOURCES value=6",
      "D 22:10:19.9500000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=103 CardID=CS2_023",
      "D 22:10:19.9510000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1",
      "D 22:10:19.9520000 GameState.DebugPrintPower() -     tag=CARDTYPE value=SPELL",
      "D 22:10:19.9530000 GameState.DebugPrintPower() -     tag=COST value=3",
      "D 22:10:19.9540000 GameState.DebugPrintPower() -     tag=ZONE value=HAND",
      "D 22:10:19.9550000 GameState.DebugPrintPower() -     tag=ZONE_POSITION value=4"
    );
  }
  return { text: lines.join("\n"), playIdx };
}

/** 扫描层三种目录夹具：新旧混合 / 空目录 / 仅无关行。 */
function scanFixtureDirs() {
  const oldT = new Date(Date.now() - 3600 * 1000);
  const dir = mkTmpLogs([
    ["Power.log", "old", oldT],
    ["Power_2.log", "new", new Date()],
    ["notes.txt", "not a log", new Date()],
  ]);
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-audit-empty-"));
  const junkDir = mkTmpLogs([["Power.log", "D 00:00:00 nothing here\nD 00:00:01 still nothing\n", new Date()]]);
  return { dir, emptyDir, junkDir };
}

function auditWiringState() {
  return {
    watcherStatus: { logsDir: "D:/Logs" },
    decksWatcherStatus: { logsDir: "D:/Logs" },
    logsLocator: { logsDir: "D:/Logs" },
    configStore: { get: (k) => (k === "customLogsDir" ? "E:/HS" : null) },
  };
}

module.exports = { mkTmpLogs, snapshotTimingLog, scanFixtureDirs, auditWiringState };
