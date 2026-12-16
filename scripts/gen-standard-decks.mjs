// 离线生成标准构筑指纹库：读取 HearthPilot 标准卡组（37.2.2）与中文卡表，
// 解码牌表、推断职业、挑选高危关键牌，写成紧凑编码的 src/core/standardDeckArchetypes.js。
// 用法：node scripts/gen-standard-decks.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const { decodeDeckstring } = require(path.join(ROOT, "src/core/deckDetector.js"));

const HP = path.resolve(ROOT, "..", "HearthPilot");
const SCRAPER = path.resolve(ROOT, "..", "hearthstone-firestone-scraper");
const DECKS_FILE = path.join(HP, "exp/standard-decks-v3722.json");
const ZH_NAMES_FILE = path.join(HP, "client/card_names_zh.json");
const FACTS_FILE = path.join(HP, "fasterstone/facts/violet-hold-2026-09.zhCN.json");
const CARD_META_FILES = [
  path.join(SCRAPER, ".preview/tmp/cards-all.json"),
  path.join(SCRAPER, ".preview/cards.latest.json"),
];
const OUT_FILE = path.join(ROOT, "src/core/standardDeckArchetypes.js");

const CLASS_ZH = {
  DEATHKNIGHT: "死亡骑士",
  DEMONHUNTER: "恶魔猎手",
  DRUID: "德鲁伊",
  HUNTER: "猎人",
  MAGE: "法师",
  PALADIN: "圣骑士",
  PRIEST: "牧师",
  ROGUE: "潜行者",
  SHAMAN: "萨满祭司",
  WARLOCK: "术士",
  WARRIOR: "战士",
};

const CLEAR_RE = /对所有(?:敌方)?(?:随从|角色|敌人)造成|消灭所有随从|对所有其他随从造成/;
const HARD_RE = /消灭一个(?:敌方)?随从|消灭一个敌方随从|摧毁一个|变形为|沉默一个随从/;
const ENGINE_RE = /战吼|亡语|抽|发现|召唤|兆示|古神/;
const MAX_KEY_CARDS = 8;

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function loadCardMeta() {
  for (const file of CARD_META_FILES) {
    if (!fs.existsSync(file)) continue;
    const rows = readJson(file);
    if (!Array.isArray(rows)) continue;
    const byDbf = new Map();
    for (const c of rows) {
      if (c && c.dbfId != null && c.id) byDbf.set(Number(c.dbfId), c);
    }
    return byDbf;
  }
  throw new Error("找不到卡牌元数据 cards-all.json / cards.latest.json");
}

function stripText(s) {
  return String(s || "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
}

function inferHeroClass(cardIds, byDbfId, byCardId) {
  const counts = new Map();
  for (const id of cardIds) {
    const meta = byCardId.get(id);
    const cls = meta && meta.cardClass;
    if (!cls || cls === "NEUTRAL") continue;
    counts.set(cls, (counts.get(cls) || 0) + 1);
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return best ? best[0] : "NEUTRAL";
}

function isKeyCandidate(meta, zhText) {
  const cost = Number(meta.cost) || 0;
  const legend = meta.rarity === "LEGENDARY" || meta.elite === true;
  const clear = CLEAR_RE.test(zhText);
  const hard = HARD_RE.test(zhText);
  const finisher = cost >= 7;
  const engine = cost >= 5 && ENGINE_RE.test(zhText);
  if (!(clear || hard || legend || finisher || engine)) return 0;
  let score = 0;
  if (clear) score = Math.max(score, 100);
  if (hard) score = Math.max(score, 90);
  if (legend) score = Math.max(score, 80);
  if (finisher) score = Math.max(score, 70);
  if (engine) score = Math.max(score, 50);
  return score + cost;
}

function encodeCardList(cards, poolIndex) {
  // 每张牌固定 3 字符：2 位 36 进制卡池下标 + 1 位数量
  return cards
    .map(([cardId, count]) => {
      const idx = poolIndex.get(cardId);
      if (idx == null || idx >= 36 * 36) throw new Error(`卡池下标越界: ${cardId}`);
      return idx.toString(36).toUpperCase().padStart(2, "0") + Number(count).toString(36);
    })
    .join("");
}

function encodeKeyList(keys, keyIndex) {
  // 每张关键牌固定 2 位 36 进制关键牌元数据下标
  return keys
    .map((cardId) => {
      const idx = keyIndex.get(cardId);
      if (idx == null || idx >= 36 * 36) throw new Error(`关键牌下标越界: ${cardId}`);
      return idx.toString(36).toUpperCase().padStart(2, "0");
    })
    .join("");
}

function main() {
  const rawDecks = readJson(DECKS_FILE);
  const zhNames = readJson(ZH_NAMES_FILE);
  const facts = readJson(FACTS_FILE);
  const factsText = facts.text || {};
  const byDbfId = loadCardMeta();

  const byCardId = new Map();
  for (const meta of byDbfId.values()) if (meta && meta.id) byCardId.set(meta.id, meta);

  const deckEntries = [];
  for (const [name, code] of Object.entries(rawDecks)) {
    const decoded = decodeDeckstring(code);
    if (!decoded) throw new Error(`卡组解码失败: ${name}`);
    const cards = [];
    for (const [dbfId, count] of decoded.cards.entries()) {
      const meta = byDbfId.get(Number(dbfId));
      if (!meta) throw new Error(`缺少卡牌元数据 dbfId=${dbfId} (${name})`);
      cards.push([meta.id, Number(count)]);
    }
    const cardIds = cards.map(([id]) => id);
    const heroEnum = inferHeroClass(cardIds, byDbfId, byCardId);
    const heroClass = CLASS_ZH[heroEnum] || "中立";
    deckEntries.push({ name, heroClass, cards });
  }
  deckEntries.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));

  // 全局卡池（按出现顺序收集后排序，保证生成稳定）
  const poolSet = new Set();
  for (const d of deckEntries) for (const [id] of d.cards) poolSet.add(id);
  const pool = [...poolSet].sort();
  const poolIndex = new Map(pool.map((id, i) => [id, i]));

  // 关键牌元数据池：cardPoolIdx,name,cost
  const keySet = new Set();
  const deckKeys = [];
  for (const d of deckEntries) {
    const ranked = [];
    for (const [cardId] of d.cards) {
      const meta = byCardId.get(cardId);
      if (!meta) continue;
      const zhText = stripText((factsText[cardId] && factsText[cardId][1]) || meta.text || "");
      const score = isKeyCandidate(meta, zhText);
      if (score > 0) {
        ranked.push({
          cardId,
          cost: Number(meta.cost) || 0,
          score,
        });
      }
    }
    ranked.sort((a, b) => b.score - a.score || b.cost - a.cost || a.cardId.localeCompare(b.cardId));
    const picked = ranked.slice(0, MAX_KEY_CARDS).map((x) => x.cardId);
    for (const id of picked) keySet.add(id);
    deckKeys.push(picked);
  }
  const keyIds = [...keySet].sort();
  const keyIndex = new Map(keyIds.map((id, i) => [id, i]));
  const keyMeta = keyIds.map((cardId) => {
    const meta = byCardId.get(cardId) || {};
    const name = zhNames[cardId] || meta.name || cardId;
    return `${poolIndex.get(cardId).toString(36).toUpperCase().padStart(2, "0")},${name},${Number(meta.cost) || 0}`;
  });

  const rawRows = deckEntries.map((d, i) => {
    const id = `std${String(i + 1).padStart(2, "0")}`;
    return [
      id,
      d.name,
      d.heroClass,
      encodeCardList(d.cards, poolIndex),
      encodeKeyList(deckKeys[i], keyIndex),
    ];
  });

  const out = `"use strict";
// AUTO-GENERATED by scripts/gen-standard-decks.mjs (standard 37.2.2, ${deckEntries.length} decks).
// 共享卡池 + 固定宽度 36 进制编码；请勿手改，改数据请重跑生成脚本。
const VERSION = "37.2.2";
const POOL = ${JSON.stringify(pool.join(" "))}.split(" ");
const KEY_META = ${JSON.stringify(keyMeta.join("|"))}.split("|").map((s) => {
  const i = s.indexOf(","), j = s.lastIndexOf(",");
  return { cardId: POOL[parseInt(s.slice(0, i), 36)], name: s.slice(i + 1, j), cost: Number(s.slice(j + 1)) || 0 };
});
const RAW = ${JSON.stringify(rawRows)};
const archetypes = RAW.map(([id, name, heroClass, cardsEnc, keysEnc]) => {
  const cards = [];
  for (let i = 0; i < cardsEnc.length; i += 3) {
    cards.push([POOL[parseInt(cardsEnc.slice(i, i + 2), 36)], parseInt(cardsEnc[i + 2], 36) || 0]);
  }
  const keyCards = [];
  for (let i = 0; i < keysEnc.length; i += 2) {
    const k = KEY_META[parseInt(keysEnc.slice(i, i + 2), 36)];
    if (k) keyCards.push({ cardId: k.cardId, name: k.name, cost: k.cost });
  }
  return { id, name, heroClass, cards, keyCards };
});
module.exports = { VERSION, archetypes };
`;
  fs.writeFileSync(OUT_FILE, out, "utf8");
  const bytes = Buffer.byteLength(out, "utf8");
  console.log(`[gen-standard-decks] ${deckEntries.length} decks, pool=${pool.length}, keys=${keyIds.length}, bytes=${bytes}`);
  if (bytes > 16500) console.error(`[gen-standard-decks] WARN: ${bytes} > 16500 bytes`);
}

main();
