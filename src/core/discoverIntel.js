"use strict";

/**
 * 发现三选一的情报层（纯 core，零 Electron）：
 *   ① 对手视角：复用 oppThreatProfile.judgeLine + oppPerspective（推断斩杀 / Outs）；
 *   ② 候选标注：复用 cardRoleTagger.tagCard，按「对手下回合最痛反制」加权；
 *   ③ 发现规则与敌发现预警：来源牌的发现池约束；对手已打发现牌时可能掏出的高威胁牌。
 */

const { nextMana } = require("./tacticalPosture");
const { analyzeOpponentThreats } = require("./oppThreatProfile");
const { buildOppPerspectiveLine } = require("./oppPerspective");
const { getCardEffectText } = require("./cardTextIndex");
const {
  TAG_FACE_DMG,
  TAG_AOE,
  TAG_REMOVAL,
  TAG_SURVIVE,
  TAG_TAUNT,
  TAG_VALUE_CHAIN,
  TAG_CHEAP_SPELL,
  tagCard,
} = require("./cardRoleTagger");

const OPP_PREFIX = "【对手视角】";
const POOL_RULES = [
  ["法术", /法术/],
  ["随从", /随从/],
  ["武器", /武器/],
  ["地标", /地标/],
  ["英雄", /英雄牌/],
  ["传说", /传说/],
  ["野兽", /野兽/],
  ["龙", /龙牌|巨龙/],
  ["机械", /机械/],
  ["恶魔", /恶魔/],
  ["海盗", /海盗/],
  ["元素", /元素/],
  ["鱼人", /鱼人/],
  ["亡灵", /亡灵/],
  ["纳迦", /纳迦/],
  ["图腾", /图腾/],
];
const TYPE_OF = { 法术: "S", 随从: "M", 武器: "W", 英雄: "H", 地标: "L" };
const KIND_ZH = { aoe: "清场", removal: "单解", burn: "直伤", freeze: "冰冻", heal: "回血" };

const clip = (s, n) => {
  const t = String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  if (t.length <= n) return t;
  return n <= 1 ? t.slice(0, n) : `${t.slice(0, n - 1)}…`;
};
const num = (v, d = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};

function textOf(cardId, cardTextIndex) {
  if (!cardId) return "";
  try {
    const hit = getCardEffectText(String(cardId), cardTextIndex);
    if (typeof hit === "string") return hit;
    if (Array.isArray(hit)) return String(hit[2] || hit[0] || "");
    if (hit && typeof hit === "object") return String(hit.text || hit.description || "");
  } catch (_) {
    /* 缺词库不阻断 */
  }
  return "";
}

/** 统一解析对手威胁：显式 oppThreat 优先，否则由 oppInference 现算（与出牌侧同口径）。 */
function threatOf(snap, o) {
  if (o && o.oppThreat && typeof o.oppThreat === "object") return o.oppThreat;
  const inf = o && o.oppInference;
  if (!inf) return null;
  try {
    return analyzeOpponentThreats(inf, {
      nextMana: o.oppNextMana != null ? o.oppNextMana : nextMana(snap, "opp"),
      cardTextIndex: o.cardTextIndex || null,
      db: o.db || null,
    });
  } catch (_) {
    return null;
  }
}

function effHp(unit) {
  const u = unit || {};
  return Math.max(0, num(u.hp, 30) - num(u.damage)) + Math.max(0, num(u.armor));
}

/**
 * 对手视角单行：`【对手视角】可交牌；推断斩杀/Outs`。
 * 两段都装不下时给推断段留预算（斩杀比可交牌更急），总长 <= maxChars。
 */
function buildDiscoverOppLine(snap, opts = {}) {
  const o = opts && typeof opts === "object" ? opts : {};
  const inf = o.oppInference || null;
  const s = snap && typeof snap === "object" ? snap : null;
  if (!inf || !s || !s.opp) return "";
  const raw = Number(o.maxChars);
  const cap = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 96;
  const threat = threatOf(s, o);
  const planLine = clip((threat && threat.judgeLine) || "", 62);
  const nextManaVal = o.oppNextMana != null ? o.oppNextMana : nextMana(s, "opp");
  const base = OPP_PREFIX.length + (planLine ? planLine.length + 1 : 0);
  let perspLine = "";
  try {
    perspLine = buildOppPerspectiveLine(s, {
      oppInference: inf,
      oppNextMana: nextManaVal,
      db: o.db || null,
      cardTextIndex: o.cardTextIndex || null,
      maxChars: Math.max(36, cap - base),
    });
  } catch (_) {
    perspLine = "";
  }
  const parts = [planLine, perspLine].filter(Boolean);
  if (!parts.length) return "";
  return clip(`${OPP_PREFIX}${parts.join("；")}`, cap);
}

/** 从来源牌效果解析发现池约束（类型 / 牌库 / 本职业 / 减费）。 */
function buildDiscoverRuleLine(source, opts = {}) {
  const o = opts && typeof opts === "object" ? opts : {};
  const src = source && typeof source === "object" ? source : null;
  if (!src) return "";
  const text = textOf(String(src.sourceCardId || "").trim(), o.cardTextIndex);
  if (!/发现/.test(text)) return "";
  const rules = [];
  for (const [label, re] of POOL_RULES) {
    if (re.test(text) && rules.length < 2) rules.push(label);
  }
  if (/牌库/.test(text)) rules.push("牌库");
  if (/本职业|你的职业/.test(text)) rules.push("本职业");
  if (/法力值消耗减少|费用减少|消耗减少/.test(text)) rules.push("减费");
  return `【发现规则】${rules.length ? rules.join("+") : "不限类型"}；只比符合规则且用得上的候选。`;
}

/**
 * 候选标注：返回 `{ [1-based index]: "⚠威胁(直伤)"/"★价值(资源)/⚠敌AOE慎铺" }`。
 * 标签只做提示，不替模型做选择；无任何可标注项返回 `{}`。
 */
function annotateCandidates(candidates, snap, opts = {}) {
  const list = Array.isArray(candidates) ? candidates.slice(0, 4) : [];
  const o = opts && typeof opts === "object" ? opts : {};
  const s = snap && typeof snap === "object" ? snap : {};
  const threat = threatOf(s, o);
  const bt = (threat && threat.byType) || {};
  const has = (k) => Array.isArray(bt[k]) && bt[k].length > 0;
  const oppAoe = has("aoe");
  const oppBurn = has("burn");
  const oppRemoval = has("removal");
  const oppHp = effHp(s.opp);
  const out = {};
  list.forEach((c, i) => {
    if (!c) return;
    const typeRaw = TYPE_OF[c.typeLabel] || String(c.typeLabel || "");
    const cost = c.staticCost != null ? c.staticCost : c.cost;
    const t = tagCard({
      cardId: c.cardId || "",
      cost,
      type: typeRaw,
      text: c.effect || "",
      flags: c.flags || null,
    });
    const tg = t.tags || [];
    const isMinion = typeRaw === "M" || typeRaw === "MINION";
    const threatR = [];
    if (tg.includes(TAG_FACE_DMG)) {
      threatR.push(t.damage > 0 && oppHp > 0 && t.damage >= oppHp ? "斩杀" : "直伤");
    }
    if (tg.includes(TAG_AOE)) threatR.push("AOE");
    if (tg.includes(TAG_REMOVAL)) threatR.push("单解");
    const valueR = [];
    if (tg.includes(TAG_VALUE_CHAIN)) valueR.push("资源");
    if (tg.includes(TAG_SURVIVE)) valueR.push("生存");
    if (tg.includes(TAG_TAUNT)) valueR.push("护脸");
    if (tg.includes(TAG_CHEAP_SPELL)) valueR.push("低费");
    let tag = threatR.length
      ? `⚠威胁(${threatR.slice(0, 2).join("/")})`
      : valueR.length
        ? `★价值(${valueR.slice(0, 2).join("/")})`
        : "";
    let ctx = "";
    if (oppAoe && isMinion && !tg.includes(TAG_VALUE_CHAIN) && !tg.includes(TAG_SURVIVE)) {
      ctx = "敌AOE慎铺";
    } else if (oppBurn && (tg.includes(TAG_TAUNT) || tg.includes(TAG_SURVIVE) || tg.includes(TAG_REMOVAL))) {
      ctx = "克敌直伤";
    } else if (oppRemoval && isMinion && (num(c.atk) >= 4 || num(cost) >= 5)) {
      ctx = "敌单解慎押";
    }
    if (ctx) tag = tag ? `${tag}·${ctx}` : `⚠${ctx}`;
    if (tag) out[i + 1] = tag;
  });
  return out;
}

/**
 * 敌发现预警：对手已打出的「发现」牌会扩充其未交牌池，下回合可能掏出清单外的解/直伤。
 * 只提示类型与推断池内已匹配的高威胁牌，不臆造具体选项。
 */
function buildOppDiscoverWarning(snap, opts = {}) {
  const o = opts && typeof opts === "object" ? opts : {};
  const s = snap && typeof snap === "object" ? snap : {};
  const played = Array.isArray(o.oppPlayed)
    ? o.oppPlayed
    : Array.isArray(s.opp && s.opp.playedCards)
      ? s.opp.playedCards
      : [];
  const hits = [];
  for (const c of played) {
    if (!c) continue;
    const id = String(c.cardId || "").trim();
    const txt = textOf(id, o.cardTextIndex) || String(c.text || "");
    if (!/发现/.test(txt)) continue;
    const name = String(c.name || id).trim();
    if (!name || hits.some((h) => h.name === name)) continue;
    hits.push({ name, txt, cost: num(c.cost) });
  }
  if (!hits.length) return "";
  const top = hits.sort((a, b) => b.cost - a.cost)[0];
  const rules = [];
  for (const [label, re] of POOL_RULES) {
    if (re.test(top.txt) && rules.length < 2) rules.push(label);
  }
  const threat = threatOf(s, o);
  const ts = threat && Array.isArray(threat.threats) ? threat.threats : [];
  const names = [];
  for (const t of ts) {
    if (t && t.name && !names.includes(t.name) && names.length < 2) names.push(t.name);
  }
  const kinds = [];
  for (const k of ["aoe", "removal", "burn", "freeze", "heal"]) {
    const list = threat && threat.byType ? threat.byType[k] : null;
    if (Array.isArray(list) && list.length && kinds.length < 2) kinds.push(KIND_ZH[k]);
  }
  const pool = rules.length ? `${rules.join("+")}发现` : "发现";
  const tail = names.length
    ? `下回合可能掏出${names.join("/")}${kinds.length ? `(${kinds.join("/")})` : ""}`
    : kinds.length
      ? `下回合可能掏出${kinds.join("/")}牌`
      : "下回合可能掏出意外解/直伤/斩杀";
  return clip(`【敌发现预警】对手已打「${top.name}」(${pool})，${tail}`, 76);
}

/** 汇总三行情报（对手视角 / 敌发现预警 / 发现规则），空项返回空串。 */
function buildDiscoverExtras(snap, opts = {}) {
  const o = opts && typeof opts === "object" ? opts : {};
  const ctx = { oppInference: o.oppInference, cardTextIndex: o.cardTextIndex, db: o.db };
  return {
    opp: o.oppLine || (o.oppInference ? buildDiscoverOppLine(snap, ctx) : ""),
    warn: o.oppWarnLine || buildOppDiscoverWarning(snap, { ...ctx, oppPlayed: o.oppPlayed }),
    rule: o.ruleLine || buildDiscoverRuleLine(o.source, { cardTextIndex: o.cardTextIndex }),
  };
}

/**
 * 发现 Prompt 优先级装配（供 discoverCoach 省字节）：
 * tier 0（候选/发现规则/场面/协议）> 1（对手视角/敌发现预警）> 2（局面/手牌/斩杀/锚点）> 3（低优背景）。
 * 超预算先裁低优，总长 <= max；输入 blocks 保持 Prompt 原顺序，元素为 [tier, text]。
 */
function fitDiscoverPrompt({ blocks = [], max = 2900 } = {}) {
  const list = (Array.isArray(blocks) ? blocks : [])
    .filter((b) => Array.isArray(b) && b[1])
    .map((b) => ({ p: Number(b[0]) || 0, t: String(b[1]) }));
  if (!list.length) return "";
  const cap = Number(max) > 0 ? Math.floor(Number(max)) : 2900;
  const full = list.map((b) => b.t).join("\n");
  if (full.length <= cap) return full;
  const picked = new Map();
  let left = cap;
  for (const p of [0, 1, 2, 3]) {
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (b.p !== p || picked.has(i)) continue;
      const need = b.t.length + 1;
      if (need <= left) {
        picked.set(i, b.t);
        left -= need;
      }
    }
  }
  // 剩余预算裁给第一个装不下的块（优先低优长说明），保留前段避免整块浪费。
  if (left > 24) {
    for (let i = 0; i < list.length; i++) {
      if (picked.has(i)) continue;
      picked.set(i, `${list[i].t.slice(0, left - 2)}…`);
      break;
    }
  }
  const out = [];
  for (let i = 0; i < list.length; i++) if (picked.has(i)) out.push(picked.get(i));
  return out.join("\n");
}

module.exports = {
  buildDiscoverOppLine,
  buildDiscoverRuleLine,
  annotateCandidates,
  buildOppDiscoverWarning,
  buildDiscoverExtras,
  fitDiscoverPrompt,
};
