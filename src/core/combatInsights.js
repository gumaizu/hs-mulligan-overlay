"use strict";

/**
 * 实战反哺核心模块（纯 Node，零 Electron）：
 *   1. 从 Power.log 提取己方完整胜局（过滤败局/未完成/战棋、过滤幸运币与衍生牌）；
 *   2. 复用 metaFeedClient.matchMetaDeck 归类到原型 slug，聚合 avgPlayTurn 与高频 combos；
 *   3. 可选生成大白话战术要点（early / late / trap ≤ 35 字），内置统计黑话闸门；
 *   4. 组装严格 < 20,000 B 的 combat-insights.json 产物。
 */

const { PowerLogParser } = require("./powerParser");
const { isCoinCardId } = require("./constants");
const { matchMetaDeck, formatWinRatePct } = require("./metaFeedClient");
const { extractJson } = require("./planCoach");
const { COACH_PERSONA, BANNED_TONE_PHRASES } = require("./coachContext");
const { clipPlanText } = require("./gamePlan");

const MAX_GUIDE_FIELD_CHARS = 35;
const MAX_COMBOS = 3;
const MAX_OUTPUT_BYTES = 19800;
const GUIDE_JARGON_RE = /(?:^|[^a-z])(?:pp|SE)(?=$|[^a-z])|Δ|标准误|置信区间|胜率增益|百分点|显著性|p值|t检验|方差/i;

function resolveCardName(cardId, fallbackName, cardIdIndex) {
  const cid = String(cardId || "").trim();
  const meta = cid && cardIdIndex && typeof cardIdIndex.get === "function" ? cardIdIndex.get(cid) : null;
  return String((meta && meta.name) || fallbackName || "").trim();
}

/**
 * 从单个 Power.log 文本中提取己方获胜的完整对局。
 */
function extractWinningGamesFromLog(logText, { cardIdIndex = null } = {}) {
  if (!logText || typeof logText !== "string") return [];
  const parser = new PowerLogParser();
  const wins = [];
  let current = null;

  const ensureCurrent = () => {
    if (!current) current = { seenCards: new Set(), plays: [] };
    return current;
  };

  parser.on("game:create", () => {
    current = { seenCards: new Set(), plays: [] };
  });

  parser.on("mulligan:start", (payload) => {
    const cur = ensureCurrent();
    for (const c of (payload && payload.mulliganCards) || []) {
      if (!c) continue;
      if (isCoinCardId(c.cardId)) continue;
      const name = resolveCardName(c.cardId, c.entityName, cardIdIndex);
      if (name) cur.seenCards.add(name);
    }
  });

  parser.on("card:played", (ev) => {
    if (!ev || ev.isCoinCard || isCoinCardId(ev.cardId)) return;
    const ent = ev.entityId != null ? parser.entities.get(ev.entityId) : null;
    if (ent && ent.isCreated) return;
    const name = resolveCardName(ev.cardId, ev.name || (ent && ent.entityName), cardIdIndex);
    if (!name) return;
    const cur = ensureCurrent();
    cur.seenCards.add(name);
    cur.plays.push({
      turn: Math.max(1, Number(ev.turn) || 1),
      name,
      cardId: String(ev.cardId || ""),
    });
  });

  parser.on("game:end", (payload) => {
    const cur = ensureCurrent();
    if (payload && payload.result === "win" && !payload.ignoredMode) {
      const localPid = payload.localPlayerId;
      if (localPid != null) {
        for (const e of parser.entities.values()) {
          if (!e || e.controller !== localPid || !e.cardId) continue;
          if (e.isCreated || e.isCoinCard || isCoinCardId(e.cardId)) continue;
          if (e.cardType === "HERO" || e.cardType === "HERO_POWER" || e.cardType === "ENCHANTMENT") {
            continue;
          }
          const name = resolveCardName(e.cardId, e.entityName, cardIdIndex);
          if (name) cur.seenCards.add(name);
        }
      }
      wins.push({
        fingerprint: String(payload.fingerprint || ""),
        friendlyClassZh: String(payload.friendlyClassZh || ""),
        oppClassZh: String(payload.oppClassZh || ""),
        turns: Number(payload.turns) || 0,
        seenCards: [...cur.seenCards],
        plays: cur.plays,
      });
    }
    current = null;
  });

  parser.feedText(logText);
  return wins;
}

/**
 * 将胜局聚合到 metaFeed 对应的原型 slug，统计 avgPlayTurn 与同回合高频 combos。
 */
function aggregateCombatInsights(
  games,
  metaFeed,
  { maxCardsPerDeck = 16, maxCombos = MAX_COMBOS } = {}
) {
  const bySlug = new Map();
  const seenFingerprints = new Set();

  for (const g of Array.isArray(games) ? games : []) {
    if (!g) continue;
    if (g.fingerprint) {
      if (seenFingerprints.has(g.fingerprint)) continue;
      seenFingerprints.add(g.fingerprint);
    }
    const match = matchMetaDeck(metaFeed, {
      hero: g.friendlyClassZh,
      seenCards: g.seenCards || [],
    });
    if (!match || !match.slug) continue;

    let acc = bySlug.get(match.slug);
    if (!acc) {
      acc = { cardStats: new Map(), comboCounts: new Map() };
      bySlug.set(match.slug, acc);
    }

    const byTurn = new Map();
    for (const play of Array.isArray(g.plays) ? g.plays : []) {
      if (!play || !play.name) continue;
      const turn = Math.max(1, Number(play.turn) || 1);
      const st = acc.cardStats.get(play.name) || { sumTurn: 0, count: 0 };
      st.sumTurn += turn;
      st.count += 1;
      acc.cardStats.set(play.name, st);

      const list = byTurn.get(turn) || [];
      list.push(play.name);
      byTurn.set(turn, list);
    }

    for (const seq of byTurn.values()) {
      for (let i = 0; i + 1 < seq.length; i++) {
        const a = seq[i];
        const b = seq[i + 1];
        if (!a || !b || a === b) continue;
        const key = `${a}\u0000${b}`;
        acc.comboCounts.set(key, (acc.comboCounts.get(key) || 0) + 1);
      }
    }
  }

  const insights = {};
  for (const [slug, acc] of bySlug.entries()) {
    const cards = [...acc.cardStats.entries()]
      .map(([name, st]) => ({
        name,
        count: st.count,
        avg: Math.round((st.sumTurn / st.count) * 10) / 10,
      }))
      .sort((a, b) => b.count - a.count || a.avg - b.avg || a.name.localeCompare(b.name))
      .slice(0, maxCardsPerDeck)
      .sort((a, b) => a.avg - b.avg || b.count - a.count || a.name.localeCompare(b.name));

    const avgPlayTurn = {};
    for (const c of cards) {
      avgPlayTurn[c.name] = c.avg;
    }

    const combos = [...acc.comboCounts.entries()]
      .map(([key, count]) => {
        const [a, b] = key.split("\u0000");
        return { cards: [a, b], count };
      })
      .sort((a, b) => b.count - a.count || a.cards[0].localeCompare(b.cards[0]))
      .slice(0, maxCombos);

    insights[slug] = { avgPlayTurn, combos };
  }
  return insights;
}

function hasBannedGuideText(text) {
  const s = String(text == null ? "" : text);
  if (GUIDE_JARGON_RE.test(s)) return true;
  return BANNED_TONE_PHRASES.some((phrase) => phrase && s.includes(phrase));
}

function buildDeckGuidePrompt(deck, deckInsight = null, { correction = "" } = {}) {
  const d = deck || {};
  const wr = formatWinRatePct(d.winRate);
  const keeps = (d.mullKeep || []).slice(0, 4).map((c) => c.name).join("、") || "无";
  const drops = (d.mullDrop || []).slice(0, 2).map((c) => c.name).join("、") || "无";
  const fav = (d.favored || []).slice(0, 2).map((m) => m.hero).join("/") || "无";
  const unfav = (d.unfavored || []).slice(0, 2).map((m) => m.hero).join("/") || "无";

  const playTurns = Object.entries((deckInsight && deckInsight.avgPlayTurn) || {});
  const earlyCards = playTurns.filter(([, t]) => t <= 3.5).slice(0, 3).map(([n, t]) => `${n}(${t}费回)`).join("、");
  const lateCards = playTurns.filter(([, t]) => t >= 5).slice(-3).map(([n, t]) => `${n}(${t}费回)`).join("、");
  const combos = ((deckInsight && deckInsight.combos) || []).slice(0, 2).map((c) => c.cards.join("→")).join("；");

  const lines = [
    `你是${COACH_PERSONA}。请为炉石卡组提炼 3 条大白话实战要点。`,
    `【卡组】${d.name || d.slug || "未知"}（${d.hero || ""}）${wr ? ` 胜率${wr}` : ""}`,
    `【留牌参考】必留：${keeps} | 慎留：${drops}`,
    `【对局特征】优势：${fav} | 劣势：${unfav}`,
    ...(earlyCards || lateCards ? [`【实测节奏】前期：${earlyCards || "无"} | 后期：${lateCards || "无"}`] : []),
    ...(combos ? [`【常见连招】${combos}`] : []),
    `铁律：每条严格≤${MAX_GUIDE_FIELD_CHARS}字，只说大白话；严禁出现 pp、SE、Δ、标准误、置信区间、胜率增益，严禁书面套话（${BANNED_TONE_PHRASES.join("、")}）。`,
    ...(correction ? [`【上次不合格】${correction}。请重写并避开禁忌词。`] : []),
    `仅输出JSON：{"early":"前期节奏目标","late":"中后期制胜核心","trap":"常见留牌或打法误区"}`,
  ];
  return lines.join("\n");
}

function parseAndValidateGuide(raw) {
  const obj = extractJson(raw);
  if (!obj) return { ok: false, reason: "JSON格式无效" };

  const out = {};
  for (const field of ["early", "late", "trap"]) {
    const rawVal = String(obj[field] == null ? "" : obj[field]).trim();
    if (!rawVal) return { ok: false, reason: `缺少 ${field} 字段` };
    if (hasBannedGuideText(rawVal)) {
      return { ok: false, reason: `${field} 含统计黑话或禁用套话` };
    }
    out[field] = clipPlanText(rawVal, MAX_GUIDE_FIELD_CHARS);
    if (!out[field]) return { ok: false, reason: `${field} 为空` };
  }
  return { ok: true, guide: out };
}

async function generateDeckGuide(deck, deckInsight = null, { requestText, maxRetries = 1 } = {}) {
  if (typeof requestText !== "function" || !deck) return null;
  let correction = "";
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const prompt = buildDeckGuidePrompt(deck, deckInsight, { correction });
      const raw = await requestText(prompt);
      const check = parseAndValidateGuide(raw);
      if (check.ok) return check.guide;
      correction = check.reason || "不符合字数或用语要求";
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * 组装最终 combat-insights.json 并强制控制在 < 20,000 B（默认 19,800 B 上限）。
 */
function buildCombatInsightsPayload({
  insights = {},
  guides = {},
  source = "hs-mulligan-overlay",
  updatedAt = new Date().toISOString(),
  maxBytes = MAX_OUTPUT_BYTES,
} = {}) {
  const merged = {};
  const slugs = new Set([...Object.keys(insights || {}), ...Object.keys(guides || {})]);
  for (const slug of slugs) {
    const base = (insights && insights[slug]) || {};
    const guide = guides && guides[slug] ? guides[slug] : base.guide || null;
    merged[slug] = {
      avgPlayTurn: { ...(base.avgPlayTurn || {}) },
      combos: Array.isArray(base.combos) ? base.combos.map((c) => ({ cards: [...c.cards], count: c.count })) : [],
      ...(guide ? { guide } : {}),
    };
  }

  const payload = { updatedAt, source, insights: merged };
  const byteSize = () => Buffer.byteLength(JSON.stringify(payload), "utf8");
  const keys = Object.keys(merged);

  // 体积超限时先裁剪各原型 avgPlayTurn 尾部低频项，再兜底裁剪多余条数
  while (byteSize() > maxBytes) {
    let trimmed = false;
    for (let i = keys.length - 1; i >= 0 && byteSize() > maxBytes; i--) {
      const entry = merged[keys[i]];
      const cardKeys = Object.keys(entry.avgPlayTurn);
      if (cardKeys.length > 0) {
        delete entry.avgPlayTurn[cardKeys[cardKeys.length - 1]];
        trimmed = true;
      }
    }
    if (trimmed) continue;
    for (let i = keys.length - 1; i >= 0 && byteSize() > maxBytes; i--) {
      const entry = merged[keys[i]];
      if (entry.combos.length > 0) {
        entry.combos.pop();
        trimmed = true;
      }
    }
    if (trimmed) continue;
    if (keys.length > 0) {
      delete merged[keys.pop()];
    } else {
      break;
    }
  }

  return payload;
}

module.exports = {
  MAX_GUIDE_FIELD_CHARS,
  MAX_COMBOS,
  MAX_OUTPUT_BYTES,
  GUIDE_JARGON_RE,
  extractWinningGamesFromLog,
  aggregateCombatInsights,
  hasBannedGuideText,
  buildDeckGuidePrompt,
  parseAndValidateGuide,
  generateDeckGuide,
  buildCombatInsightsPayload,
};
