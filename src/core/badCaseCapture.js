"use strict";

/**
 * 悬浮窗一键抓包存错题：把当前盘面 / 云端方案 / 护栏审计落盘到本地 JSON。
 * 默认写到 bad-cases/YYYYMMDD-HHmmss.json（便携版落在 exe 同级目录），并保证 .gitignore 含 bad-cases/。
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

function resolveDefaultDir() {
  const portable = process.env.PORTABLE_EXECUTABLE_DIR;
  if (portable && String(portable).trim()) {
    return path.join(path.resolve(String(portable).trim()), "bad-cases");
  }
  if (__dirname.includes("app.asar")) {
    return path.join(path.dirname(process.execPath), "bad-cases");
  }
  return path.join(process.cwd(), "bad-cases");
}

function saveBadCase(payload, options = {}) {
  try {
    const input = payload && typeof payload === "object" ? payload : {};
    const dir =
      options && typeof options === "object" && options.dir
        ? path.resolve(String(options.dir))
        : resolveDefaultDir();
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
    return { ok: false, error: String((err && err.message) || err) };
  }
}

module.exports = { saveBadCase, resolveDefaultDir };
