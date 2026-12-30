"use strict";

/**
 * 小型原子文件写入（纯 Node，零 Electron 依赖）。
 * 流程：写同目录临时文件 → rename 覆盖目标。任一步失败都清理临时文件并抛出原始错误，
 * 绝不就地截断目标文件，因此失败时磁盘上的原文件保持完整，调用方可安全重试。
 * 注意：不做 fsync，保证的是「失败不留半截文件」，不承诺断电持久性。
 */

const fs = require("fs");
const path = require("path");

let seq = 0;

/**
 * @param {string} filePath 目标文件绝对/相对路径
 * @param {string|Buffer} data 文件内容
 * @param {{fsImpl?: object, encoding?: string}} [opts] fsImpl 可注入用于测试
 * @returns {void} 成功无返回；失败抛出底层错误（目标文件保持原样，临时文件已清理）
 */
function writeFileAtomic(filePath, data, { fsImpl = fs, encoding = "utf8" } = {}) {
  if (!filePath) throw new Error("writeFileAtomic: filePath is required");
  const f = fsImpl || fs;
  f.mkdirSync(path.dirname(filePath), { recursive: true });
  seq = (seq + 1) % 1000000;
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${seq}`;
  let renamed = false;
  try {
    f.writeFileSync(tmpPath, data, encoding);
    f.renameSync(tmpPath, filePath);
    renamed = true;
  } finally {
    if (!renamed) {
      // 临时文件可能尚未创建；清理失败也不影响原文件
      try {
        f.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
    }
  }
}

module.exports = { writeFileAtomic };
