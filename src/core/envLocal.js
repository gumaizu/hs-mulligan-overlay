"use strict";

/**
 * D83：零依赖 `.env.local` 加载器。
 *
 * 只用 Node 原生 `fs`，不引 `dotenv`。启动时读一次，把 `KEY=VALUE` 塞进 `process.env`：
 *   · 跳过空行、`#` 注释行、没有 `=` 的坏行；
 *   · 允许 `export KEY=VALUE`、允许值两侧的单/双引号；
 *   · **不覆盖**已经显式传入的 `process.env`（命令行 / 系统环境变量优先）。
 *
 * 纯 Node，零 Electron 依赖；密钥只进内存，绝不打印。
 */

const fs = require("fs");

/** 值两端成对引号去掉；行内 `#` 注释按「空格 + #」截断（`AIza#x` 这种不带空格的保留）。 */
function normalizeValue(raw) {
  let v = String(raw == null ? "" : raw).trim();
  const quoted = /^(["'])([\s\S]*)\1$/.exec(v);
  if (quoted) return quoted[2];
  const hash = v.search(/\s#/);
  if (hash >= 0) v = v.slice(0, hash).trim();
  return v;
}

/** 解析 `.env` 文本 → `{KEY: value}`（同名后者覆盖前者，文件内后写的赢）。 */
function parseEnvText(text) {
  const out = {};
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const body = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eq = body.indexOf("=");
    if (eq <= 0) continue;
    const key = body.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    out[key] = normalizeValue(body.slice(eq + 1));
  }
  return out;
}

/**
 * 读取并应用 env 文件。
 * @returns {{loaded:boolean, path:string, applied:string[], kept:string[], error:string}}
 *   `applied` = 本次真正写进 env 的键；`kept` = 已有值、按优先级保留的键。
 */
function loadEnvFile(filePath, { env = process.env, fsImpl = fs } = {}) {
  const result = { loaded: false, path: String(filePath || ""), applied: [], kept: [], error: "" };
  if (!filePath) return result;
  let text = "";
  try {
    if (!fsImpl || typeof fsImpl.existsSync !== "function" || !fsImpl.existsSync(filePath)) {
      return result;
    }
    text = fsImpl.readFileSync(filePath, "utf8");
  } catch (err) {
    // 读不到就当没配：绝不因为 env 文件挂掉启动
    result.error = (err && err.message) || "read failed";
    return result;
  }
  const parsed = parseEnvText(text);
  for (const [key, value] of Object.entries(parsed)) {
    const current = env[key];
    if (current != null && String(current).trim() !== "") {
      result.kept.push(key);
      continue;
    }
    env[key] = value;
    result.applied.push(key);
  }
  result.loaded = true;
  return result;
}

module.exports = {
  parseEnvText,
  loadEnvFile,
};
