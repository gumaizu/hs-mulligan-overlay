"use strict";

/**
 * 双路线对比器（D77）：把「为什么走这条不走那条」变成可读的一句话。
 *
 * D65 的 `turnSimulator` 已经能给出最优终局路线，但它只回一条——模型和玩家都看不到
 * 「另一条线差在哪」。本模块在它算完的全部路线里挑出：
 *   · Line A = 分数最高的主推线；
 *   · Line B = **战术意图明显不同**的最高分备选（解场控场 ↔ 抢脸压血 / 全交节奏 ↔ 留牌防返场）。
 *
 * 三条硬规矩：
 *   ① 不硬凑备选：必杀回合（本地已必斩 / 某条线打死了对手）、或所有路线只是「同一套牌换个顺序」
 *      时，`alternative` 返回 null、`promptBlock` 返回空串，Prompt 一个字都不多。
 *   ② 意图要真不同：先按意图轴匹配，匹配不到才退到量化差值（脸伤 / 清场 / 留牌 / 站场）。
 *   ③ 复用一个推演：路线与评分全部来自 `turnSimulator`，这里只做分类、对比与措辞，不重跑结算。
 *
 * 纯 Node，无 Electron 依赖（AGENTS.md §2）。
 */

const { simulateFromTactical, LETHAL_SCORE } = require("./turnSimulator");
const { effectiveHp } = require("./tacticalPosture");
const { normalizeTradeoff, TRADEOFF_PREFIX } = require("./tradeoffLine");

const AXIS_FACE = "face";
const AXIS_BOARD = "board";
const AXIS_HOLD = "hold";
const AXIS_TEMPO = "tempo";

const AXIS_LABEL = {
  [AXIS_FACE]: "抢脸压血",
  [AXIS_BOARD]: "解场控场",
  [AXIS_HOLD]: "留牌防返场",
  [AXIS_TEMPO]: "全交节奏",
};

/** 抢脸意图门槛：至少打到 3 点脸才算「在抢」。 */
const MIN_FACE_DMG = 3;
/** 解场意图门槛：至少解掉 3 点敌方场攻才算「在清」。 */
const MIN_BOARD_KILL = 3;
/** 留牌意图：最多花 1 张、且留 2 费以上。 */
const HOLD_HAND_SPENT = 1;
const HOLD_MANA_LEFT = 2;
/** 量化分歧门槛（脸伤/4、清场/2、留牌/2、站场/2 取最大）。 */
const INTENT_DISTANCE = 1;
/** Prompt 里这一块的字数上限：再长会挤掉后面的盘面细节。 */
// D81：路线后要挂「防反杀 / 防群解」短标签，字数上限从 92 放到 120（裁判 Prompt 仍 520 总闸）。
const MAX_BLOCK_CHARS = 120;
/** 单条路线简述里最多点几张牌名。 */
const MAX_PLAY_NAMES = 2;

function clip(text, max) {
  const s = String(text || "").trim();
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(1, max - 1))}…`;
}

/** 敌方场攻：**不能**复用 `boardAttack`——那里按 `rem` 算「还能动的次数」，
 *  对手随从在我方回合 rem 恒为 0，会把威胁算成 0。这里只认身材。 */
function boardAtkOf(list) {
  return (Array.isArray(list) ? list : [])
    .filter((m) => m && !(Number(m.hp) <= 0))
    .reduce((sum, m) => sum + Math.max(0, Number(m.atk) || 0), 0);
}

/** 回合初基线（与 `turnSimulator.lineMetrics` 同一口径，差值才有意义）。 */
function baseMetrics(snap) {
  const me = (snap && snap.me) || {};
  const opp = (snap && snap.opp) || {};
  return {
    oppHp: effectiveHp(opp),
    meHp: effectiveHp(me),
    oppBoardAtk: boardAtkOf(opp.minions),
    meBoardAtk: boardAtkOf(me.minions),
    handCount: (Array.isArray(me.hand) ? me.hand : []).length,
    mana: Math.max(0, Number(snap && snap.mana && snap.mana.avail) || 0),
  };
}

/** 单条路线相对回合初的量化变化。 */
function deltasOf(base, metrics) {
  return {
    faceDmg: Math.max(0, base.oppHp - metrics.oppHp),
    boardKill: Math.max(0, base.oppBoardAtk - metrics.oppBoardAtk),
    boardGain: Math.max(0, metrics.meBoardAtk - base.meBoardAtk),
    handSpent: Math.max(0, base.handCount - metrics.handLeft),
    manaLeft: Math.max(0, Number(metrics.manaLeft) || 0),
  };
}

/** 意图轴：解场 > 抢脸 > 留牌 > 全交节奏（顺序即优先级，避免一张牌同时算两轴）。 */
function intentOf(d) {
  if (d.boardKill >= MIN_BOARD_KILL && d.boardKill >= d.faceDmg) return AXIS_BOARD;
  if (d.faceDmg >= MIN_FACE_DMG && d.faceDmg > d.boardKill) return AXIS_FACE;
  if (d.handSpent <= HOLD_HAND_SPENT && d.manaLeft >= HOLD_MANA_LEFT) return AXIS_HOLD;
  return AXIS_TEMPO;
}

/** 量化分歧：0 表示「同一件事只是换个顺序」，>=1 才算实质分歧。 */
function intentDistance(a, b) {
  return Math.max(
    Math.abs(a.faceDmg - b.faceDmg) / 4,
    Math.abs(a.boardKill - b.boardKill) / 2,
    Math.abs(a.handSpent - b.handSpent) / 2,
    Math.abs(a.boardGain - b.boardGain) / 2
  );
}

function playText(plays) {
  const names = (Array.isArray(plays) ? plays : [])
    .map((p) => String((p && p.name) || "").trim())
    .filter(Boolean)
    .slice(0, MAX_PLAY_NAMES);
  return names.length ? names.join("+") : "空过";
}

/** 「同一套牌换个顺序」的判定键：收尾策略 + 牌名多重集。 */
function signatureOf(line) {
  const names = (Array.isArray(line.plays) ? line.plays : [])
    .map((p) => String((p && p.name) || ""))
    .sort()
    .join(",");
  return `${line.attack}|${names}`;
}

function decorate(line, base) {
  const metrics = line.metrics || {};
  const deltas = deltasOf(base, metrics);
  const intent = intentOf(deltas);
  return {
    id: line.id,
    attack: line.attack,
    score: Number(line.score) || 0,
    plays: Array.isArray(line.plays) ? line.plays : [],
    metrics,
    deltas,
    intent,
    intentLabel: AXIS_LABEL[intent],
    playText: playText(line.plays),
    signature: signatureOf(line),
    lethal: Boolean(metrics.lethal),
    // D81：2 层反推的风险短标签，直接进【备选对比】给裁判引用。
    counterRiskTag: String(line.counterRiskTag || ""),
    counterPenalty: Number(line.counterPenalty) || 0,
  };
}

/** 同签名去重（保留分数更高的那条，列表已按分数降序）。 */
function dedupe(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (seen.has(item.signature)) continue;
    seen.add(item.signature);
    out.push(item);
  }
  return out;
}

/** 先按意图轴挑，挑不到再退到量化差值；都不满足就返回 null（不硬凑）。 */
function pickAlternative(primary, rest) {
  const usable = rest.filter((c) => !c.lethal && c.signature !== primary.signature);
  const byAxis = usable.find((c) => c.intent !== primary.intent);
  if (byAxis) return byAxis;
  return usable.find((c) => intentDistance(c.deltas, primary.deltas) >= INTENT_DISTANCE) || null;
}

function pair(primaryValue, altValue) {
  return {
    primary: primaryValue,
    alternative: altValue,
    delta: Math.round((Number(primaryValue) - Number(altValue)) * 100) / 100,
  };
}

/** 一句中文差值：只讲玩家能立刻感知的三件事（场攻 / 脸伤 / 留牌）。 */
function buildHeadline(primary, alternative) {
  const parts = [];
  const boardDelta = alternative.metrics.oppBoardAtk - primary.metrics.oppBoardAtk;
  if (boardDelta !== 0) {
    parts.push(`A ${boardDelta > 0 ? "少留" : "多留"} ${Math.abs(boardDelta)} 点敌方场攻`);
  }
  const faceDelta = alternative.deltas.faceDmg - primary.deltas.faceDmg;
  if (faceDelta !== 0) {
    parts.push(`${faceDelta > 0 ? "B" : "A"} 多打 ${Math.abs(faceDelta)} 点脸`);
  }
  const handDelta = primary.metrics.handLeft - alternative.metrics.handLeft;
  if (handDelta !== 0) {
    parts.push(`A ${handDelta > 0 ? "多留" : "少留"} ${Math.abs(handDelta)} 张手牌`);
  }
  return parts.join("、");
}

function buildDiffSummary(primary, alternative) {
  return {
    score: pair(primary.score, alternative.score),
    oppBoardAtk: pair(primary.metrics.oppBoardAtk, alternative.metrics.oppBoardAtk),
    oppHp: pair(primary.metrics.oppHp, alternative.metrics.oppHp),
    meHp: pair(primary.metrics.meHp, alternative.metrics.meHp),
    handLeft: pair(primary.metrics.handLeft, alternative.metrics.handLeft),
    manaLeft: pair(primary.metrics.manaLeft, alternative.metrics.manaLeft),
    faceDmg: pair(primary.deltas.faceDmg, alternative.deltas.faceDmg),
    boardKill: pair(primary.deltas.boardKill, alternative.deltas.boardKill),
    axes: { primary: primary.intent, alternative: alternative.intent },
    headline: buildHeadline(primary, alternative),
  };
}

/** 单条路线的紧凑描述：意图 + 牌名 + 三个关键数字。 */
function describeLine(line, tag) {
  const risk = line.counterRiskTag ? `（${line.counterRiskTag}）` : "";
  return `${tag}=${line.intentLabel}(${line.playText})${risk}：敌场攻${line.metrics.oppBoardAtk}、敌血${line.metrics.oppHp}、留牌${line.metrics.handLeft}`;
}

function buildPromptBlock({ primary, alternative, diffSummary }) {
  const head = `【备选对比】${describeLine(primary, "A")}；${describeLine(alternative, "B")}。`;
  const tail = diffSummary && diffSummary.headline ? `差：${diffSummary.headline}。` : "";
  return clip(`${head}${tail}`, MAX_BLOCK_CHARS);
}

/** 纯规则理由：按「备选线最吃亏的那一项」讲，不写评分/权重这类术语。 */
function tradeoffReason({ primary, alternative, beatdown = null, handRead = null }) {
  const p = primary.deltas;
  const a = alternative.deltas;
  if (alternative.intent === AXIS_FACE && p.boardKill >= MIN_BOARD_KILL) {
    return `对面还有 ${p.boardKill} 点场攻没解，先清场更稳`;
  }
  if (alternative.intent === AXIS_HOLD && a.handSpent > p.handSpent) {
    return `这条线要多花 ${a.handSpent - p.handSpent} 张牌，后面会断档`;
  }
  if (alternative.intent === AXIS_HOLD && p.handSpent > a.handSpent) {
    return `少打 ${p.handSpent - a.handSpent} 张场面就压不住，这回合得铺出去`;
  }
  if (alternative.intent === AXIS_BOARD && a.faceDmg > p.faceDmg) {
    return `多打 ${a.faceDmg - p.faceDmg} 点脸不如先把场站住`;
  }
  if (handRead && handRead.expectBoardThreat) return "对面手里可能返场，先把场站住";
  if (beatdown && beatdown.role === "defender") return "我是防守方，掉血比抢脸更亏";
  if (alternative.intent === AXIS_TEMPO) return "另一条线打得更满，这回合先稳住更划算";
  return "按场面算这条更划算";
}

/** 模型漏写取舍句时的兜底（保证每个复杂回合都有理由可看）。 */
function buildFallbackTradeoff({ primary, alternative, beatdown = null, handRead = null } = {}) {
  if (!primary || !alternative) return "";
  const why = tradeoffReason({ primary, alternative, beatdown, handRead });
  return normalizeTradeoff(`不选${alternative.intentLabel}，因为${why}`);
}

const EMPTY = {
  primary: null,
  alternative: null,
  diffSummary: null,
  promptBlock: "",
  fallbackTradeoff: "",
};

/**
 * 主入口。
 *
 * @param {object} opts.boardSnapshot boardSnapshot
 * @param {object} [opts.tactical]    tacticalEngine 结果（`hasLethal` 决定是否静默）
 * @param {object} [opts.turnSim]     已算好的推演结果（省一次结算；缺则内部算）
 * @param {object} [opts.beatdown]    D75 攻防定位（给兜底理由用）
 * @param {object} [opts.handRead]    D76 读牌结果（给兜底理由用）
 */
function buildLineComparison({
  boardSnapshot = null,
  tactical = null,
  turnSim = null,
  beatdown = null,
  handRead = null,
} = {}) {
  const snap = boardSnapshot;
  if (!snap || !snap.active) return { ...EMPTY };
  // 必杀线一锤定音：这时候谈「另一条线」只会干扰模型。
  if (tactical && tactical.hasLethal) return { ...EMPTY };

  let sim = turnSim;
  if (!sim) {
    try {
      sim = simulateFromTactical(snap, tactical, {});
    } catch {
      sim = null;
    }
  }
  const rawLines = sim && Array.isArray(sim.lines) ? sim.lines : [];
  if (rawLines.length < 2) return { ...EMPTY };

  const base = baseMetrics(snap);
  const decorated = dedupe(rawLines.map((line) => decorate(line, base)));
  if (decorated.length < 2) return { ...EMPTY };

  const primary = decorated[0];
  // 主推线自己就把对面打死了 = 唯一答案，不凑备选。
  if (primary.lethal || primary.score >= LETHAL_SCORE) return { ...EMPTY };

  const alternative = pickAlternative(primary, decorated.slice(1));
  if (!alternative) return { ...EMPTY };

  const diffSummary = buildDiffSummary(primary, alternative);
  return {
    primary,
    alternative,
    diffSummary,
    promptBlock: buildPromptBlock({ primary, alternative, diffSummary }),
    fallbackTradeoff: buildFallbackTradeoff({ primary, alternative, beatdown, handRead }),
  };
}

module.exports = {
  AXIS_FACE,
  AXIS_BOARD,
  AXIS_HOLD,
  AXIS_TEMPO,
  AXIS_LABEL,
  MIN_FACE_DMG,
  MIN_BOARD_KILL,
  HOLD_HAND_SPENT,
  HOLD_MANA_LEFT,
  INTENT_DISTANCE,
  MAX_BLOCK_CHARS,
  TRADEOFF_PREFIX,
  boardAtkOf,
  baseMetrics,
  deltasOf,
  intentOf,
  intentDistance,
  signatureOf,
  dedupe,
  pickAlternative,
  buildDiffSummary,
  describeLine,
  buildPromptBlock,
  tradeoffReason,
  buildFallbackTradeoff,
  buildLineComparison,
};
