"use strict";

/**
 * D66 CLI：离线复盘 Power.log，打印中文错题本（或 --json 输出结构化数据）。
 * 纯 Node，零 Electron、零网络、零窗口；不调 Ollama。
 *
 * 用法：
 *   node scripts/audit-replay.js <Power.log 路径|目录> [--json]
 *   省略路径时，依次尝试本机炉石日志常见位置与 scripts/fixtures 样本。
 */
const fs = require("fs");
const path = require("path");
const { auditPowerLog, formatReport, ISSUE_TYPES } = require("../src/core/replayAuditor");
const { buildCardIdIndexFromLocal } = require("../src/core/cardTextIndex");

function parseArgs(argv) {
  const args = argv.slice(2);
  const json = args.includes("--json");
  const targets = args.filter((a) => a !== "--json" && !a.startsWith("-"));
  return { json, targets };
}

function collectLogs(targets) {
  const out = [];
  const push = (p) => {
    try {
      if (fs.statSync(p).isFile() && /\.log$/i.test(p)) out.push(p);
    } catch {
      /* ignore */
    }
  };
  const walk = (dir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.log$/i.test(e.name)) push(full);
    }
  };
  for (const t of targets) {
    try {
      if (fs.statSync(t).isDirectory()) walk(t);
      else push(t);
    } catch {
      /* ignore missing target */
    }
  }
  return out;
}

function defaultTargets() {
  const home = process.env.USERPROFILE || process.env.HOME || "";
  const candidates = [
    path.join(home, "Documents", "Hearthstone", "Logs"),
    path.join(__dirname, "fixtures"),
  ];
  const found = candidates.filter((p) => {
    try {
      return fs.statSync(p).isDirectory();
    } catch {
      return false;
    }
  });
  return found.length ? found : [path.join(__dirname, "fixtures")];
}

function emptyResult() {
  const counts = {};
  for (const t of ISSUE_TYPES) counts[t] = 0;
  return { gameCount: 0, turnCount: 0, issueCounts: counts, issues: [], files: [] };
}

function main() {
  const { json, targets } = parseArgs(process.argv);
  // D67：本地三源牌表构建 cardIdIndex（零网络），让离线复盘能识别牌名/费用/类型。
  let cardIdIndex = null;
  try {
    cardIdIndex = buildCardIdIndexFromLocal();
  } catch {
    cardIdIndex = null; // 卡表缺失时仍可复盘，只是推荐侧信息少一些
  }
  const files = collectLogs(targets.length ? targets : defaultTargets());
  if (!files.length) {
    const empty = emptyResult();
    if (json) console.log(JSON.stringify(empty, null, 2));
    else console.log("没有找到可分析的 Power.log（传入文件或目录路径）。");
    return;
  }

  const total = emptyResult();
  for (const file of files) {
    let text = "";
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    let res;
    try {
      res = auditPowerLog(text, { gameCount: 1, cardIdIndex });
    } catch {
      continue; // 单个损坏文件不影响整体
    }
    if (!res || !res.turnCount) continue;
    total.gameCount += num(res.gameCount);
    total.turnCount += num(res.turnCount);
    for (const t of ISSUE_TYPES) total.issueCounts[t] = num(total.issueCounts[t]) + num(res.issueCounts && res.issueCounts[t]);
    for (const it of res.issues || []) total.issues.push({ ...it, file: path.basename(file) });
    total.files.push(path.basename(file));
  }
  total.issues.sort((a, b) => {
    const ai = ISSUE_TYPES.indexOf(a.type);
    const bi = ISSUE_TYPES.indexOf(b.type);
    return ai - bi || (a.turn || 0) - (b.turn || 0);
  });
  total.issues = total.issues.slice(0, 30);

  if (json) {
    console.log(JSON.stringify(total, null, 2));
    return;
  }
  console.log(formatReport(total));
  if (total.files.length) {
    console.log(`\n已扫描 ${total.files.length} 个日志文件：${total.files.slice(0, 5).join("、")}${total.files.length > 5 ? "…" : ""}`);
  }
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

if (require.main === module) main();

module.exports = { main, parseArgs, collectLogs };
