"use strict";

// 炉石只读内存桥接层（对标 HDT HearthMirror / 火石 UnitySpy 只读模式）。
// 仅调用 tools/hs-memory-reader/hs-mem-reader.exe 只读进程内存；缺失、超时或大版本偏移失效时安全降级回官方日志与 OCR。
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { getCardByDbfId } = require("../core/openCardDb");

// 便携版读取器由 extraResources 复制到 app.asar 外。
function resolveReaderExe({
  projectDir = path.resolve(__dirname, "../.."),
  isPackaged = false,
  resourcesPath = process.resourcesPath,
} = {}) {
  return path.join(isPackaged ? resourcesPath : projectDir, "tools", "hs-memory-reader", "hs-mem-reader.exe");
}

const DEFAULT_READER_EXE = resolveReaderExe({
  isPackaged: process.type === "browser" && require("electron").app.isPackaged,
});

const HERO_PREFIX_TO_CLASS = {
  HERO_01: "WARRIOR",
  HERO_02: "SHAMAN",
  HERO_03: "ROGUE",
  HERO_04: "PALADIN",
  HERO_05: "HUNTER",
  HERO_06: "DRUID",
  HERO_07: "WARLOCK",
  HERO_08: "MAGE",
  HERO_09: "PRIEST",
  HERO_10: "DEMONHUNTER",
  HERO_11: "DEATHKNIGHT",
};

function heroCardIdToClass(heroCardId) {
  if (!heroCardId) return null;
  const prefix = String(heroCardId).trim().slice(0, 7).toUpperCase();
  return HERO_PREFIX_TO_CLASS[prefix] || null;
}

function defaultExecReader(mode, { exePath = DEFAULT_READER_EXE, timeoutMs = 1800 } = {}) {
  return new Promise((resolve) => {
    if (process.platform !== "win32") return resolve({ ok: false, reason: "non_win32" });
    if (!fs.existsSync(exePath)) return resolve({ ok: false, reason: "reader_exe_missing" });
    try {
      execFile(
        exePath,
        [`--mode=${mode}`],
        { timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
        (err, stdout) => {
          if (err || !stdout) {
            return resolve({ ok: false, reason: err && err.killed ? "timeout" : "exec_failed" });
          }
          try {
            const parsed = JSON.parse(String(stdout).trim());
            if (parsed && typeof parsed === "object") return resolve(parsed);
          } catch {
            // ignore parse error
          }
          resolve({ ok: false, reason: "invalid_json" });
        }
      );
    } catch {
      resolve({ ok: false, reason: "exec_failed" });
    }
  });
}

/** 探测炉石进程、mono-2.0-bdwgc.dll 与核心类（DraftManager / CollectionManager / DeckPickerTrayDisplay）。 */
async function probeMemory(opts = {}) {
  const runner = typeof opts.runner === "function" ? opts.runner : defaultExecReader;
  try {
    return await runner("probe", opts);
  } catch {
    return { ok: false, reason: "runner_threw" };
  }
}

/** 只读读取竞技场当前 3 张候选牌（含传说包）与完整 30/35 张套牌。 */
async function readArenaMemory(opts = {}) {
  const runner = typeof opts.runner === "function" ? opts.runner : defaultExecReader;
  let raw = null;
  try {
    raw = await runner("arena", opts);
  } catch {
    return { ok: false, reason: "runner_threw" };
  }
  if (!raw || raw.ok !== true) {
    return { ok: false, reason: (raw && raw.reason) || "unavailable" };
  }
  const choices = Array.isArray(raw.choices)
    ? raw.choices.map((s) => String(s || "").trim()).filter(Boolean)
    : [];
  const deckCardIds = Array.isArray(raw.deckCardIds)
    ? raw.deckCardIds.map((s) => String(s || "").trim()).filter(Boolean)
    : [];
  const redraftCardIds = Array.isArray(raw.redraftCardIds)
    ? raw.redraftCardIds.map((s) => String(s || "").trim()).filter(Boolean)
    : [];
  const heroClass = heroCardIdToClass(raw.heroCardId) || raw.heroClass || null;
  return {
    ok: true,
    source: "memory",
    underground: Boolean(raw.underground),
    deckSource: raw.deckSource || "",
    heroCardId: raw.heroCardId || "",
    heroClass,
    choices,
    deckCardIds,
    redraftCardIds,
  };
}

function normalizeConstructedDeck(d) {
  if (!d || typeof d !== "object") return null;
  const cardIds = Array.isArray(d.cardIds) ? d.cardIds.map((s) => String(s || "").trim()).filter(Boolean) : [];
  const sideboardCardIds = Array.isArray(d.sideboardCardIds)
    ? d.sideboardCardIds.map((s) => String(s || "").trim()).filter(Boolean)
    : [];
  return {
    id: Number(d.id || 0),
    name: String(d.name || "").trim(),
    heroCardId: String(d.heroCardId || "").trim(),
    heroClass: heroCardIdToClass(d.heroCardId) || null,
    cardIds,
    sideboardCardIds,
  };
}

/** Phase 2：只读读取天梯大厅当前选中卡组（含牛头人侧板与奇利亚斯模块）、全部卡组列表与对局玩家名。 */
async function readConstructedMemory(opts = {}) {
  const runner = typeof opts.runner === "function" ? opts.runner : defaultExecReader;
  let raw = null;
  try {
    raw = await runner("constructed", opts);
  } catch {
    return { ok: false, reason: "runner_threw" };
  }
  if (!raw || raw.ok !== true) {
    return { ok: false, reason: (raw && raw.reason) || "unavailable" };
  }
  const decks = Array.isArray(raw.decks) ? raw.decks.map(normalizeConstructedDeck).filter(Boolean) : [];
  const selectedDeck = normalizeConstructedDeck(raw.selectedDeck) || decks[0] || null;
  const players = Array.isArray(raw.players) ? raw.players.map((s) => String(s || "").trim()).filter(Boolean) : [];
  return {
    ok: true,
    source: "memory",
    selectedDeckId: Number(raw.selectedDeckId || (selectedDeck && selectedDeck.id) || 0),
    selectedDeck,
    decks,
    players,
  };
}

/** Phase 3：只读读取账号全量卡牌收藏与奥术之尘。 */
async function readCollectionMemory(opts = {}) {
  const runner = typeof opts.runner === "function" ? opts.runner : defaultExecReader;
  let raw = null;
  try {
    raw = await runner("collection", opts);
  } catch {
    return { ok: false, reason: "runner_threw" };
  }
  if (!raw || raw.ok !== true) {
    return { ok: false, reason: (raw && raw.reason) || "unavailable" };
  }
  const cards = {};
  if (raw.cardsByDbf && typeof raw.cardsByDbf === "object") {
    for (const [dbfKey, v] of Object.entries(raw.cardsByDbf)) {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) continue;
      const meta = getCardByDbfId(Number(dbfKey));
      const cid = (meta && meta.id) || String(dbfKey);
      cards[cid] = (cards[cid] || 0) + n;
    }
  }
  if (raw.cards && typeof raw.cards === "object") {
    for (const [k, v] of Object.entries(raw.cards)) {
      const n = Number(v);
      if (k && Number.isFinite(n) && n > 0) cards[String(k)] = (cards[String(k)] || 0) + n;
    }
  }
  return {
    ok: true,
    source: "memory",
    dust: Number.isFinite(Number(raw.dust)) ? Number(raw.dust) : -1,
    uniqueCards: Object.keys(cards).length,
    totalOwned: Number(raw.totalOwned || 0),
    cards,
  };
}

module.exports = {
  resolveReaderExe,
  DEFAULT_READER_EXE,
  heroCardIdToClass,
  probeMemory,
  readArenaMemory,
  readConstructedMemory,
  readCollectionMemory,
};
