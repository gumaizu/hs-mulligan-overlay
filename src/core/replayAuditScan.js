"use strict";

/**
 * D74：离线复盘的「目录扫描 + 多文件汇总」层（纯 Node，零 Electron / 零网络）。
 *
 * 把原来只长在 `scripts/audit-replay.js` 里的扫描与汇总逻辑抽出来，让 CLI 与
 * 记牌窗的「复盘最近对局」按钮走**同一份代码**——两边口径必须逐字一致，
 * 否则玩家按按钮看到的数字和命令行对不上。
 *
 * 本文件只做三件事：找 `.log` 文件、逐文件喂 `auditPowerLog`、把结果累加成一份
 * 可渲染的摘要。不读配置、不定位目录（目录由调用方给），也不碰任何窗口。
 */
const fs = require("fs");
const path = require("path");
const { auditPowerLog, formatReport, ISSUE_TYPES } = require("./replayAuditor");

/** 单次最多扫几个日志文件（Power.log 动辄几十 MB，全扫会让按钮点下去像卡死）。 */
const MAX_FILES = 12;
/** 返回给 UI 的错题上限（CLI 也用它，保证两边条数一致）。 */
const MAX_REPORT_ISSUES = 30;

const ISSUE_LABELS = {
  missed_lethal: "漏斩杀",
  order_issue: "顺序",
  line_divergence: "分歧",
};

const MSG_NO_LOGS =
  "没有找到 Power.log：请先在「设置」里选择炉石 Logs 目录，并确认日志记录已开启。";
const MSG_NO_TURNS =
  "日志里没有可识别的我方回合：可能只记录了登录或收藏页，打完一局再来复盘。";

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * 收集 `.log` 文件，**按修改时间从新到旧**。
 *
 * 排序是关键：记牌窗的入口叫「复盘最近对局」，拿不到最新的日志就等于复盘了上周的局。
 * CLI 也吃这个顺序（以前是 `readdir` 的自然序，纯属偶然）。
 */
function collectLogFiles(targets, { maxFiles = MAX_FILES } = {}) {
  const found = [];
  const push = (p) => {
    try {
      const st = fs.statSync(p);
      if (st.isFile() && /\.log$/i.test(p)) found.push({ file: p, mtime: st.mtimeMs || 0 });
    } catch {
      /* 单个文件读不到就跳过 */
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
  for (const t of targets || []) {
    if (!t) continue;
    try {
      if (fs.statSync(t).isDirectory()) walk(t);
      else push(t);
    } catch {
      /* 目录不存在：调用方会拿到空列表并给出中文提示 */
    }
  }
  found.sort((a, b) => b.mtime - a.mtime);
  return found.slice(0, Math.max(1, num(maxFiles) || MAX_FILES)).map((x) => x.file);
}

function emptyTotals() {
  const counts = {};
  for (const t of ISSUE_TYPES) counts[t] = 0;
  return { gameCount: 0, turnCount: 0, issueCounts: counts, issues: [], files: [] };
}

/** 逐文件复盘并累加。单个文件损坏只跳过它，不影响整体。 */
function auditFiles(files, { cardIdIndex = null, readFile } = {}) {
  const read = typeof readFile === "function" ? readFile : (f) => fs.readFileSync(f, "utf8");
  const total = emptyTotals();
  for (const file of files || []) {
    let text = "";
    try {
      text = read(file);
    } catch {
      continue;
    }
    let res;
    try {
      res = auditPowerLog(text, { gameCount: 1, cardIdIndex });
    } catch {
      continue;
    }
    if (!res || !res.turnCount) continue;
    total.gameCount += num(res.gameCount);
    total.turnCount += num(res.turnCount);
    for (const t of ISSUE_TYPES) {
      total.issueCounts[t] = num(total.issueCounts[t]) + num(res.issueCounts && res.issueCounts[t]);
    }
    for (const it of res.issues || []) total.issues.push({ ...it, file: path.basename(file) });
    total.files.push(path.basename(file));
  }
  // 先按错题类型、再按回合号：和 CLI 一致，也让「漏斩杀」永远排在最前。
  total.issues.sort((a, b) => {
    const ai = ISSUE_TYPES.indexOf(a.type);
    const bi = ISSUE_TYPES.indexOf(b.type);
    return ai - bi || (a.turn || 0) - (b.turn || 0);
  });
  total.issues = total.issues.slice(0, MAX_REPORT_ISSUES);
  return total;
}

/** 把汇总压成 UI 一行摘要要的字段（渲染层不再自己算百分比）。 */
function summarize(totals) {
  const c = (totals && totals.issueCounts) || {};
  return {
    gameCount: num(totals && totals.gameCount),
    turnCount: num(totals && totals.turnCount),
    fileCount: (totals && totals.files ? totals.files.length : 0),
    missedLethal: num(c.missed_lethal),
    orderIssue: num(c.order_issue),
    lineDivergence: num(c.line_divergence),
  };
}

/**
 * 记牌窗「复盘最近对局」的唯一入口。
 *
 * @param {object} opts
 * @param {string[]} opts.dirs      候选日志目录（按优先级，重复的会去重）
 * @param {Map}      [opts.cardIdIndex] 本地卡表索引（缺失时复盘仍可跑，只是推荐侧信息少）
 * @param {number}   [opts.maxFiles]
 * @param {Function} [opts.readFile]    测试注入点
 * @returns {{ok:boolean,reason:string|null,message:string,summary:object,issues:Array,files:string[]}}
 */
function scanReplayLogs({ dirs, cardIdIndex = null, maxFiles = MAX_FILES, readFile } = {}) {
  const unique = [];
  for (const d of dirs || []) {
    if (!d) continue;
    const key = String(d).toLowerCase();
    if (!unique.some((x) => x.toLowerCase() === key)) unique.push(String(d));
  }
  const files = collectLogFiles(unique, { maxFiles });
  if (!files.length) {
    return {
      ok: false,
      reason: "no-logs",
      message: MSG_NO_LOGS,
      summary: summarize(emptyTotals()),
      issues: [],
      files: [],
    };
  }
  const totals = auditFiles(files, { cardIdIndex, readFile });
  if (!totals.turnCount) {
    return {
      ok: false,
      reason: "no-turns",
      message: MSG_NO_TURNS,
      summary: summarize(totals),
      issues: [],
      files: totals.files,
    };
  }
  return {
    ok: true,
    reason: null,
    message: "",
    summary: summarize(totals),
    issues: totals.issues.map((it) => ({
      type: it.type,
      label: ISSUE_LABELS[it.type] || it.type,
      turn: num(it.turn),
      detail: String(it.detail || ""),
      file: String(it.file || ""),
    })),
    files: totals.files,
    report: formatReport(totals),
  };
}

module.exports = {
  collectLogFiles,
  auditFiles,
  summarize,
  scanReplayLogs,
  emptyTotals,
  ISSUE_LABELS,
  MAX_FILES,
  MAX_REPORT_ISSUES,
  MSG_NO_LOGS,
  MSG_NO_TURNS,
};
