"use strict";

const fs = require("fs");
const path = require("path");
const { normalizeCardId } = require("./constants");
const { stripCardText, MAX_HAND_EFFECT_CHARS } = require("./coachContext");
const { defaultCandidateDirs, parseWindowAssignment } = require("./localDataSource");

/**
 * 卡牌中文效果文本索引。
 *
 * 数据来自兄弟仓库 `deploy/output/card_texts.js`（`window.CARD_TEXTS = {cardId: [名, 费, 文本]}`），
 * 与 mulligan_data.js 同一目录、同一套只读消费方式：**不写兄弟仓库、不发网络请求**。
 * 索引按 `normalizeCardId` 归一（`CORE_CS2_024` → `CS2_024`），值已剥标签并压到 22 字内。
 *
 * 覆盖不全（只含爬虫抓到的卡），缺失就是没有效果文本 —— 调用方必须容忍空 Map。
 * 纯 Node/JS，无 Electron 依赖（AGENTS.md §2）。
 */

const FILENAME = "card_texts.js";
const VAR_MARKER = "window.CARD_TEXTS";

function resolveCardTextsFile(candidateDirs) {
  const dirs = Array.isArray(candidateDirs) && candidateDirs.length
    ? candidateDirs
    : defaultCandidateDirs();
  for (const raw of dirs) {
    if (!raw) continue;
    try {
      const dir = path.resolve(String(raw));
      const candidates = [path.join(dir, FILENAME), path.join(dir, "output", FILENAME)];
      for (const filePath of candidates) {
        if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) return filePath;
      }
    } catch {
      // 目录不可读就继续探下一个
    }
  }
  return null;
}

/**
 * `{cardId: [name, cost, text]}` → `Map<归一 cardId, 22字内效果>`。
 * 同名归一冲突（`CORE_X` 与 `X`）时保留先出现的，避免长短版本来回覆盖。
 */
function buildCardTextMap(raw, maxChars = MAX_HAND_EFFECT_CHARS) {
  const map = new Map();
  if (!raw || typeof raw !== "object") return map;
  for (const [rawId, row] of Object.entries(raw)) {
    if (!Array.isArray(row)) continue;
    const key = normalizeCardId(rawId);
    if (!key || map.has(key)) continue;
    const text = stripCardText(row[2], maxChars);
    if (text) map.set(key, text);
  }
  return map;
}

/**
 * 读并解析本地卡牌文本。任何异常（文件缺失/损坏）都降级成空 Map，绝不抛。
 * 返回 `{ map, filePath, size }`；`size` 是命中卡牌数，供启动日志用。
 */
function loadCardTextIndex({ dirs = null, maxChars = MAX_HAND_EFFECT_CHARS } = {}) {
  let filePath = null;
  try {
    filePath = resolveCardTextsFile(dirs);
    if (!filePath) return { map: new Map(), filePath: null, size: 0 };
    const raw = parseWindowAssignment(fs.readFileSync(filePath, "utf8"), VAR_MARKER);
    const map = buildCardTextMap(raw, maxChars);
    return { map, filePath, size: map.size };
  } catch {
    return { map: new Map(), filePath: filePath || null, size: 0 };
  }
}

/** 取一张牌的精简效果；无索引或无该牌时返回 ""。 */
function getCardEffectText(cardId, cardTextIndex) {
  if (!cardId || !cardTextIndex || typeof cardTextIndex.get !== "function") return "";
  return cardTextIndex.get(normalizeCardId(cardId)) || "";
}

module.exports = {
  FILENAME,
  VAR_MARKER,
  buildCardTextMap,
  resolveCardTextsFile,
  loadCardTextIndex,
  getCardEffectText,
};
