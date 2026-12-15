"use strict";

const fs = require("fs");
const path = require("path");
const { normalizeCardId } = require("./constants");
const { stripCardText, MAX_HAND_EFFECT_CHARS } = require("./coachContext");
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
 * 全量卡牌数组 → 只补 `map` 里没有的键（调用顺序决定优先级，D58 起 all → latest）。
 * `text` 用 `@` 分隔多个状态变体（如「还剩N点 / 已经就绪」），取第一段即可。
 * 只收「有 id 且清洗后非空」的条目，避免把 36,803 条全量牌都常驻内存。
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

/** 提取附魔及非 collectible 衍生法术的中文名（线上 dbf-map 只有 collectible 卡）。 */
function buildExtraNames(rows) {
  const map = new Map();
  if (!Array.isArray(rows)) return map;
  for (const card of rows) {
    if (!card || typeof card !== "object" || !card.name) continue;
    const isEnch = card.type === "ENCHANTMENT";
    const isDerivedSpell = !card.collectible && card.type === "SPELL" && (card.text || card.collectionText);
    if (!isEnch && !isDerivedSpell) continue;
    const key = normalizeCardId(card.id);
    if (key && !map.has(key)) map.set(key, String(card.name).trim());
  }
  return map;
}

/** 读一个 JSON 牌表文件；不是数组就当缺失。 */
function readRows(filePath) {
  const rows = JSON.parse(fs.readFileSync(filePath, "utf8"));
  return Array.isArray(rows) ? rows : null;
}

/** 官方牌表的 `collectible` 标记：`cards.json` 里筛出来的子集与 `cards.collectible.json` 逐 id 相同。 */
function isCollectible(card) {
  return !!card && card.collectible === true;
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
        const baseStats = new Map(Object.entries(cached.baseStats));
        const extraNames = mergeTokenFallbackNames(new Map(Object.entries(cached.extraNames)));
        return {
          map,
          baseStats,
          extraNames,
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
  const put = (id, name, cost, type) => {
    const key = normalizeCardId(id);
    if (!key || map.has(key)) return;
    const rawType = String(type || "");
    const t =
      rawType === "MINION" ? "M"
        : rawType === "SPELL" ? "S"
          : rawType === "WEAPON" ? "W"
            : rawType === "LOCATION" ? "L"
              : rawType === "HERO" ? "H"
                : rawType;
    const numCost = Number(cost);
    map.set(key, {
      cardId: key,
      name: String(name || key),
      cost: cost === "-" || cost == null ? "-" : Number.isFinite(numCost) ? numCost : "-",
      type: t,
      isDamage: false,
      isQuest: false,
    });
  };
  const feedRows = (filePath) => {
    if (!filePath) return;
    try {
      const rows = readRows(filePath);
      if (!Array.isArray(rows)) return;
      for (const c of rows) {
        if (c && c.id) put(c.id, c.name, c.cost, c.type);
      }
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
      const raw = parseWindowAssignment(fs.readFileSync(filePath, "utf8"), VAR_MARKER);
      if (raw && typeof raw === "object") {
        for (const [id, row] of Object.entries(raw)) {
          if (Array.isArray(row)) put(id, row[0], row[1], "");
        }
      }
    }
  } catch {
    /* 旧 payload 坏就跳过 */
  }
  return map;
}

module.exports = {
  FILENAME,
  VAR_MARKER,
  PREVIEW_FILENAME,
  ALL_FILENAME,
  CARD_TEXT_CACHE_FILE,
  buildCardIdIndexFromLocal,
  buildCardTextMap,
  buildBaseStats,
  buildExtraNames,
  mergePreviewCards,
  resolveCardTextsFile,
  resolvePreviewFile,
  resolvePreviewCardsFile,
  resolveAllCardsFile,
  loadCardTextIndex,
  loadCardTextIndexAsync,
  getCardEffectText,
};
