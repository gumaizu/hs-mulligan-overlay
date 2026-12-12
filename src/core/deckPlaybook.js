"use strict";

/**
 * 卡组「高手攻略卡（Playbook）」——按需注入，不做整篇百科（D59）。
 *
 * 为什么是独立模块：攻略卡是**卡组层**的知识（赢法 / 配合锁 / 对阵），
 * 与盘面层的姿态、牌面层的效果文本变更频率完全不同；塞进 `aiCoach` 会让它继续膨胀。
 *
 * 这里只有两件事：
 *   1. `loadPlaybooks(filePath)` —— 从外层注入的本地 JSON 读攻略卡，任何异常都回退 `[]`；
 *   2. `resolvePlaybookHints(playbooks, context)` —— 纯函数，按卡组名/原型 + 职业命中，
 *      每次最多取 2 条提示（配合锁 > 对阵 > 核心赢法），总输出硬顶 90 字。
 *
 * 零 Electron 依赖；不加网络请求；文件缺失/损坏绝不阻断启动。
 */

const fs = require("fs");
const { CLASS_ENUM_TO_ZH, normalizeCardId } = require("./constants");
const { trimEllipsis } = require("./coachContext");

/** 最多两条，且整行（不含 `【卡组思路】` 前缀）不超过 90 字。 */
const MAX_HINTS = 2;
const MAX_HINTS_CHARS = 90;
/** 发现侧只给一句核心赢法，更短，免得挤掉三选一的候选与规则。 */
const MAX_DISCOVER_CHARS = 35;
/** 单条提示上限：比 90 更小的目标，留给第二条与分隔符。 */
const MAX_HINT_CHARS = 45;
const HINT_SEP = "；";

function toList(value) {
  if (Array.isArray(value)) return value.filter((v) => v != null && String(v).trim() !== "");
  if (value == null) return [];
  const s = String(value).trim();
  return s ? [s] : [];
}

function clean(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function normText(value) {
  return String(value || "").replace(/\s+/g, "").trim().toLowerCase();
}

/** 中文职业名与 ENUM 都收，认不出来就原样大写返回。 */
function normalizeClass(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const upper = raw.toUpperCase();
  if (CLASS_ENUM_TO_ZH[upper]) return upper;
  for (const [enumKey, zh] of Object.entries(CLASS_ENUM_TO_ZH)) {
    if (normText(zh) === normText(raw)) return enumKey;
  }
  return upper;
}

/** 对手职业：优先显式字段，否则从原型名里找中文职业名（如「德鲁伊-超凡」）。 */
function resolveOppClass(context) {
  const explicit = normalizeClass(context.oppClass || context.oppClassZh);
  if (explicit) return explicit;
  const archetype = normText(context.oppArchetype || context.oppArchetypeZh);
  if (!archetype) return "";
  for (const [enumKey, zh] of Object.entries(CLASS_ENUM_TO_ZH)) {
    if (archetype.includes(normText(zh))) return enumKey;
  }
  return "";
}

function resolveMatchupKey(matchups, context) {
  if (!matchups || typeof matchups !== "object") return "";
  const cls = resolveOppClass(context);
  if (cls && Object.prototype.hasOwnProperty.call(matchups, cls)) return cls;
  const zh = CLASS_ENUM_TO_ZH[cls];
  if (zh && Object.prototype.hasOwnProperty.call(matchups, zh)) return zh;
  return Object.prototype.hasOwnProperty.call(matchups, "DEFAULT") ? "DEFAULT" : "";
}

/**
 * 卡组命中判据：
 *   - `class` 给了且两边都认得时，职业必须一致；对手/自己的职业未知时只靠 keywords 定。
 *   - `keywords` 命中卡组名或原型名任意一个即可。
 *   - 没写 keywords 时只允许「职业唯一命中」，防止一张兜底卡命中所有卡组。
 */
function playbookMatches(playbook, context) {
  const pbClass = normalizeClass(playbook.class);
  const ctxClass = normalizeClass(context.deckClass);
  if (pbClass && ctxClass && pbClass !== ctxClass) return false;

  const keywords = toList(playbook.keywords).map(normText);
  const hay = normText([context.deckName, context.deckArchetype].filter(Boolean).join(""));
  // 只做「卡组名/原型包含关键词」单向匹配；反过来会让一个字（如「德」）命中「法强德」。
  if (keywords.length) {
    return hay ? keywords.some((k) => hay.includes(k)) : false;
  }
  return Boolean(pbClass && ctxClass);
}

/** 手牌命中配合锁：牌名或 cardId 任一命中即可（牌名是主要来源）。 */
function handHasCards(hand, cards) {
  const owned = new Set();
  for (const card of Array.isArray(hand) ? hand : []) {
    if (!card) continue;
    if (card.name) owned.add(normText(card.name));
    if (card.cardId) owned.add(normalizeCardId(card.cardId).toUpperCase());
  }
  return toList(cards).some((wanted) => {
    const text = String(wanted).trim();
    return owned.has(normText(text)) || owned.has(normalizeCardId(text).toUpperCase());
  });
}

/**
 * 读取攻略卡列表。路径由外层注入（打包后 `data/playbooks.json` 的绝对路径）。
 * 文件不存在、JSON 损坏、顶层结构不对都安全回退 `[]` —— 教练退化成「没有卡组思路」，
 * 姿态、步骤规则、牌面效果这些主流程一概不变。
 */
function loadPlaybooks(filePath, fsImpl = fs) {
  try {
    if (!filePath) return [];
    const raw = JSON.parse(fsImpl.readFileSync(String(filePath), "utf8"));
    const list = Array.isArray(raw) ? raw : raw && Array.isArray(raw.playbooks) ? raw.playbooks : [];
    return list.filter((item) => item && typeof item === "object" && !Array.isArray(item));
  } catch {
    return [];
  }
}

/**
 * 按需提取提示（纯函数）。
 *
 * `context`: `{ deckName, deckArchetype, deckClass, hand, oppClass, oppArchetype, mode }`
 *   - `mode === "discover"`：只取 `winCondition`，单句 ≤35 字，不给配合锁/对阵；
 *   - 否则按 `comboLocks` → `matchups` → `winCondition` 取最多 2 条，整行 ≤90 字。
 *
 * 未命中任何攻略卡返回空串 —— 调用方据此决定要不要出这一行。
 */
function resolvePlaybookHints(playbooks, context = {}) {
  const list = Array.isArray(playbooks) ? playbooks : [];
  const ctx = context && typeof context === "object" ? context : {};
  const matched = list.find((pb) => pb && typeof pb === "object" && playbookMatches(pb, ctx));
  if (!matched) return "";

  const win = clean(matched.winCondition);
  if (ctx.mode === "discover") {
    return win ? trimEllipsis(win, MAX_DISCOVER_CHARS) : "";
  }

  const hints = [];
  // ① 配合锁：只有手里真有那张牌才提。一次只取第一条，避免两条提示讲同一个配合。
  for (const lock of toList(matched.comboLocks)) {
    if (!lock || typeof lock !== "object") continue;
    if (!handHasCards(ctx.hand, lock.cards)) continue;
    const tip = clean(lock.tip);
    if (tip) hints.push(trimEllipsis(tip, MAX_HINT_CHARS));
    break;
  }
  // ② 对阵策略：按对手职业键，没专门写就落 DEFAULT。
  if (hints.length < MAX_HINTS) {
    const key = resolveMatchupKey(matched.matchups, ctx);
    const tip = key ? clean(matched.matchups[key]) : "";
    if (tip) hints.push(trimEllipsis(tip, MAX_HINT_CHARS));
  }
  // ③ 核心赢法：永远垫底，且不超过 35 字。
  if (hints.length < MAX_HINTS && win) {
    hints.push(trimEllipsis(win, MAX_DISCOVER_CHARS));
  }

  let out = "";
  for (const hint of hints) {
    const next = out ? `${out}${HINT_SEP}${hint}` : hint;
    if (next.length > MAX_HINTS_CHARS) break;
    out = next;
  }
  return out ? trimEllipsis(out, MAX_HINTS_CHARS) : "";
}

/**
 * 找到命中的那张攻略卡（D75：`deckProfile` 的 `speed` / `coreCards` 覆盖层要用它）。
 * 与 `resolvePlaybookHints` 共用 `playbookMatches`，命中口径只有一处。
 */
function findPlaybook(playbooks, context = {}) {
  const list = Array.isArray(playbooks) ? playbooks : [];
  const ctx = context && typeof context === "object" ? context : {};
  return list.find((pb) => pb && typeof pb === "object" && playbookMatches(pb, ctx)) || null;
}

module.exports = {
  MAX_HINTS,
  MAX_HINTS_CHARS,
  MAX_DISCOVER_CHARS,
  MAX_HINT_CHARS,
  loadPlaybooks,
  resolvePlaybookHints,
  findPlaybook,
  normalizeClass,
  resolveOppClass,
  playbookMatches,
  handHasCards,
};
