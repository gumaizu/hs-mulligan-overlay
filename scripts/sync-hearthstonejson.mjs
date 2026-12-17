// 洁净室 HearthstoneJSON 开放卡牌数据管线（CC0-1.0）。
// 拉取 zhCN cards.json -> 纯函数 compileOpenCardIndex 裁剪 -> 紧凑单行 data/cards-open.json。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SOURCE_URL = "https://api.hearthstonejson.com/v1/latest/zhCN/cards.json";
export const LICENSE = "CC0-1.0";

const KEEP_TYPES = new Set(["MINION", "SPELL", "WEAPON", "LOCATION", "HERO", "HERO_POWER"]);
const SKIP_SETS = new Set([
  "BATTLEGROUNDS",
  "MERCENARIES",
  "LETTUCE",
  "TB",
  "MISSIONS",
  "CREDITS",
  "CHEAT",
  "HERO_SKINS",
  "SLUSH",
]);
const KEEP_FIELDS = [
  "id",
  "dbfId",
  "name",
  "type",
  "cardClass",
  "set",
  "cost",
  "attack",
  "health",
  "durability",
  "races",
  "mechanics",
  "spellDamage",
  "playRequirements",
  "collectible",
];

/** 轻量清洗卡牌效果文本：去标签/[x]/$、压空白换行，单条 <=80 字。 */
export function cleanCardText(raw) {
  let s = String(raw == null ? "" : raw)
    .replace(/<[^>]*>/g, "")
    .replace(/\[x\]/gi, "")
    .replace(/\$/g, "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(s);
  if (chars.length > 80) s = chars.slice(0, 79).join("").trim() + "…";
  return s;
}

function isNonEmpty(v) {
  if (v === undefined || v === null) return false;
  if (typeof v === "string") return v.length > 0;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v).length > 0;
  return true;
}

/** 纯函数：从原始 HearthstoneJSON 数组编译开放卡牌索引；updatedAt 可注入以便单测。 */
export function compileOpenCardIndex(rawCards, build, updatedAt) {
  const cards = {};
  let count = 0;
  for (const raw of Array.isArray(rawCards) ? rawCards : []) {
    if (!raw || !raw.id) continue;
    if (!KEEP_TYPES.has(raw.type)) continue;
    if (SKIP_SETS.has(raw.set)) continue;
    const card = {};
    for (const k of KEEP_FIELDS) {
      if (isNonEmpty(raw[k])) card[k] = Array.isArray(raw[k]) ? raw[k].slice() : raw[k];
    }
    const text = cleanCardText(raw.text);
    if (text) card.text = text;
    cards[card.id] = card;
    count++;
  }
  return {
    _meta: {
      source: "HearthstoneJSON",
      license: LICENSE,
      build: build == null ? null : String(build),
      count,
      updatedAt: updatedAt || new Date().toISOString(),
    },
    cards,
  };
}

export function extractBuild(finalUrl) {
  const m = /\/v1\/([^/]+)\//.exec(String(finalUrl || ""));
  if (!m) return null;
  const seg = decodeURIComponent(m[1]);
  return /^\d+$/.test(seg) ? seg : null;
}

/** 接口未发生重定向时（直接 200 返回 latest），从 /v1/ 目录清单取最大构建号。 */
async function resolveLatestBuild() {
  const res = await fetch("https://api.hearthstonejson.com/v1/", { signal: AbortSignal.timeout(20000) });
  if (!res.ok) return null;
  const html = await res.text();
  let max = null;
  for (const m of html.matchAll(/\/v1\/(\d+)\//g)) {
    const n = m[1];
    if (max === null || n.length > max.length || (n.length === max.length && n > max)) max = n;
  }
  return max;
}

async function main() {
  const res = await fetch(SOURCE_URL, { redirect: "follow", signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const build = extractBuild(res.url || SOURCE_URL) || (await resolveLatestBuild()) || "latest";
  const raw = await res.json();
  const out = compileOpenCardIndex(raw, build);
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  const dest = path.join(root, "data", "cards-open.json");
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, JSON.stringify(out), "utf8");
  console.log(
    `[sync:cards] build=${out._meta.build} count=${out._meta.count} -> ${dest} (${fs.statSync(dest).size} B)`
  );
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().catch((err) => {
    console.error("[sync:cards] 失败:", err && err.message ? err.message : err);
    process.exit(1);
  });
}
