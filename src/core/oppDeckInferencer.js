"use strict";

/**
 * 对手标准构筑概率推演 + 剩余关键牌反推（标准 37.2.2，纯本地零依赖）。
 *
 * 输入只有公开信息：对手职业 + 本局已打出/揭示的卡牌（跳过发现/衍生牌）。
 * 对 52 套标准构筑做软容错贝叶斯打分：招牌低频牌 ×4.5、通用职业牌 ×2.0，
 * 超满编或构筑外针对牌 ×0.15（不归零，兼容 1~2 张环境微调）。
 * 置信度 >= 0.40（或前二为近似形态）时，用主构筑关键牌减去已交张数反推剩余威胁。
 */

const { CLASS_ENUM_TO_ZH, isCoinCard } = require("./constants");
const { stripCorePrefix, resolveCardBasic } = require("./cardNormalize");
const { getCardMeta } = require("./openCardDb");
const { VERSION, archetypes } = require("./standardDeckArchetypes");

const SIG_MULT = 4.5;
const GENERIC_MULT = 2.0;
const PENALTY_MULT = 0.15;
const MIN_CONFIDENCE = 0.4;
const MAX_POSTERIOR = 3;
const CLEAR_RE = /对所有(?:敌方)?(?:随从|角色|敌人)造成|消灭所有随从|对所有其他随从造成/;
const DANGER_AOE_RE = /对所有(?:敌方)?(?:随从|角色|敌人)[^。；\n]{0,12}造成[^。；\n]{0,10}伤害|消灭所有(?:敌方)?随从|对所有其他随从造成[^。；\n]{0,10}伤害|造成相等的伤害/;
const DIRECT_RE = /造成\s*\$?\d+\s*点伤害|对敌方英雄造成/;
const CLEAR_NAME_RE = /烈焰风暴|地狱烈焰|暴风雪|奉献|绝命乱斗|扭曲虚空|闪电风暴|魔爆术|火山爆发|神圣新星/;
const DIRECT_NAME_RE = /火球术|寒冰箭|炎爆术|闪电箭|熔岩爆裂|灵魂之火|暗影箭|月火术|心灵震爆|奥术冲击|爆炸射击/;
const CLASS_ALIAS = {
  萨满: "萨满祭司",
  瞎子: "恶魔猎手",
  瞎: "恶魔猎手",
  盗贼: "潜行者",
  骑士: "圣骑士",
  小德: "德鲁伊",
  死骑: "死亡骑士",
};
const ZH_CLASSES = new Set(Object.values(CLASS_ENUM_TO_ZH));

function normalizeClass(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const key = s.toUpperCase().replace(/[\s_-]/g, "");
  if (CLASS_ENUM_TO_ZH[key]) return CLASS_ENUM_TO_ZH[key];
  if (ZH_CLASSES.has(s)) return s;
  if (CLASS_ALIAS[s]) return CLASS_ALIAS[s];
  for (const zh of ZH_CLASSES) if (s.includes(zh) || zh.includes(s)) return zh;
  return "";
}

// 启动时一次性解码：每套卡组的归一化 cardId -> 满编张数
const DECK_MAPS = new Map();
for (const a of archetypes) {
  const m = new Map();
  for (const [cardId, count] of a.cards) {
    const k = stripCorePrefix(cardId);
    m.set(k, (m.get(k) || 0) + (Number(count) || 0));
  }
  DECK_MAPS.set(a.id, m);
}

function collectPlayed(oppPlayed) {
  const counts = new Map();
  const list = Array.isArray(oppPlayed) ? oppPlayed : [];
  for (const raw of list) {
    if (raw == null) continue;
    const it = typeof raw === "string" ? { cardId: raw, count: 1 } : raw;
    const rawId = String(it.cardId || it.id || "").trim();
    if (!rawId || isCoinCard({ cardId: rawId, name: it.name })) continue;
    // 发现/衍生牌不来自对手构筑，整条跳过（既不加分也不惩罚）
    if (it.created === true || it.isCreated === true) continue;
    const id = stripCorePrefix(rawId);
    if (!id) continue;
    const n = Math.max(1, Math.floor(Number(it.count) || 1));
    counts.set(id, (counts.get(id) || 0) + n);
  }
  return counts;
}

function buildFreq(candidates) {
  const freq = new Map();
  for (const a of candidates) {
    for (const k of DECK_MAPS.get(a.id).keys()) freq.set(k, (freq.get(k) || 0) + 1);
  }
  return freq;
}

function textOf(cardId, cardTextIndex) {
  if (!cardTextIndex || !cardId) return "";
  return resolveCardBasic(cardId, cardTextIndex).text;
}

function inferOpponentDeck(context = {}) {
  const ctx = context && typeof context === "object" ? context : {};
  const classZh = normalizeClass(ctx.oppClass);
  let candidates = classZh ? archetypes.filter((a) => a.heroClass === classZh) : archetypes.slice();
  if (!candidates.length) candidates = archetypes.slice();

  const counts = collectPlayed(ctx.oppPlayed);
  const playedCount = [...counts.values()].reduce((s, n) => s + n, 0);
  const rawMana = Number(ctx.oppMaxMana);
  const oppMaxMana = Number.isFinite(rawMana) && ctx.oppMaxMana !== null && ctx.oppMaxMana !== ""
    ? Math.max(0, Math.min(10, Math.floor(rawMana)))
    : 10;

  const freq = buildFreq(candidates);
  const sigFreq = Math.max(1, Math.ceil(candidates.length * 0.3));
  const entries = [...counts.entries()];

  const scored = candidates.map((a) => {
    const deckMap = DECK_MAPS.get(a.id);
    let weight = 1;
    const matchedCards = [];
    for (const [cardId, n] of entries) {
      const owned = deckMap.get(cardId) || 0;
      if (owned > 0) {
        matchedCards.push(cardId);
        const mult = (freq.get(cardId) || 0) <= sigFreq ? SIG_MULT : GENERIC_MULT;
        const hit = Math.min(n, owned);
        const over = Math.max(0, n - owned);
        for (let i = 0; i < hit; i++) weight *= mult;
        for (let i = 0; i < over; i++) weight *= PENALTY_MULT;
      } else {
        // 构筑外针对牌：软惩罚，不直接归零
        for (let i = 0; i < n; i++) weight *= PENALTY_MULT;
      }
    }
    return { id: a.id, name: a.name, weight, matchedCards };
  });

  const totalWeight = scored.reduce((s, x) => s + x.weight, 0) || 1;
  const ranked = scored
    .map((x) => ({
      id: x.id,
      name: x.name,
      prob: Math.round((x.weight / totalWeight) * 1000) / 1000,
      matchedCards: x.matchedCards,
    }))
    .sort((a, b) => b.prob - a.prob || a.id.localeCompare(b.id));

  const top = ranked[0] || null;
  const confidence = top ? top.prob : 0;
  const posterior = ranked.slice(0, MAX_POSTERIOR);

  // 前二是否近似形态（核心牌表高度重合，如克苏恩术 / 兆示术）
  let nearTwin = false;
  if (ranked.length >= 2 && ranked[1].prob >= 0.2) {
    const a = DECK_MAPS.get(ranked[0].id);
    const b = DECK_MAPS.get(ranked[1].id);
    let shared = 0;
    const keys = new Set([...a.keys(), ...b.keys()]);
    for (const k of keys) if (a.has(k) && b.has(k)) shared++;
    nearTwin = keys.size > 0 && shared / Math.min(a.size, b.size) >= 0.6;
  }

  let remainingKeyCards = [];
  let summary = "";
  if (!playedCount) {
    summary = classZh
      ? `${classZh}未交牌｜候选:${candidates.slice(0, MAX_POSTERIOR).map((a) => a.name).join("/")}`
      : "";
  } else if (top && (confidence >= MIN_CONFIDENCE || nearTwin)) {
    const topDef = archetypes.find((a) => a.id === top.id);
    const deckMap = DECK_MAPS.get(top.id);
    const limitMana = oppMaxMana + 1;
    const items = [];
    for (const kc of topDef.keyCards) {
      const key = stripCorePrefix(kc.cardId);
      const total = deckMap.get(key) || 0;
      if (total <= 0) continue;
      const remain = Math.max(0, total - (counts.get(key) || 0));
      if (remain <= 0) continue;
      const cost = Number(kc.cost) || 0;
      const txt = textOf(kc.cardId, ctx.cardTextIndex) || textOf(key, ctx.cardTextIndex);
      const threat = cost * 2 + (CLEAR_RE.test(txt) ? 12 : 0);
      items.push({
        cardId: kc.cardId,
        name: kc.name,
        cost,
        remain,
        total,
        playable: cost <= limitMana,
        threat,
      });
    }
    items.sort(
      (a, b) =>
        Number(b.playable) - Number(a.playable) ||
        b.threat - a.threat ||
        b.cost - a.cost ||
        a.name.localeCompare(b.name)
    );
    remainingKeyCards = items.map(({ threat, ...rest }) => rest);
    const head = `${top.name} ${Math.round(confidence * 100)}%`;
    if (remainingKeyCards.length) {
      const brief = remainingKeyCards
        .slice(0, 3)
        .map((k) => `${k.name}×${k.remain}(${k.cost}费)`)
        .join("、");
      summary = `${head}｜疑余关键: ${brief}`;
    } else {
      summary = `${head}｜关键牌已交清`;
    }
  } else {
    summary = `${classZh || "未知职业"}形态待定(${top ? `${top.name} ${Math.round(confidence * 100)}%` : "无候选"})`;
  }

  return {
    version: VERSION,
    oppClass: classZh,
    playedCount,
    topArchetype: top,
    confidence,
    posterior,
    nearTwin,
    remainingKeyCards,
    summary,
  };
}

/**
 * 仅用公开信息算 remainingKeyCards 中下回合够费的清场/直伤牌「已在手或下回合抽到」概率。
 * 原理：未交牌 = 当前手牌(H) + 牌库(D) 共 N=H+D 张未观测牌；当前手牌加下回合 m 次抽牌共 H+m 个位置，
 * 全部 k 张余牌都落在其余 D-m 个位置的概率为超几何乘积 C(D-m,k)/C(N,k)，用 1 减去即得联合概率。
 * 缺公开手牌/牌库数时不编造百分比（chancePct=null）。
 */
function computeNextTurnDanger(cardsOrInference, options = {}) {
  const list = Array.isArray(cardsOrInference)
    ? cardsOrInference
    : cardsOrInference && Array.isArray(cardsOrInference.remainingKeyCards)
      ? cardsOrInference.remainingKeyCards
      : [];
  const o = options && typeof options === "object" ? options : {};
  const hasNum = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
  const rawNext = hasNum(o.nextMana) ? Number(o.nextMana) : hasNum(o.oppMaxMana) ? Number(o.oppMaxMana) + 1 : NaN;
  if (!Number.isFinite(rawNext)) return [];
  const nextMana = Math.min(10, Math.max(0, Math.floor(rawNext)));
  const handRaw = o.oppHandCount !== undefined ? o.oppHandCount : o.handCount !== undefined ? o.handCount : o.opp && o.opp.handCount;
  const deckRaw = o.oppDeckCount !== undefined ? o.oppDeckCount : o.deckCount !== undefined ? o.deckCount : o.opp && o.opp.deckCount;
  const H = hasNum(handRaw) ? Math.min(10, Math.max(0, Math.floor(Number(handRaw)))) : null;
  const D = hasNum(deckRaw) ? Math.max(0, Math.floor(Number(deckRaw))) : null;
  const draws = hasNum(o.draws) ? Math.max(0, Math.floor(Number(o.draws))) : 1;

  const oddsOf = (k) => {
    if (H === null || D === null) return null;
    const N = H + D;
    if (N <= 0 || k > N) return null;
    const missFor = (drawCount) => {
      const m = Math.min(D, drawCount);
      let miss = 1;
      for (let i = 0; i < k; i++) {
        const left = D - m - i;
        if (left <= 0) return 0;
        miss *= left / (N - i);
      }
      return Math.max(0, Math.min(1, miss));
    };
    const pct = (p) => Math.max(0, Math.min(100, Math.round(p * 100)));
    const both = pct(1 - missFor(draws));
    return { chancePct: both, inHandOrDrawPct: both, inHandPct: pct(1 - missFor(0)) };
  };

  const out = [];
  for (const row of list) {
    if (!row || typeof row !== "object") continue;
    const remainRaw = row.remain != null ? row.remain : row.remainCopies;
    const remain = Math.floor(Number(remainRaw));
    if (!Number.isFinite(remain) || remain <= 0) continue;
    let cost = Number(row.cost), type = String(row.type || "");
    const id = String(row.cardId || row.id || "").trim();
    const name = String(row.name || "").trim();
    let text = typeof row.text === "string" ? row.text.trim() : "";
    if (!text || !Number.isFinite(cost) || !type) {
      try {
        const basic = id ? resolveCardBasic(id, o.cardTextIndex || null) : null;
        if (basic) {
          if (!text) text = basic.text || "";
          if (!type) type = basic.type || "";
          if (!Number.isFinite(cost) && basic.cost != null) cost = Number(basic.cost);
        }
      } catch (_) { /* 本地索引异常走开放卡库兜底 */ }
      if ((!text || !type) && id) {
        try {
          const m = getCardMeta(id) || getCardMeta(stripCorePrefix(id));
          if (m) {
            if (!text) text = String(m.text || "");
            if (!type) type = String(m.type || "");
          }
        } catch (_) { /* 卡库缺失时不瞎猜文本 */ }
      }
    }
    if (!name || !Number.isFinite(cost) || cost < 0 || cost > nextMana) continue;
    const tp = type.toUpperCase();
    const isSpell = tp === "S" || tp === "SPELL" || tp === "法术" || tp.startsWith("SPELL");
    let kind = "";
    if (DANGER_AOE_RE.test(text) || (!text && CLEAR_NAME_RE.test(name))) kind = "清场";
    else if ((isSpell || /战吼/.test(text) || !type) && DIRECT_RE.test(text)) kind = "直伤";
    else if (!text && DIRECT_NAME_RE.test(name)) kind = "直伤";
    if (!kind) continue;
    const odds = oddsOf(remain);
    out.push({
      ...row,
      name,
      cost,
      remain,
      kind,
      chancePct: odds ? odds.chancePct : null,
      inHandOrDrawPct: odds ? odds.inHandOrDrawPct : null,
      inHandPct: odds ? odds.inHandPct : null,
    });
  }
  out.sort(
    (a, b) =>
      (Number.isFinite(b.chancePct) ? b.chancePct : -1) - (Number.isFinite(a.chancePct) ? a.chancePct : -1) ||
      Number(a.kind !== "清场") - Number(b.kind !== "清场") ||
      b.remain - a.remain ||
      b.cost - a.cost ||
      a.name.localeCompare(b.name)
  );
  return out;
}

module.exports = { inferOpponentDeck, computeNextTurnDanger, normalizeClass };
