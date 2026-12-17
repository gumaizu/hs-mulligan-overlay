"use strict";

/**
 * 悬浮窗一键抓包存错题：把当前盘面 / 云端方案 / 护栏审计落盘到本地 JSON。
 * 默认写到项目根目录 bad-cases/YYYYMMDD-HHmmss.json，并保证 .gitignore 含 bad-cases/。
 */

const fs = require("fs");
const path = require("path");

const PROJECT_ROOT = path.join(__dirname, "..", "..");

function stamp(d) {
  const p2 = (n) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-` +
    `${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`
  );
}

function ensureGitignore() {
  try {
    const file = path.join(PROJECT_ROOT, ".gitignore");
    let content = "";
    try {
      content = fs.readFileSync(file, "utf8");
    } catch (_) {
      content = "";
    }
    if (/^\s*bad-cases\/?\s*$/m.test(content)) return;
    const next = content && !content.endsWith("\n") ? `${content}\nbad-cases/\n` : `${content}bad-cases/\n`;
    fs.writeFileSync(file, next, "utf8");
  } catch (_) {
    // .gitignore 写失败不影响抓包落盘
  }
}

function saveBadCase(payload, options = {}) {
  try {
    const input = payload && typeof payload === "object" ? payload : {};
    const dir =
      options && typeof options === "object" && options.dir
        ? path.resolve(String(options.dir))
        : path.join(PROJECT_ROOT, "bad-cases");
    fs.mkdirSync(dir, { recursive: true });
    const now = new Date();
    const filePath = path.join(dir, `${stamp(now)}.json`);
    const record = {
      timestamp: input.timestamp ? String(input.timestamp) : now.toISOString(),
      stateSnapshot: input.stateSnapshot !== undefined ? input.stateSnapshot : null,
      coachPlan: input.coachPlan !== undefined ? input.coachPlan : null,
      guardAudit: input.guardAudit !== undefined ? input.guardAudit : null,
      note: String(input.note || ""),
    };
    fs.writeFileSync(filePath, JSON.stringify(record, null, 2), "utf8");
    ensureGitignore();
    return { ok: true, filePath };
  } catch (err) {
    return { ok: false, filePath: "", error: String((err && err.message) || err) };
  }
}

module.exports = { saveBadCase };
