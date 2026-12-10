"use strict";

const fs = require("fs");
const path = require("path");
const { normalizeCardId } = require("./constants");
const { stripCardText, MAX_HAND_EFFECT_CHARS } = require("./coachContext");
const { defaultCandidateDirs, parseWindowAssignment } = require("./localDataSource");

/**
 * 卡牌中文效果文本索引。
 *
 * 双源，都只读兄弟仓库、不发网络请求：
 *   1. 主源 `deploy/output/card_texts.js`（`window.CARD_TEXTS = {cardId: [名, 费, 文本]}`），
 *      与 mulligan_data.js 同目录同套解析方式；只含爬虫抓到的卡（约 627 张）。
 *   2. 兜底源 `.preview/cards.latest.json`（全量数组，含 id/text/collectionText），
 *      **只补主源缺的卡**，例如新版本「费伍德树人 CATA_131」主源就没有。
 *
 * 索引按 `normalizeCardId` 归一（`CORE_CS2_024` → `CS2_024`），值已剥标签并压到上限字数。
 * 两个源都缺就是没有效果文本 —— 调用方必须容忍空 Map。
 * 纯 Node/JS，无 Electron 依赖（AGENTS.md §2）。
 */

const FILENAME = "card_texts.js";
const VAR_MARKER = "window.CARD_TEXTS";
const PREVIEW_FILENAME = "cards.latest.json";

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
 * 兜底源探测：候选目录本身、其父目录、祖父目录下的 `.preview/cards.latest.json`。
 * 因为主源在 `deploy/output/`，而 `.preview/` 在仓库根，两者差两级。
 */
function resolvePreviewCardsFile(candidateDirs) {
  const dirs = Array.isArray(candidateDirs) && candidateDirs.length
    ? candidateDirs
    : defaultCandidateDirs();
  const seen = new Set();
  for (const raw of dirs) {
    if (!raw) continue;
    try {
      const dir = path.resolve(String(raw));
      const probes = [
        path.join(dir, ".preview", PREVIEW_FILENAME),
        path.join(dir, PREVIEW_FILENAME),
        path.join(dir, "..", ".preview", PREVIEW_FILENAME),
        path.join(dir, "..", "..", ".preview", PREVIEW_FILENAME),
      ];
      for (const filePath of probes) {
        const abs = path.resolve(filePath);
        if (seen.has(abs)) continue;
        seen.add(abs);
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return abs;
      }
    } catch {
      // 目录不可读就继续探下一个
    }
  }
  return null;
}

/**
 * `{cardId: [name, cost, text]}` → `Map<归一 cardId, 效果>`。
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
 * 全量卡牌数组 → 只补 `map` 里没有的键。
 * `text` 用 `@` 分隔多个状态变体（如「还剩N点 / 已经就绪」），取第一段即可。
 */
function mergePreviewCards(map, rows, maxChars = MAX_HAND_EFFECT_CHARS) {
  if (!Array.isArray(rows)) return map;
  for (const card of rows) {
    if (!card || typeof card !== "object") continue;
    const key = normalizeCardId(card.id);
    if (!key || map.has(key)) continue;
    const rawText = card.text || card.collectionText || "";
    const text = stripCardText(String(rawText).split("@")[0], maxChars);
    if (text) map.set(key, text);
  }
  return map;
}

/**
 * 印刷基础值索引（D38）：`Map<归一 cardId, {cost, atk, hp}>`。
 *
 * 站点 dbf-map 只有 name/cost/type，没有攻击力与生命值，而「5/6(原3/4)」这种差量提示
 * 必须知道印刷值才做得出来。全量卡牌文件里正好有，顺手建一份。
 */
function buildBaseStats(rows) {
  const map = new Map();
  if (!Array.isArray(rows)) return map;
  for (const card of rows) {
    if (!card || typeof card !== "object") continue;
    const key = normalizeCardId(card.id);
    if (!key || map.has(key)) continue;
    const stat = {};
    const cost = Number(card.cost);
    if (card.cost != null && Number.isFinite(cost)) stat.cost = cost;
    const atk = Number(card.attack);
    if (card.attack != null && Number.isFinite(atk)) stat.atk = atk;
    const hp = Number(card.health);
    if (card.health != null && Number.isFinite(hp)) stat.hp = hp;
    if (Object.keys(stat).length > 0) map.set(key, stat);
  }
  return map;
}

/**
 * 读并解析本地卡牌文本。任何异常（文件缺失/损坏）都降级成空 Map，绝不抛。
 * 返回 `{ map, baseStats, filePath, previewPath, size }`；`size` 是命中卡牌数，供启动日志用。
 */
function loadCardTextIndex({ dirs = null, maxChars = MAX_HAND_EFFECT_CHARS } = {}) {
  let filePath = null;
  let previewPath = null;
  const map = new Map();
  const baseStats = new Map();
  try {
    filePath = resolveCardTextsFile(dirs);
    if (filePath) {
      const raw = parseWindowAssignment(fs.readFileSync(filePath, "utf8"), VAR_MARKER);
      for (const [k, v] of buildCardTextMap(raw, maxChars)) map.set(k, v);
    }
  } catch {
    // 主源坏了不影响兜底源
  }
  try {
    previewPath = resolvePreviewCardsFile(dirs);
    if (previewPath) {
      const rows = JSON.parse(fs.readFileSync(previewPath, "utf8"));
      mergePreviewCards(map, rows, maxChars);
      for (const [k, v] of buildBaseStats(rows)) baseStats.set(k, v);
    }
  } catch {
    // 兜底源坏了就用主源结果
  }
  return {
    map,
    baseStats,
    filePath: filePath || null,
    previewPath: previewPath || null,
    size: map.size,
  };
}

/** 取一张牌的精简效果；无索引或无该牌时返回 ""。 */
function getCardEffectText(cardId, cardTextIndex) {
  if (!cardId || !cardTextIndex || typeof cardTextIndex.get !== "function") return "";
  return cardTextIndex.get(normalizeCardId(cardId)) || "";
}

module.exports = {
  FILENAME,
  VAR_MARKER,
  PREVIEW_FILENAME,
  buildCardTextMap,
  buildBaseStats,
  mergePreviewCards,
  resolveCardTextsFile,
  resolvePreviewCardsFile,
  loadCardTextIndex,
  getCardEffectText,
};
