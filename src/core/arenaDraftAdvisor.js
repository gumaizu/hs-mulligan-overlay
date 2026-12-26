"use strict";

// 地下竞技场选牌 3 选 1 推荐与中文 OCR 模糊匹配（纯 Node，零 Electron 依赖）。
const { getAllArenaTiers, getArenaTier, getArenaTierByName } = require("./arenaTierDb");
const { scoreDraftSynergy } = require("./arenaComboDb");

function cleanOcrName(raw) {
  return String(raw == null ? "" : raw)
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[0-9a-zA-Z\s·•・\-—_'"“”‘’()（）【】[\].,，。!！?？:：|\\/]/g, "")
    .trim();
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = new Array(n + 1);
  let curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

function similarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b) || b.includes(a)) {
    const ratio = Math.min(a.length, b.length) / Math.max(a.length, b.length);
    return 0.72 + 0.28 * ratio;
  }
  const dist = levenshtein(a, b);
  const levSim = Math.max(0, 1 - dist / Math.max(a.length, b.length));
  // 容忍花体字单字误认（如“一力芒万世”命中“力敌万世” 3/4 个同序字）
  const setA = new Set(a);
  let shared = 0;
  for (const ch of new Set(b)) {
    if (setA.has(ch)) shared += 1;
  }
  const overlapSim = shared >= 2 ? (shared / Math.max(b.length, 1)) * 0.85 : 0;
  return Math.max(levSim, overlapSim);
}

/** 根据 OCR 中文文本模糊匹配地下竞技场评分卡（支持轻微错字/漏字/标点误差）。 */
function matchArenaCardByOcrText(rawText) {
  const exact = getArenaTierByName(rawText);
  if (exact) return { card: exact, confidence: 1 };
  const query = cleanOcrName(rawText);
  if (query.length < 2) return null;

  let best = null;
  let bestScore = 0;
  for (const card of getAllArenaTiers()) {
    const target = cleanOcrName(card.name);
    if (!target) continue;
    const sim = similarity(query, target);
    if (sim > bestScore || (sim === bestScore && best && (card.drawn || 0) > (best.drawn || 0))) {
      bestScore = sim;
      best = card;
    }
  }
  if (!best || bestScore < 0.55) return null;
  return { card: best, confidence: +bestScore.toFixed(3) };
}

function tierTone(tier) {
  if (tier === "S" || tier === "A") return "keep";
  if (tier === "B") return "flex";
  return "toss";
}

function inferHeroClass(matches, draftedCardIds, explicitClass) {
  if (explicitClass) return String(explicitClass).trim().toUpperCase();
  const isSingleClass = (c) =>
    c && c.cardClass && c.cardClass !== "NEUTRAL" && (!Array.isArray(c.classes) || c.classes.length <= 1);
  for (const m of matches) {
    if (m && isSingleClass(m.card)) return m.card.cardClass;
  }
  if (Array.isArray(draftedCardIds)) {
    for (const id of draftedCardIds) {
      const c = getArenaTier(id);
      if (isSingleClass(c)) return c.cardClass;
    }
  }
  return null;
}

function formatRefLine(card, synergy) {
  const bits = [card.name];
  if (synergy && synergy.bonus > 0 && synergy.hits.length > 0) {
    const top = synergy.hits[0].partnerName;
    bits.push(synergy.hits.length > 1 ? `配${top}等${synergy.hits.length}张` : `配${top}`);
    return bits.join(" · ");
  }
  if (card.onCurveDelta != null && Number(card.onCurveDelta) >= 0.04) {
    bits.push(`准时+${Math.round(Number(card.onCurveDelta) * 100)}%`);
  } else if (card.pickRateHighWins != null) {
    bits.push(`6胜选${Math.round(Number(card.pickRateHighWins) * 100)}%`);
  }
  return bits.join(" · ");
}

/** 把 3 个 OCR 文本转成贴牌条可直接渲染的 arenaDraft 3 槽位载荷（含已选卡组配合加分）。 */
function buildArenaDraftStrip(ocrTexts, options = {}) {
  const list = Array.isArray(ocrTexts) ? ocrTexts.slice(0, 3) : [];
  while (list.length < 3) list.push("");

  const draftedCardIds = Array.isArray(options?.draftedCardIds) ? options.draftedCardIds : [];
  const matches = list.map((txt) => matchArenaCardByOcrText(txt));
  const heroClass = inferHeroClass(matches, draftedCardIds, options?.heroClass || null);

  const evaluated = matches.map((m) => {
    if (!m) return null;
    const baseScore = Number(m.card.score) || 0;
    const synergy = scoreDraftSynergy(m.card.id, draftedCardIds, heroClass);
    const totalScore = +(baseScore + synergy.bonus).toFixed(1);
    return { m, baseScore, synergy, totalScore };
  });

  let bestIdx = -1;
  let bestScore = -1;
  evaluated.forEach((ev, i) => {
    if (ev && ev.totalScore > bestScore) {
      bestScore = ev.totalScore;
      bestIdx = i;
    }
  });

  const slots = evaluated.map((ev, idx) => {
    if (!ev) {
      const raw = String(list[idx] || "").trim().slice(0, 10);
      return {
        kind: "arenaDraft",
        matched: false,
        recommend: false,
        badge: "未识别",
        tone: "unknown",
        delta: "",
        deltaTone: "flat",
        ref: raw || "按Alt+E重试",
      };
    }
    const { m, baseScore, synergy, totalScore } = ev;
    const c = m.card;
    const dPct = c.delta != null ? +(Number(c.delta) * 100).toFixed(1) : null;
    const baseDelta = dPct == null ? "" : `${dPct > 0 ? "+" : ""}${dPct}%`;
    const baseDeltaTone = dPct == null ? "flat" : dPct >= 1 ? "up" : dPct <= -1 ? "down" : "flat";
    const hasSyn = synergy.bonus > 0;
    const displayScore = Math.round(totalScore);
    return {
      kind: "arenaDraft",
      matched: true,
      cardId: c.id,
      name: c.name,
      tier: c.tier,
      score: displayScore,
      baseScore: Math.round(baseScore),
      synergyBonus: synergy.bonus,
      synergies: synergy.hits.slice(0, 3),
      confidence: m.confidence,
      recommend: idx === bestIdx,
      badge: `${c.tier} ${displayScore}`,
      tone: tierTone(c.tier),
      delta: hasSyn ? `配+${synergy.bonus}` : baseDelta,
      deltaTone: hasSyn ? "up" : baseDeltaTone,
      ref: formatRefLine(c, synergy),
    };
  });

  return {
    kind: "arenaDraft",
    count: 3,
    heroClass,
    draftedCount: draftedCardIds.length,
    matchedCount: matches.filter(Boolean).length,
    bestIndex: bestIdx,
    slots,
  };
}

module.exports = {
  cleanOcrName,
  matchArenaCardByOcrText,
  buildArenaDraftStrip,
};
