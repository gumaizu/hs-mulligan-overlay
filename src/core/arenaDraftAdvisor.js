"use strict";

// 地下竞技场选牌 3 选 1 推荐与中文 OCR 模糊匹配（纯 Node，零 Electron 依赖）。
const { getAllArenaTiers, getArenaTierByName } = require("./arenaTierDb");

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
  return Math.max(0, 1 - dist / Math.max(a.length, b.length));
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

function formatRefLine(card) {
  const bits = [card.name];
  if (card.onCurveDelta != null && Number(card.onCurveDelta) >= 0.04) {
    bits.push(`准时+${Math.round(Number(card.onCurveDelta) * 100)}%`);
  } else if (card.pickRateHighWins != null) {
    bits.push(`6胜选${Math.round(Number(card.pickRateHighWins) * 100)}%`);
  }
  return bits.join(" · ");
}

/** 把 3 个 OCR 文本转成贴牌条可直接渲染的 arenaDraft 3 槽位载荷。 */
function buildArenaDraftStrip(ocrTexts) {
  const list = Array.isArray(ocrTexts) ? ocrTexts.slice(0, 3) : [];
  while (list.length < 3) list.push("");

  const matches = list.map((txt) => matchArenaCardByOcrText(txt));
  let bestIdx = -1;
  let bestScore = -1;
  matches.forEach((m, i) => {
    if (m && Number(m.card.score) > bestScore) {
      bestScore = Number(m.card.score);
      bestIdx = i;
    }
  });

  const slots = matches.map((m, idx) => {
    if (!m) {
      const raw = String(list[idx] || "").trim().slice(0, 10);
      return {
        kind: "arenaDraft",
        matched: false,
        recommend: false,
        badge: "未识别",
        tone: "unknown",
        delta: "",
        deltaTone: "flat",
        ref: raw || "按Alt+R重试",
      };
    }
    const c = m.card;
    const dPct = c.delta != null ? +(Number(c.delta) * 100).toFixed(1) : null;
    const delta = dPct == null ? "" : `${dPct > 0 ? "+" : ""}${dPct}%`;
    const deltaTone = dPct == null ? "flat" : dPct >= 1 ? "up" : dPct <= -1 ? "down" : "flat";
    return {
      kind: "arenaDraft",
      matched: true,
      cardId: c.id,
      name: c.name,
      tier: c.tier,
      score: Math.round(Number(c.score)),
      confidence: m.confidence,
      recommend: idx === bestIdx,
      badge: `${c.tier} ${Math.round(Number(c.score))}`,
      tone: tierTone(c.tier),
      delta,
      deltaTone,
      ref: formatRefLine(c),
    };
  });

  return {
    kind: "arenaDraft",
    count: 3,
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
