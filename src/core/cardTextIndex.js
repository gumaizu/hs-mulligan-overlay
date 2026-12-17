"use strict";

const fs = require("fs");
const path = require("path");
const { normalizeCardId } = require("./constants");
const {
  MAX_HAND_EFFECT_CHARS,
  buildCardTextMap,
  mergePreviewCards,
  buildBaseStats,
  buildExtraNames,
  isCollectible,
  mergeCardIdRows,
  mergeLegacyCardIdRaw,
} = require("./cardTextClean");
const { defaultCandidateDirs, parseWindowAssignment } = require("./localDataSource");
const { lookupTokenFallback, mergeTokenFallbackNames } = require("./tokenCardFallback");

/**
 * 卡牌中文效果文本索引。
 *
 * 三源，都只读兄弟仓库、不发网络请求（D58 反转了主副优先级）：
 *   1. `.preview/cards.all.json`（官方全量，36,803 条含**非 collectible 衍生牌**，
 *      例如「皎洁月光 TLC_100t12」）—— 最高优先。
 *   2. `.preview/cards.latest.json`（官方 collectible 子集，8,342 条）—— 补 ① 的缺，
 *      也是老仓库没有 cards.all.json 时的主力。
 *   3. `deploy/output/card_texts.js`（`window.CARD_TEXTS = {cardId: [名, 费, 文本]}`，
 *      旧爬虫 payload，约 627 张）—— **只补前两源都缺的卡**，且它自带 `&` /
 *      `~GAMEPLAY ASPROXY` 垃圾，靠 `stripCardText` 清。
 *
 * 索引按 `normalizeCardId` 归一（`CORE_CS2_024` → `CS2_024`），值已剥标签并压到上限字数。
 * 三个源都缺就是没有效果文本 —— 调用方必须容忍空 Map。
 * 纯 Node/JS，无 Electron 依赖（AGENTS.md §2）。
 */

const FILENAME = "card_texts.js";
const VAR_MARKER = "window.CARD_TEXTS";
const PREVIEW_FILENAME = "cards.latest.json";
const ALL_FILENAME = "cards.all.json";
const CARD_TEXT_CACHE_FILE = "card-text-index.v1.json";
const CARD_TEXT_CACHE_VERSION = 3;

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
 * 官方 JSON 探测：候选目录本身、其父目录、祖父目录下的 `.preview/<filename>`。
 * 因为旧 payload 在 `deploy/output/`，而 `.preview/` 在仓库根，两者差两级。
 */
function resolvePreviewFile(candidateDirs, filename) {
  const dirs = Array.isArray(candidateDirs) && candidateDirs.length
    ? candidateDirs
    : defaultCandidateDirs();
  const seen = new Set();
  for (const raw of dirs) {
    if (!raw) continue;
    try {
      const dir = path.resolve(String(raw));
      const probes = [
        path.join(dir, ".preview", filename),
        path.join(dir, filename),
        path.join(dir, "..", ".preview", filename),
        path.join(dir, "..", "..", ".preview", filename),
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

function resolvePreviewCardsFile(candidateDirs) {
  return resolvePreviewFile(candidateDirs, PREVIEW_FILENAME);
}

/** 官方全量牌表（含非 collectible 衍生牌）；老仓库没有这个文件时返回 null。 */
function resolveAllCardsFile(candidateDirs) {
  return resolvePreviewFile(candidateDirs, ALL_FILENAME);
}

/** 读一个 JSON 牌表文件；不是数组就当缺失。 */
function readRows(filePath) {
  const rows = JSON.parse(fs.readFileSync(filePath, "utf8"));
  return Array.isArray(rows) ? rows : null;
}

/**
 * 读并解析本地卡牌文本。任何异常（文件缺失/损坏）都降级，绝不抛。
 * 返回 `{ map, baseStats, allPath, previewPath, filePath, size }`；`size` 是命中卡牌数，供启动日志用。
 *
 * 优先级（D58）：`cards.all.json` → `cards.latest.json` → `card_texts.js`。
 * 旧版是反过来的：旧 payload 压过官方，112 张卡的文本对不上（清洗 `&` 后仍有 17 张不同），
 * 且它自带 `&` / `~GAMEPLAY` 垃圾。
 * 印刷值（baseStats）仍只认 collectible —— 全量在就从同一份 rows 里筛，保住 D38 的既有结果。
 */
function loadCardTextIndex({ dirs = null, maxChars = MAX_HAND_EFFECT_CHARS } = {}) {
  const map = new Map();
  const baseStats = new Map();
  let extraNames = new Map();
  const paths = { allPath: null, previewPath: null, filePath: null };
  try {
    paths.allPath = resolveAllCardsFile(dirs);
  } catch {
    // 探测失败当没有
  }
  try {
    paths.previewPath = resolvePreviewCardsFile(dirs);
  } catch {
    // 探测失败当没有
  }
  let allRows = null;
  // ① 官方全量：最高优先，先落文字（含非 collectible 衍生牌）。
  try {
    if (paths.allPath) {
      allRows = readRows(paths.allPath);
      if (allRows) {
        mergePreviewCards(map, allRows, maxChars);
        extraNames = buildExtraNames(allRows);
      }
    }
  } catch {
    // 全量坏了不影响另外两源
  }
  // ② 印刷值：全量在就先从它里面筛 collectible 子集，省掉 3.47MB 的二次解析；
  //    筛不出来（老仓库/字段缺失）才回退读 cards.latest.json，顺带补它的缺。
  const colRows = allRows ? allRows.filter(isCollectible) : null;
  if (colRows && colRows.length > 0) {
    for (const [k, v] of buildBaseStats(colRows)) baseStats.set(k, v);
  } else if (paths.previewPath) {
    try {
      const rows = readRows(paths.previewPath);
      if (rows) {
        mergePreviewCards(map, rows, maxChars);
        for (const [k, v] of buildBaseStats(rows)) baseStats.set(k, v);
      }
    } catch {
      // collectible 坏了就用全量结果
    }
  }
  allRows = null;
  // ③ 旧爬虫 payload：只补前两源都缺的卡。
  try {
    paths.filePath = resolveCardTextsFile(dirs);
    if (paths.filePath) {
      const raw = parseWindowAssignment(fs.readFileSync(paths.filePath, "utf8"), VAR_MARKER);
      for (const [k, v] of buildCardTextMap(raw, maxChars)) if (!map.has(k)) map.set(k, v);
    }
  } catch {
    // 旧 payload 坏了不影响官方两源
  }
  mergeTokenFallbackNames(extraNames);
  return {
    map,
    baseStats,
    extraNames,
    allPath: paths.allPath || null,
    previewPath: paths.previewPath || null,
    filePath: paths.filePath || null,
    size: map.size,
  };
}

async function computeCardTextSignature({ allPath = null, previewPath = null, filePath = null } = {}) {
  const parts = [];
  for (const [label, p] of [
    ["all", allPath],
    ["preview", previewPath],
    ["legacy", filePath],
  ]) {
    if (!p) {
      parts.push(`${label}:none`);
      continue;
    }
    try {
      const st = await fs.promises.stat(p);
      parts.push(`${label}:${st.mtimeMs}:${st.size}`);
    } catch {
      parts.push(`${label}:missing`);
    }
  }
  return parts.join("|");
}

async function readRowsAsync(filePath) {
  const rows = JSON.parse(await fs.promises.readFile(filePath, "utf8"));
  return Array.isArray(rows) ? rows : null;
}

/**
 * 异步读取本地卡牌文本索引，并按源文件 mtime:size 签名读写精简磁盘缓存。
 * 命中缓存直接跳过 36,803 条全量正则清洗；缓存缺失/损坏/签名过期自动重建。
 */
async function loadCardTextIndexAsync({
  dirs = null,
  maxChars = MAX_HAND_EFFECT_CHARS,
  cacheDir = "",
} = {}) {
  let allPath = null;
  let previewPath = null;
  let filePath = null;
  try { allPath = resolveAllCardsFile(dirs); } catch { /* noop */ }
  try { previewPath = resolvePreviewCardsFile(dirs); } catch { /* noop */ }
  try { filePath = resolveCardTextsFile(dirs); } catch { /* noop */ }

  const signature = await computeCardTextSignature({ allPath, previewPath, filePath });
  const cachePath = cacheDir ? path.join(cacheDir, CARD_TEXT_CACHE_FILE) : "";
  if (cachePath && signature) {
    try {
      const cached = JSON.parse(await fs.promises.readFile(cachePath, "utf8"));
      if (
        cached &&
        cached.version === CARD_TEXT_CACHE_VERSION &&
        cached.signature === signature &&
        cached.maxChars === maxChars &&
        cached.texts &&
        cached.baseStats &&
        cached.extraNames
      ) {
        const map = new Map(Object.entries(cached.texts));
        return {
          map,
          baseStats: new Map(Object.entries(cached.baseStats)),
          extraNames: mergeTokenFallbackNames(new Map(Object.entries(cached.extraNames))),
          allPath: allPath || null,
          previewPath: previewPath || null,
          filePath: filePath || null,
          size: map.size,
          fromCache: true,
          signature,
        };
      }
    } catch {
      // 缓存未命中或损坏，回退全量异步构建
    }
  }

  const map = new Map();
  const baseStats = new Map();
  let extraNames = new Map();
  let allRows = null;
  try {
    if (allPath) {
      allRows = await readRowsAsync(allPath);
      if (allRows) {
        mergePreviewCards(map, allRows, maxChars);
        extraNames = buildExtraNames(allRows);
      }
    }
  } catch {
    // 全量坏了不影响另外两源
  }
  const colRows = allRows ? allRows.filter(isCollectible) : null;
  if (colRows && colRows.length > 0) {
    for (const [k, v] of buildBaseStats(colRows)) baseStats.set(k, v);
  } else if (previewPath) {
    try {
      const rows = await readRowsAsync(previewPath);
      if (rows) {
        mergePreviewCards(map, rows, maxChars);
        for (const [k, v] of buildBaseStats(rows)) baseStats.set(k, v);
      }
    } catch {
      // collectible 坏了就用全量结果
    }
  }
  allRows = null;
  try {
    if (filePath) {
      const raw = parseWindowAssignment(await fs.promises.readFile(filePath, "utf8"), VAR_MARKER);
      for (const [k, v] of buildCardTextMap(raw, maxChars)) if (!map.has(k)) map.set(k, v);
    }
  } catch {
    // 旧 payload 坏了不影响官方两源
  }

  if (cachePath && signature && map.size > 0) {
    try {
      await fs.promises.mkdir(cacheDir, { recursive: true });
      await fs.promises.writeFile(
        cachePath,
        JSON.stringify({
          version: CARD_TEXT_CACHE_VERSION,
          signature,
          maxChars,
          texts: Object.fromEntries(map),
          baseStats: Object.fromEntries(baseStats),
          extraNames: Object.fromEntries(extraNames),
        }),
        "utf8"
      );
    } catch {
      // 缓存写失败静默吞掉
    }
  }

  mergeTokenFallbackNames(extraNames);
  return {
    map,
    baseStats,
    extraNames,
    allPath: allPath || null,
    previewPath: previewPath || null,
    filePath: filePath || null,
    size: map.size,
    fromCache: false,
    signature,
  };
}

/** 取一张牌的精简效果；无索引或无该牌时走本地衍生物兜底，仍无则返回 ""。 */
function getCardEffectText(cardId, cardTextIndex) {
  if (!cardId) return "";
  const norm = normalizeCardId(cardId);
  if (cardTextIndex && typeof cardTextIndex.get === "function") {
    const hit = cardTextIndex.get(norm) || cardTextIndex.get(norm.toUpperCase());
    if (hit) return hit;
  }
  const fb = lookupTokenFallback(cardId);
  return (fb && fb.text) || "";
}

/**
 * D67：从本地三源牌表构建 `cardIdIndex`（cardId -> {name,cost,type,isDamage}），零网络。
 * 供离线复盘 CLI 用——运行时的 cardIdIndex 由 dataClient 从 dbf-map 构建，离线没法联网取，
 * 但本地牌表字段足够（name/cost/type）。优先级与 loadCardTextIndex 一致：all → latest → card_texts。
 * 只补缺失项，不覆盖已存在的（保住全量表的高优先）。任何异常都返回已建的部分，绝不抛。
 */
function buildCardIdIndexFromLocal({ dirs = null } = {}) {
  const map = new Map();
  const feedRows = (filePath) => {
    if (!filePath) return;
    try {
      mergeCardIdRows(map, readRows(filePath));
    } catch {
      /* 单源损坏不影响其他源 */
    }
  };
  let allPath = null;
  let previewPath = null;
  try { allPath = resolveAllCardsFile(dirs); } catch { /* noop */ }
  try { previewPath = resolvePreviewCardsFile(dirs); } catch { /* noop */ }
  feedRows(allPath);
  feedRows(previewPath);
  // 旧 payload 只补缺：格式 {cardId: [名, 费, 文本]}
  try {
    const filePath = resolveCardTextsFile(dirs);
    if (filePath) {
      mergeLegacyCardIdRaw(map, parseWindowAssignment(fs.readFileSync(filePath, "utf8"), VAR_MARKER));
    }
  } catch {
    /* 旧 payload 坏就跳过 */
  }
  return map;
}

module.exports = {
  PREVIEW_FILENAME,
  ALL_FILENAME,
  CARD_TEXT_CACHE_FILE,
  buildCardIdIndexFromLocal,
  buildCardTextMap,
  resolvePreviewCardsFile,
  resolveAllCardsFile,
  loadCardTextIndex,
  loadCardTextIndexAsync,
  getCardEffectText,
};
