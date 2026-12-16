import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { decodeDeckstring } = require("../src/core/deckDetector");
const { TOKEN_CARD_FALLBACK } = require("../src/core/tokenCardFallback");
const { DARK_GIFT_CARDS } = require("../src/core/darkGiftMeta");
const { normalizeCardId } = require("../src/core/constants");

const ROOT = process.cwd();
const HP_ROOT = path.resolve(ROOT, "..", "HearthPilot");
const OUT_FILE = path.join(ROOT, "src/core/standardTokenFallback.js");
const MAX_BYTES = 17000;

const TYPE_MAP = { 3: "H", 4: "M", 5: "S", 7: "W", 10: "HP", 39: "L" };

function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(HP_ROOT, relPath), "utf8"));
}

function tagVal(card, tagId) {
  if (!card || !Array.isArray(card.tags)) return null;
  const hit = card.tags.find((t) => Array.isArray(t) && t[0] === tagId);
  return hit ? hit[1] : null;
}

function cleanText(raw) {
  let s = String(raw || "")
    .replace(/<[^>]+>/g, "")
    .replace(/[$#](\d+)/g, "$1")
    .replace(/&nbsp;|&/g, "")
    .replace(/\{0\}\{1\}/g, "")
    .replace(/\{0\}/g, "N")
    .replace(/\s+/g, " ")
    .trim();
  if (!s || /^[\s{}0-9N]+$/.test(s)) return "";
  if (s.includes("@")) {
    const parts = s.split("@").map((p) => p.trim()).filter(Boolean);
    if (parts.length > 0) {
      const stripTier = (p) => p.replace(/兆示[一两]次后升级。?/g, "").replace(/（第\d+回合解锁）/g, "").trim();
      const firstClean = stripTier(parts[0]);
      const lastClean = stripTier(parts[parts.length - 1]);
      s = !firstClean ? lastClean : (firstClean === lastClean || parts.length >= 3 || /兆示/.test(s)) ? firstClean : `${firstClean} / 升级:${lastClean}`;
    }
  }
  return s.replace(/\s+([。，、：；！？])/g, "$1").replace(/\|/g, "/").trim();
}

function main() {
  const baseRaw = readJson("fasterstone/facts/violet-hold-2026-09.json");
  const zhRaw = readJson("fasterstone/facts/violet-hold-2026-09.zhCN.json");
  const decksRaw = readJson("exp/standard-decks-v3722.json");
  const zhNamesRaw = readJson("client/card_names_zh.json");

  const byId = new Map();
  const byDbf = new Map();
  for (const c of [...(baseRaw.cards || []), ...((baseRaw.overlay && baseRaw.overlay.cards) || [])]) {
    if (!c || !c.id) continue;
    const id = c.id.toUpperCase();
    const merged = { ...(byId.get(id) || {}), ...c, id };
    byId.set(id, merged);
    if (c.dbf) byDbf.set(Number(c.dbf), merged);
  }

  const zhNames = new Map();
  for (const [k, v] of Object.entries(zhNamesRaw)) zhNames.set(k.toUpperCase(), String(v || "").trim());

  const zhTexts = new Map();
  for (const [k, v] of Object.entries(zhRaw.text || {})) {
    const raw = Array.isArray(v) ? v[1] : v;
    const cleaned = cleanText(raw);
    if (cleaned) zhTexts.set(k.toUpperCase(), cleaned);
  }

  const deckCardCounts = new Map();
  for (const code of Object.values(decksRaw)) {
    const dec = decodeDeckstring(code);
    if (!dec) continue;
    for (const dbf of dec.cards.keys()) {
      const card = byDbf.get(dbf);
      if (!card) continue;
      deckCardCounts.set(card.id, (deckCardCounts.get(card.id) || 0) + 1);
    }
  }

  const existing = new Set([
    ...Object.keys(TOKEN_CARD_FALLBACK).map((k) => k.toUpperCase()),
    ...Object.keys(DARK_GIFT_CARDS).map((k) => k.toUpperCase()),
  ]);

  const rows = [];
  for (const [id, c] of byId.entries()) {
    if (existing.has(id) || existing.has(String(normalizeCardId(id) || "").toUpperCase())) continue;
    const type = TYPE_MAP[tagVal(c, 202)];
    if (!type || tagVal(c, 321) === 1) continue;

    const stem = id.replace(/(?:T\d*|P\d*|H\d*|A\d*|B\d*|C\d*)$/i, "");
    let freq = deckCardCounts.get(stem) || 0;
    if (!freq) {
      for (const [did, df] of deckCardCounts.entries()) {
        if (did === `CORE_${stem}` || id.startsWith(did) || did.replace(/^CORE_/, "") === stem) {
          freq = Math.max(freq, df);
        }
      }
    }
    if (!freq) continue;

    const name = (zhNames.get(id) || String(c.name || "").trim()).replace(/\|/g, "/");
    if (!name) continue;
    const costVal = tagVal(c, 48);
    const cost = costVal != null && Number.isFinite(Number(costVal)) ? Number(costVal) : 0;
    const text = zhTexts.get(id) || "";
    rows.push({ id, name, cost, type, text, freq });
  }

  rows.sort((a, b) => a.id.localeCompare(b.id));

  const strCounts = new Map();
  for (const r of rows) {
    strCounts.set(r.name, (strCounts.get(r.name) || 0) + 1);
    if (r.text) strCounts.set(r.text, (strCounts.get(r.text) || 0) + 1);
  }
  const shared = [];
  const strToIdx = new Map();
  for (const [str, cnt] of strCounts.entries()) {
    if (cnt >= 2 && str.length >= 4) {
      strToIdx.set(str, shared.length);
      shared.push(str);
    }
  }

  const packLines = (list) =>
    list
      .map((r) => {
        const n = strToIdx.has(r.name) ? `^${strToIdx.get(r.name)}` : r.name;
        const t = !r.text ? "" : strToIdx.has(r.text) ? `^${strToIdx.get(r.text)}` : r.text;
        return t ? `${r.id}|${n}|${r.cost}|${r.type}|${t}` : `${r.id}|${n}|${r.cost}|${r.type}`;
      })
      .join("\n");

  const renderCode = (list) => `"use strict";

/**
 * 37.2.2 标准模式 52 套卡组关联非 collectible 衍生牌/技能/地标离线精简字典（自动生成）。
 * 生成脚本：scripts/gen-standard-tokens.mjs
 */

const { normalizeCardId } = require("./constants");

const SHARED = ${JSON.stringify(shared)};
const RAW_ROWS = ${JSON.stringify(packLines(list))};
const dec = (s) => (s && s.startsWith("^") ? SHARED[Number(s.slice(1))] || "" : String(s || ""));

const STANDARD_TOKEN_ROWS = Object.create(null);
for (const line of RAW_ROWS.split("\\n")) {
  if (!line) continue;
  const [id, rawName, costStr, type, rawText = ""] = line.split("|");
  STANDARD_TOKEN_ROWS[id] = { name: dec(rawName), cost: Number(costStr) || 0, type, text: dec(rawText) };
}

function lookupStandardToken(rawId) {
  const id = String(rawId || "").trim();
  if (!id) return null;
  const upper = id.toUpperCase();
  if (STANDARD_TOKEN_ROWS[upper]) return STANDARD_TOKEN_ROWS[upper];
  const norm = String(normalizeCardId(id) || "").toUpperCase();
  return (norm && STANDARD_TOKEN_ROWS[norm]) || null;
}

function mergeStandardTokenNames(extraNames) {
  if (!extraNames || typeof extraNames.set !== "function") return extraNames;
  for (const [id, entry] of Object.entries(STANDARD_TOKEN_ROWS)) {
    if (!entry || !entry.name) continue;
    if (!extraNames.has(id)) extraNames.set(id, entry.name);
    const norm = normalizeCardId(id);
    if (norm && !extraNames.has(norm)) extraNames.set(norm, entry.name);
  }
  return extraNames;
}

module.exports = {
  STANDARD_TOKEN_ROWS,
  lookupStandardToken,
  mergeStandardTokenNames,
};
`;

  let selected = rows;
  let code = renderCode(selected);
  let bytes = Buffer.byteLength(code, "utf8");
  if (bytes > MAX_BYTES) {
    selected = rows.filter((r) => r.freq >= 2 || /^EDR_846|^BE_017|^BE_013|^BE_009|^BE_784|^DINO_410|^TLC_100|^CATA_/.test(r.id));
    code = renderCode(selected);
    bytes = Buffer.byteLength(code, "utf8");
  }
  if (bytes > MAX_BYTES) {
    throw new Error(`Generated standardTokenFallback.js is ${bytes} B (> ${MAX_BYTES} B limit)`);
  }
  fs.writeFileSync(OUT_FILE, code, "utf8");
  console.log(`Generated ${path.relative(ROOT, OUT_FILE)}: ${selected.length}/${rows.length} entries, ${bytes} B`);
}

main();
