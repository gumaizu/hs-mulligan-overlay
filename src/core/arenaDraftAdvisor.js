"use strict";

// 地下竞技场选牌 3 选 1 推荐与中文 OCR 双通道匹配（牌名 + 效果描述，纯 Node 零 Electron 依赖）。
const fs = require("fs");
const path = require("path");
const { getAllArenaTiers, getArenaTier, getArenaTierByName } = require("./arenaTierDb");
const { scoreDraftSynergy } = require("./arenaComboDb");

const CATALOG_PATH = path.resolve(__dirname, "..", "..", "data", "arena-pool-catalog.json");
let cachedCardTextMap = null;

function cleanOcrBody(raw) {
  return String(raw == null ? "" : raw)
    .replace(/<[^>]+>/g, "")
    .replace(/[^\u4e00-\u9fff0-9]/g, "");
}

function getCardTextMap() {
  if (cachedCardTextMap) return cachedCardTextMap;
  const map = new Map();
  try {
    const data = JSON.parse(fs.readFileSync(CATALOG_PATH, "utf8"));
    const pool = Array.isArray(data?.pool) ? data.pool : [];
    for (const c of pool) {
      if (!c || !c.id || !c.text) continue;
      const cleaned = cleanOcrBody(c.text);
      if (cleaned.length >= 4) map.set(c.id, cleaned);
    }
  } catch {
    // 目录缺失时安全降级为仅牌名匹配
  }
  cachedCardTextMap = map;
  return map;
}

function toBigrams(str) {
  const set = new Set();
  for (let i = 0; i < str.length - 1; i++) set.add(str.slice(i, i + 2));
  return set;
}

function bigramBodyScore(qSet, targetStr) {
  if (!qSet.size || !targetStr || targetStr.length < 2) return 0;
  const tSet = toBigrams(targetStr);
  let hit = 0;
  for (const bg of qSet) {
    if (tSet.has(bg)) hit += 1;
  }
  if (!hit) return 0;
  const dice = (2 * hit) / (qSet.size + tSet.size);
  if (hit >= 3) {
    const cont = hit / Math.min(qSet.size, tSet.size);
    return Math.max(dice, cont * 0.72);
  }
  return dice;
}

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

/** 根据 OCR 文本双通道匹配地下竞技场评分卡：优先匹配牌名，弯曲花体字失真时用效果框白底黑字兜底。 */
function matchArenaCardByOcrText(rawText) {
  const text = String(rawText == null ? "" : rawText).trim();
  if (!text) return null;
  const exact = getArenaTierByName(text);
  if (exact) return { card: exact, confidence: 1 };

  const lines = text.split(/[\r\n]+/).map((s) => s.trim()).filter(Boolean);
  const firstLine = lines[0] || text;
  if (firstLine !== text) {
    const exactFirst = getArenaTierByName(firstLine);
    if (exactFirst) return { card: exactFirst, confidence: 1 };
  }

  const allCards = getAllArenaTiers();
  const nameQuery = cleanOcrName(firstLine);
  let bestTitle = null;
  let bestTitleScore = 0;
  if (nameQuery.length >= 2) {
    for (const card of allCards) {
      const target = cleanOcrName(card.name);
      if (!target) continue;
      const sim = similarity(nameQuery, target);
      if (sim > bestTitleScore || (sim === bestTitleScore && bestTitle && (card.drawn || 0) > (bestTitle.drawn || 0))) {
        bestTitleScore = sim;
        bestTitle = card;
      }
    }
  }
  if (bestTitle && bestTitleScore >= 0.7) {
    return { card: bestTitle, confidence: +bestTitleScore.toFixed(3) };
  }

  const bodyClean = cleanOcrBody(text);
  if (bodyClean.length >= 4) {
    const qBigrams = toBigrams(bodyClean);
    const textMap = getCardTextMap();
    let bestBody = null;
    let bestBodyScore = 0;
    for (const card of allCards) {
      const cardBody = textMap.get(card.id);
      if (!cardBody) continue;
      const score = bigramBodyScore(qBigrams, cardBody);
      if (score > bestBodyScore || (score === bestBodyScore && bestBody && (card.drawn || 0) > (bestBody.drawn || 0))) {
        bestBodyScore = score;
        bestBody = card;
      }
    }
    if (bestBody && bestBodyScore >= 0.35 && (bestBodyScore >= bestTitleScore || bestTitleScore < 0.55)) {
      return { card: bestBody, confidence: +bestBodyScore.toFixed(3) };
    }
  }

  if (!bestTitle || bestTitleScore < 0.55) return null;
  return { card: bestTitle, confidence: +bestTitleScore.toFixed(3) };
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
      return {
        kind: "arenaDraft",
        matched: false,
        recommend: false,
        badge: "未识别",
        tone: "unknown",
        delta: "",
        deltaTone: "flat",
        ref: "按F8重试",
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

/** 从右侧套牌栏的多行 OCR 文本解析已识别卡牌 ID 列表（供「弃掉5张牌」删牌推荐兜底）。 */
function matchArenaDeckListByOcrLines(rawText) {
  const lines = String(rawText == null ? "" : rawText)
    .split(/[\r\n]+/)
    .map((s) => s.replace(/^(新[!！]?|\d+)\s*/g, "").trim())
    .filter((s) => s.length >= 2);
  if (!lines.length) return [];
  const allCards = getAllArenaTiers();
  const matched = [];
  for (const line of lines) {
    const exact = getArenaTierByName(line);
    if (exact) {
      matched.push(exact.id);
      continue;
    }
    const query = cleanOcrName(line);
    if (query.length < 2) continue;
    let best = null;
    let bestScore = 0;
    for (const card of allCards) {
      const target = cleanOcrName(card.name);
      if (!target) continue;
      const sim = similarity(query, target);
      if (sim > bestScore || (sim === bestScore && best && (card.drawn || 0) > (best.drawn || 0))) {
        bestScore = sim;
        best = card;
      }
    }
    if (best && bestScore >= 0.65) matched.push(best.id);
  }
  return matched;
}

/** 战败重选「弃掉5张牌」推荐：综合单卡评分与套牌配合加分，按留存价值从低到高挑出最该弃的 5 张牌。 */
function buildArenaCutStrip(deckCardIds, { heroClass = null, cutCount = 5, source = "ocr" } = {}) {
  const rawIds = Array.isArray(deckCardIds) ? deckCardIds.filter(Boolean) : [];
  const counts = new Map();
  for (const id of rawIds) counts.set(id, (counts.get(id) || 0) + 1);

  const uniqueCards = [];
  for (const [id, copies] of counts.entries()) {
    const card = getArenaTier(id);
    if (card) uniqueCards.push({ card, copies });
  }
  const resolvedClass = inferHeroClass(
    uniqueCards.map((u) => ({ card: u.card })),
    rawIds,
    heroClass
  );

  const ranked = uniqueCards.map(({ card, copies }) => {
    const baseScore = Number(card.score) || 0;
    const others = rawIds.filter((x) => x !== card.id);
    const synergy = scoreDraftSynergy(card.id, others, resolvedClass);
    const keepScore = +(baseScore + synergy.bonus).toFixed(1);
    return {
      cardId: card.id,
      name: card.name,
      tier: card.tier,
      copies,
      score: Math.round(baseScore),
      synergyBonus: synergy.bonus,
      keepScore,
      delta: Number(card.delta) || 0,
      drawn: Number(card.drawn) || 0,
    };
  });

  ranked.sort((a, b) => a.keepScore - b.keepScore || a.score - b.score || a.delta - b.delta);
  const cuts = ranked.slice(0, Math.max(1, Number(cutCount) || 5)).map((item, idx) => ({
    rank: idx + 1,
    cardId: item.cardId,
    name: item.name,
    tier: item.tier,
    copies: item.copies,
    score: item.score,
    synergyBonus: item.synergyBonus,
    keepScore: Math.round(item.keepScore),
    delta: item.delta,
    drawn: item.drawn,
  }));

  return {
    kind: "arenaCut",
    totalCards: rawIds.length,
    uniqueCount: uniqueCards.length,
    heroClass: resolvedClass,
    source,
    cuts,
  };
}

/** 按精确卡牌 ID（来自只读内存）直接生成 3 选 1 贴牌条，零 OCR 误差。 */
function buildArenaDraftStripByIds(cardIds, options = {}) {
  const list = Array.isArray(cardIds) ? cardIds.slice(0, 3) : [];
  while (list.length < 3) list.push("");
  const names = list.map((id) => {
    const card = id ? getArenaTier(id) : null;
    return card ? card.name : "";
  });
  const strip = buildArenaDraftStrip(names, options);
  strip.source = options && options.source ? options.source : "memory";
  return strip;
}

module.exports = {
  cleanOcrName,
  matchArenaCardByOcrText,
  matchArenaDeckListByOcrLines,
  buildArenaDraftStrip,
  buildArenaDraftStripByIds,
  buildArenaCutStrip,
};
