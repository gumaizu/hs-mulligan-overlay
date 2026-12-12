"use strict";

const { normalizeCardId } = require("./constants");
const { decodeDeckstring } = require("./deckDetector");
const { tagCard, TAG_VALUE_CHAIN, TAG_FACE_DMG } = require("./cardRoleTagger");

/**
 * 零手写卡组画像（D75）。
 *
 * 输入是本地已有的卡组载荷（`卡组代码` / `先后手留牌` / `职业` / `总胜率(%)` /
 * `卡组原型`）与 `cardTextIndex`，输出四个速度标签之一 + 一份 Top 核心牌列表。
 * 不读网络、不读 playbooks 也能跑；`playbooks.json` 只是可选的手动覆盖层
 * （`speed` / `coreCards` 两个字段），缺了照样自动推。
 *
 * 速度标签口径：
 *   aggro   快攻——低费牌占比高、平均费用低
 *   tempo   节奏——两头都不极端
 *   combo   组合技——原型名带任务/OTK/法强等信号，且曲线不是纯快攻
 *   control 控制——平均费用高或 6+ 费牌占比高
 *
 * 纯 Node，无 Electron 依赖（AGENTS.md §2）。
 */

const SPEED_AGGRO = "aggro";
const SPEED_TEMPO = "tempo";
const SPEED_COMBO = "combo";
const SPEED_CONTROL = "control";
const SPEEDS = new Set([SPEED_AGGRO, SPEED_TEMPO, SPEED_COMBO, SPEED_CONTROL]);

const SPEED_LABEL = {
  [SPEED_AGGRO]: "快攻",
  [SPEED_TEMPO]: "节奏",
  [SPEED_COMBO]: "组合技",
  [SPEED_CONTROL]: "控制",
};

// 原型名信号：与 D2 时代 `inferDeckStyle` 同一份词表，D75 起只在这里维护一处。
const COMBO_RE = /(任务|otk|奇迹|法强|星灵|猪|决斗|点燃)/i;
const AGGRO_RE = /(快攻|海盗|鱼人|机械|野兽|暗牧|铺场|极限)/i;
const CONTROL_RE = /(控制|防|宇宙|叠甲|星舰|血|龟|慢速)/i;

// 曲线阈值（手感值，偏了调这里，别加特例分支）
const AGGRO_CHEAP_RATIO = 0.55; // 2 费及以下占比
const AGGRO_AVG_COST = 2.6;
const CONTROL_AVG_COST = 3.8;
const CONTROL_HIGH_RATIO = 0.25; // 6 费及以上占比
const MAX_TOP_CARDS = 4;
const TOP_CARD_MIN_SCORE = 2;
const CURVE_BUCKETS = 8; // 0..6 各一档，7+ 合并

/** 原型名 → 速度标签；认不出返回 ""（调用方决定要不要兜底 tempo）。 */
function speedFromText(value) {
  const s = String(value || "").toLowerCase();
  if (!s) return "";
  if (COMBO_RE.test(s)) return SPEED_COMBO;
  if (AGGRO_RE.test(s)) return SPEED_AGGRO;
  if (CONTROL_RE.test(s)) return SPEED_CONTROL;
  return "";
}

function toCost(value) {
  if (value == null || value === "" || value === "-") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function toNum(value) {
  if (value == null || value === "" || value === "-") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function emptyCurve() {
  return new Array(CURVE_BUCKETS).fill(0);
}

function bucketOf(cost) {
  return cost >= 7 ? CURVE_BUCKETS - 1 : Math.max(0, Math.floor(cost));
}

/** 卡组代码解出来的 dbfId 要靠 cardIdIndex/dbfIdIndex 反查费用与牌名。 */
function buildDbfReverse(cardIdIndex) {
  const map = new Map();
  if (!cardIdIndex || typeof cardIdIndex.values !== "function") return map;
  for (const meta of cardIdIndex.values()) {
    if (!meta) continue;
    const id = Number(meta.dbfId);
    if (!Number.isFinite(id) || id <= 0 || map.has(id)) continue;
    map.set(id, meta);
  }
  return map;
}

/**
 * 收集「这套卡组有哪些牌」。
 *
 * 优先卡组代码（30 张、带数量、最准）；老仓库/缺 dbf 映射时退回
 * `先后手留牌` 的卡牌列表（只有起手样本里出现过的牌，但足够画曲线）。
 */
function collectDeckCards(deck, { cardIdIndex = null, dbfIdIndex = null } = {}) {
  const byId = new Map();
  const put = (cardId, name, cost, count, onlyMissing = false) => {
    const key = normalizeCardId(cardId);
    if (!key) return;
    const numCost = toCost(cost);
    if (numCost === null) return;
    const prev = byId.get(key);
    if (prev) {
      if (onlyMissing) {
        if (!prev.name && name) prev.name = String(name);
        return;
      }
      prev.count += Math.max(1, Number(count) || 1);
      if (!prev.name && name) prev.name = String(name);
      return;
    }
    byId.set(key, {
      cardId: key,
      name: String(name || ""),
      cost: numCost,
      count: Math.max(1, Number(count) || 1),
    });
  };

  let decoded = null;
  try {
    decoded = deck && deck["卡组代码"] ? decodeDeckstring(deck["卡组代码"]) : null;
  } catch {
    decoded = null;
  }
  const hasDeckCode = Boolean(decoded && decoded.cards && decoded.cards.size);
  if (hasDeckCode) {
    const reverse = buildDbfReverse(cardIdIndex);
    for (const [dbfId, count] of decoded.cards) {
      const meta =
        (dbfIdIndex && typeof dbfIdIndex.get === "function" ? dbfIdIndex.get(dbfId) : null) ||
        reverse.get(dbfId);
      if (!meta) continue;
      put(meta.cardId, meta.name, meta.cost, count);
    }
  }

  const sides = (deck && deck["先后手留牌"]) || {};
  // 先/后手是同一套牌的两个视角，不能相加：先手那份打底，后手只补先手没出现的牌。
  let seeded = hasDeckCode;
  for (const sideName of ["先手", "后手"]) {
    const rows = (sides[sideName] && sides[sideName]["卡牌列表"]) || [];
    const list = Array.isArray(rows) ? rows : [];
    if (!list.length) continue;
    for (const row of list) {
      if (!row) continue;
      put(row["卡牌ID"], row["卡牌名称"], row["费用"], 1, seeded);
    }
    seeded = true;
  }
  return [...byId.values()];
}

/** 起手/抽到统计：只取绝对值最大的那条增益，以及最高留牌率。 */
function collectCardStats(deck) {
  const map = new Map();
  const sides = (deck && deck["先后手留牌"]) || {};
  for (const sideName of ["先手", "后手"]) {
    const rows = (sides[sideName] && sides[sideName]["卡牌列表"]) || [];
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!row) continue;
      const key = normalizeCardId(row["卡牌ID"]);
      if (!key) continue;
      const impact = toNum(row["抽到胜率增益(%)"] != null ? row["抽到胜率增益(%)"] : row["起手胜率增益(%)"]);
      const keepRate = toNum(row["留牌率(%)"]);
      const prev = map.get(key) || { impact: null, keepRate: null };
      if (impact !== null && (prev.impact === null || Math.abs(impact) > Math.abs(prev.impact))) {
        prev.impact = impact;
      }
      if (keepRate !== null && (prev.keepRate === null || keepRate > prev.keepRate)) {
        prev.keepRate = keepRate;
      }
      map.set(key, prev);
    }
  }
  return map;
}

function effectOf(cardId, cardTextIndex) {
  if (!cardId || !cardTextIndex || typeof cardTextIndex.get !== "function") return "";
  const raw = cardTextIndex.get(normalizeCardId(cardId));
  if (typeof raw === "string") return raw;
  return raw && raw.text ? String(raw.text) : "";
}

function clip(value, max) {
  const s = String(value || "").replace(/\s+/g, " ").trim();
  return s.length <= max ? s : `${s.slice(0, Math.max(1, max - 1))}…`;
}

/**
 * Top 核心牌：高贡献（起手/抽到增益）> 高费终结 > 核心引擎 > 高费直伤。
 * `playbook.coreCards` 一旦给了，就整体顶到最前面（人工覆盖优先）。
 */
function buildTopCards(cards, stats, cardTextIndex, playbook) {
  const out = [];
  const seen = new Set();
  const overrides = playbook && Array.isArray(playbook.coreCards) ? playbook.coreCards : [];
  for (const raw of overrides) {
    const wanted = String(raw || "").trim();
    if (!wanted) continue;
    const norm = normalizeCardId(wanted);
    const hit = cards.find((c) => c.cardId === norm || c.name === wanted);
    if (!hit || seen.has(hit.cardId)) continue;
    seen.add(hit.cardId);
    out.push({
      cardId: hit.cardId,
      name: hit.name || hit.cardId,
      cost: hit.cost,
      score: 99,
      reason: "攻略指定",
    });
  }

  const scored = [];
  for (const card of cards) {
    if (seen.has(card.cardId)) continue;
    const text = effectOf(card.cardId, cardTextIndex);
    const stat = stats.get(card.cardId) || null;
    let score = 0;
    const reasons = [];
    if (stat && stat.impact !== null) {
      const weight = Math.max(-3, Math.min(8, stat.impact));
      score += weight * 1.5;
      if (weight > 0) reasons.push("高贡献");
    }
    if (stat && stat.keepRate !== null && stat.keepRate >= 70) {
      score += 1;
      reasons.push("高留牌");
    }
    if (card.cost >= 8) {
      score += 4;
      reasons.push("终结");
    } else if (card.cost >= 6) {
      score += 2;
      reasons.push("高费");
    }
    const tags = tagCard({ cardId: card.cardId, cost: card.cost, type: "", text }).tags;
    if (tags.includes(TAG_VALUE_CHAIN)) {
      score += 2;
      reasons.push("引擎");
    }
    if (tags.includes(TAG_FACE_DMG) && card.cost >= 4) {
      score += 1;
      reasons.push("直伤");
    }
    if (score < TOP_CARD_MIN_SCORE) continue;
    scored.push({
      cardId: card.cardId,
      name: card.name || card.cardId,
      cost: card.cost,
      score: Math.round(score * 10) / 10,
      reason: reasons[0] || "关键牌",
    });
  }
  scored.sort((a, b) => b.score - a.score || b.cost - a.cost || a.name.localeCompare(b.name));
  return out.concat(scored).slice(0, MAX_TOP_CARDS);
}

/**
 * 生成卡组画像。`deck` 为空返回 null（调用方按「没有画像」处理）。
 * `playbook` 是**已经命中**的那张攻略卡（匹配在 `deckPlaybook.findPlaybook`），
 * 这里只读 `speed` / `coreCards` 两个覆盖字段。
 */
function buildDeckProfile({
  deck = null,
  cardIdIndex = null,
  dbfIdIndex = null,
  cardTextIndex = null,
  playbook = null,
} = {}) {
  if (!deck || typeof deck !== "object") return null;

  const cards = collectDeckCards(deck, { cardIdIndex, dbfIdIndex });
  const stats = collectCardStats(deck);
  const curve = emptyCurve();
  let total = 0;
  let costSum = 0;
  let cheap = 0;
  let high = 0;
  for (const card of cards) {
    const count = Math.max(1, Number(card.count) || 1);
    curve[bucketOf(card.cost)] += count;
    total += count;
    costSum += card.cost * count;
    if (card.cost <= 2) cheap += count;
    if (card.cost >= 6) high += count;
  }
  const avgCost = total ? Math.round((costSum / total) * 100) / 100 : 0;
  const cheapRatio = total ? Math.round((cheap / total) * 1000) / 1000 : 0;
  const highRatio = total ? Math.round((high / total) * 1000) / 1000 : 0;

  const nameText = `${deck["卡组原型"] || ""} ${deck["卡组原型英文"] || ""}`;
  const textSpeed = speedFromText(nameText);
  const pbSpeed = playbook && SPEEDS.has(String(playbook.speed || "")) ? String(playbook.speed) : "";
  let speed = "";
  let speedSource = "";
  if (pbSpeed) {
    speed = pbSpeed;
    speedSource = "playbook";
  } else if (!total) {
    speed = textSpeed || SPEED_TEMPO;
    speedSource = textSpeed ? "name" : "default";
  } else if (textSpeed === SPEED_COMBO && cheapRatio < 0.7) {
    speed = SPEED_COMBO;
    speedSource = "name";
  } else if (cheapRatio >= AGGRO_CHEAP_RATIO && avgCost <= AGGRO_AVG_COST) {
    speed = SPEED_AGGRO;
    speedSource = "curve";
  } else if (avgCost >= CONTROL_AVG_COST || highRatio >= CONTROL_HIGH_RATIO) {
    speed = SPEED_CONTROL;
    speedSource = "curve";
  } else if (textSpeed === SPEED_AGGRO && avgCost <= 3.4) {
    speed = SPEED_AGGRO;
    speedSource = "name";
  } else if (textSpeed === SPEED_CONTROL && avgCost >= 3.2) {
    speed = SPEED_CONTROL;
    speedSource = "name";
  } else {
    speed = SPEED_TEMPO;
    speedSource = "curve";
  }

  const topCards = buildTopCards(cards, stats, cardTextIndex, playbook);
  const core = topCards.slice(0, 2).map((c) => c.name).join("/");
  return {
    deckCode: String(deck["卡组代码"] || ""),
    deckName: String(deck["卡组原型"] || ""),
    archetype: String(deck["卡组原型"] || ""),
    classZh: String(deck["职业"] || ""),
    winrate: toNum(deck["总胜率(%)"]),
    speed,
    speedLabel: SPEED_LABEL[speed],
    speedSource,
    curve,
    totalCards: total,
    avgCost,
    cheapRatio,
    highRatio,
    topCards,
    // D78：配合锁原样带出（出牌顺序 / 保留权重要用），没命中攻略卡就是空表。
    comboLocks: playbook && Array.isArray(playbook.comboLocks) ? playbook.comboLocks : [],
    summary: clip(`${SPEED_LABEL[speed]}${core ? ` · 核心 ${core}` : ""}`, 40),
  };
}

module.exports = {
  SPEED_AGGRO,
  SPEED_TEMPO,
  SPEED_COMBO,
  SPEED_CONTROL,
  SPEEDS,
  SPEED_LABEL,
  COMBO_RE,
  AGGRO_RE,
  CONTROL_RE,
  AGGRO_CHEAP_RATIO,
  AGGRO_AVG_COST,
  CONTROL_AVG_COST,
  CONTROL_HIGH_RATIO,
  MAX_TOP_CARDS,
  CURVE_BUCKETS,
  speedFromText,
  collectDeckCards,
  collectCardStats,
  buildTopCards,
  buildDeckProfile,
};
