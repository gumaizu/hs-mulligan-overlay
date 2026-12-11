"use strict";

/**
 * D66 CLI：离线复盘 Power.log，打印中文错题本（或 --json 输出结构化数据）。
 * 纯 Node，零 Electron、零网络、零窗口；不调 Ollama。
 *
 * 用法：
 *   node scripts/audit-replay.js <Power.log 路径|目录> [--json]
 *   省略路径时，依次尝试本机炉石日志常见位置与 scripts/fixtures 样本。
 *
 * D74：扫描与汇总搬进 `src/core/replayAuditScan.js`，与记牌窗的「复盘最近对局」
 * 按钮共用同一份实现——两边数字必须一致，CLI 只负责参数与打印。
 */
const path = require("path");
const fs = require("fs");
const { formatReport } = require("../src/core/replayAuditor");
const { scanReplayLogs, collectLogFiles } = require("../src/core/replayAuditScan");
const { buildCardIdIndexFromLocal } = require("../src/core/cardTextIndex");

function parseArgs(argv) {
  const args = argv.slice(2);
  const json = args.includes("--json");
  const targets = args.filter((a) => a !== "--json" && !a.startsWith("-"));
  return { json, targets };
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

function main() {
  const { json, targets } = parseArgs(process.argv);
  // D67：本地三源牌表构建 cardIdIndex（零网络），让离线复盘能识别牌名/费用/类型。
  let cardIdIndex = null;
  try {
    cardIdIndex = buildCardIdIndexFromLocal();
  } catch {
    cardIdIndex = null; // 卡表缺失时仍可复盘，只是推荐侧信息少一些
  }

  const res = scanReplayLogs({ dirs: targets.length ? targets : defaultTargets(), cardIdIndex });

  if (json) {
    console.log(JSON.stringify(toLegacyShape(res), null, 2));
    return;
  }
  if (!res.ok) {
    console.log(res.message);
    return;
  }
  console.log(res.report);
  if (res.files.length) {
    console.log(
      `\n已扫描 ${res.files.length} 个日志文件：${res.files.slice(0, 5).join("、")}${res.files.length > 5 ? "…" : ""}`
    );
  }
}

/**
 * `--json` 的历史字段名（`issueCounts` / `gameCount` / `turnCount`）保持不变：
 * 这是 CLI 的对外契约，改动会悄悄打断脚本调用方。
 */
function toLegacyShape(res) {
  const s = res.summary || {};
  return {
    gameCount: s.gameCount || 0,
    turnCount: s.turnCount || 0,
    issueCounts: {
      missed_lethal: s.missedLethal || 0,
      order_issue: s.orderIssue || 0,
      line_divergence: s.lineDivergence || 0,
    },
    issues: res.issues || [],
    files: res.files || [],
  };
}

if (require.main === module) main();

module.exports = { main, parseArgs, collectLogs: (targets) => collectLogFiles(targets), formatReport };
