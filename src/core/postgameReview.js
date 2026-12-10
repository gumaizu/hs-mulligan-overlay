"use strict";

// 局后关键分歧回合复盘（D40）。
//
// 与 `deviationTracker` 的分工必须分清，否则同一件事会有两套口径：
//   - `deviationTracker`：只判**客观错**（空过 / 白打币 / 该换没换 / 漏斩），算比率，进统计；
//   - 这里：判「和你**当时的建议**不一致」的回合，只用于局后讲故事，不参与任何胜率/偏差率统计。
// 所以这里允许出现「打法明显偏离」这种带主观色彩的判据，`deviationTracker` 里不行。
//
// 局中只做轻量记录（每回合一行盘面简报 + 当时建议 + 实际打出的牌），
// 对局结束才把最多 3 个关键回合打包成**一次** Ollama 请求。纯 Node，禁引 Electron。

const POSTGAME_TIMEOUT_MS = 18000;
const MAX_REVIEW_TURNS = 3;
const MAX_BRIEF_CHARS = 78;
const MAX_DIFF_CHARS = 40;
const MAX_TAKEAWAY_CHARS = 30;
const MAX_MINION_NAME_CHARS = 4;

// 筛选优先级：漏斩 > 中后期高费关键回合 > 前期分歧
const TIER_LETHAL = 0;
const TIER_KEY = 1;
const TIER_EARLY = 2;
const KEY_TURN_MIN = 6;
const KEY_MANA_MIN = 6;

// 建议里出现这些词等于「没给方案」，不能当成「有建议却空过」（见 splitSteps）

const REASON_TIPS = {
  missed_lethal: "能斩就斩，别留到下回合",
  pass: "有牌有费就别空过",
  core_missed: "核心牌该先出，别先垫小牌",
  off_plan: "另起打法前先算清费用",
};

const POSTGAME_JSON_SCHEMA = {
  type: "object",
  properties: {
    turns: {
      type: "array",
      items: {
        type: "object",
        properties: {
          turn: { type: "integer" },
          diff: { type: "string" },
          takeaway: { type: "string" },
        },
        required: ["turn", "diff", "takeaway"],
      },
    },
  },
  required: ["turns"],
};

function toNum(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** 截断到 n 字，超了补省略号（只用于展示/提示词，不用于协议字段）。 */
function clip(text, n) {
  const s = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  if (!n || s.length <= n) return s;
  return `${s.slice(0, Math.max(1, n - 1))}…`;
}

function minionLine(m) {
  if (!m) return "";
  const name = clip(m.name || "", MAX_MINION_NAME_CHARS);
  const taunt = m.taunt ? "墙" : "";
  return `${toNum(m.atk)}/${toNum(m.hp)}${name}${taunt}`;
}

/** 一行盘面简报：回合 / 法力 / 双方血量 / 双方场面 / 手牌张数。 */
function formatBoardBrief(snapshot) {
  const snap = snapshot || {};
  const me = snap.me || {};
  const opp = snap.opp || {};
  const mana = snap.mana || {};
  const myBoard = (me.minions || []).slice(0, 3).map(minionLine).filter(Boolean).join(",") || "空";
  const oppBoard = (opp.minions || []).slice(0, 3).map(minionLine).filter(Boolean).join(",") || "空";
  const hp = me.armor ? `${toNum(me.hp, 30)}+${toNum(me.armor)}` : `${toNum(me.hp, 30)}`;
  const oppHp = opp.armor ? `${toNum(opp.hp, 30)}+${toNum(opp.armor)}` : `${toNum(opp.hp, 30)}`;
  return clip(
    `T${toNum(snap.displayTurn || snap.turn, 1)} 费${toNum(mana.avail)}/${toNum(mana.max)} ` +
      `血${hp} vs ${oppHp} | 我场 ${myBoard} | 敌场 ${oppBoard} | 手${(me.hand || []).length}`,
    MAX_BRIEF_CHARS
  );
}

/** 把 order 拆成纯牌名步骤：去序号、去「打出」、丢空过类占位。 */
function splitSteps(order) {
  return String(order || "")
    .split(/\s*(?:→|->)\s*/)
    .map((s) => s.replace(/^\s*\d+\s*[.、)]\s*/, "").replace(/^打出\s*/, "").trim())
    .filter(Boolean)
    // 「空过 / 结束回合」这类占位剥掉关键词后什么都不剩，不能当成一条建议
    .filter((s) => s.replace(/空过|结束回合|跳过|[\s/、,，]/g, "").length > 0);
}

function tierOf(turn, mana) {
  if (toNum(turn) >= KEY_TURN_MIN && toNum(mana) >= KEY_MANA_MIN) return TIER_KEY;
  return TIER_EARLY;
}

/**
 * 局中记录器。每局一个实例，`reset()` 在开新局时清空（复用现有 game:create 钩子）。
 */
class PostgameReviewTracker {
  constructor() {
    this.current = null;
    this.divergences = [];
  }

  reset() {
    this.current = null;
    this.divergences = [];
  }

  _openTurn(snapshot, tactical, board) {
    const turnKey = `${toNum(snapshot.turn)}|${toNum(snapshot.displayTurn)}`;
    this.current = {
      turnKey,
      turn: toNum(snapshot.displayTurn || snapshot.turn, 1),
      mana: toNum(snapshot.mana && snapshot.mana.avail),
      brief: formatBoardBrief(snapshot),
      advice: null,
      sawLethal: Boolean(tactical && tactical.hasLethal),
      plays: [],
      heroPowerUsed: false,
      // 用解析器原始盘面（带 numAttacksThisTurn），快照里没有这个字段
      lastBoard: board || snapshot,
    };
  }

  _mergeAdvice(snapshot, tactical, coachState) {
    const cur = this.current;
    if (!cur) return;
    if (tactical && tactical.hasLethal) {
      cur.sawLethal = true;
      if (!cur.advice || cur.advice.source !== "lethal") {
        const steps = Array.isArray(tactical.lethalSteps) ? tactical.lethalSteps : [];
        cur.advice = { source: "lethal", order: steps.join(" → "), steps: [] };
      }
      return;
    }
    const cs = coachState || {};
    if (cs.status !== "ready") return;
    // D41 起建议是 steps 数组；旧形态（order 单字符串）仍兼容，用 splitSteps 兜住
    const rawSteps = Array.isArray(cs.steps) && cs.steps.length ? cs.steps : cs.order;
    if (!rawSteps || (Array.isArray(rawSteps) && !rawSteps.length)) return;
    // 静默重算不推 loading，旧回合的 ready 会滞留在状态里：
    // 签名以 `T<原始回合数>|` 开头，对不上就不是本回合的建议。
    const sig = String(cs.signature || "");
    if (sig && !sig.startsWith(`T${toNum(snapshot.turn)}|`)) return;
    const steps = Array.isArray(rawSteps) ? rawSteps.map((s) => String(s || "").trim()).filter(Boolean) : splitSteps(rawSteps);
    if (!steps.length) return;
    cur.advice = {
      source: "ai",
      order: steps.join("，"),
      steps,
      pick: String(cs.pick || ""),
    };
  }

  /**
   * 100ms 推送里调用。非我方回合 / 对局结束都会在这里收口上一回合。
   * `board` 是解析器原始盘面（判「有没有攻击过」靠它的 `numAttacksThisTurn`，
   * 压缩快照 `boardSnapshot` 里没有这个字段，只用来写简报）。
   */
  onState({ boardSnapshot, tactical, coachState, board = null } = {}) {
    const snap = boardSnapshot || {};
    if (!snap.active) {
      this._closeTurn({});
      return;
    }
    const turnKey = `${toNum(snap.turn)}|${toNum(snap.displayTurn)}`;
    if (!snap.isMyTurn) {
      // 只在拿到原始盘面时更新：它是回合结束时最后一份带 numAttacksThisTurn 的盘面
      if (this.current && this.current.turnKey === turnKey && board) {
        this.current.lastBoard = board;
      }
      this._closeTurn({});
      return;
    }
    if (!this.current || this.current.turnKey !== turnKey) {
      this._closeTurn({});
      this._openTurn(snap, tactical, board);
    } else if (board) {
      this.current.lastBoard = board;
    }
    this._mergeAdvice(snap, tactical, coachState);
  }

  onCardPlayed(payload = {}) {
    if (!this.current || !payload.cardId) return;
    this.current.plays.push({
      cardId: String(payload.cardId),
      name: String(payload.name || ""),
      isCoinCard: Boolean(payload.isCoinCard),
    });
  }

  onHeroPowerUsed() {
    if (this.current) this.current.heroPowerUsed = true;
  }

  _closeTurn({ gameEnded = false, result = null, finalBoard = null } = {}) {
    const cur = this.current;
    if (!cur) return null;
    this.current = null;

    const board = finalBoard || cur.lastBoard || {};
    const played = cur.plays.filter((p) => !p.isCoinCard).map((p) => p.name || p.cardId).filter(Boolean);
    const heroPowerUsed = cur.heroPowerUsed;
    // 只打脸不铺场不是「空过」：有随从本回合攻击过就算做过事（死在交换里的会漏，已知边界）。
    const attacksMade = (board.friendlyMinions || []).filter(
      (m) => toNum(m.numAttacksThisTurn) > 0
    ).length;
    const steps = (cur.advice && cur.advice.steps) || [];
    const lethalMissed = cur.sawLethal && !(gameEnded && result === "win");

    let reason = null;
    if (lethalMissed) {
      reason = "missed_lethal";
    } else if (steps.length) {
      const playedSet = new Set(played);
      const matched = steps.filter((n) => playedSet.has(n));
      const offPlan = played.filter(
        (n) => !steps.some((s) => s === n || s.includes(n) || n.includes(s))
      );
      if (!played.length && !heroPowerUsed && attacksMade === 0) {
        reason = "pass";
      } else if (steps[0] && !playedSet.has(steps[0]) && played.length) {
        reason = "core_missed";
      } else if (!matched.length && offPlan.length && steps.length >= 2) {
        reason = "off_plan";
      }
    }
    if (!reason) return null;

    const adviceText = cur.advice ? cur.advice.order || "斩杀" : "";
    const playedText = played.length ? played.slice(0, 6).join(" → ") : heroPowerUsed ? "英雄技能" : "空过";
    const entry = {
      turn: cur.turn,
      tier: reason === "missed_lethal" ? TIER_LETHAL : tierOf(cur.turn, cur.mana),
      reason,
      mana: cur.mana,
      manaLeft: toNum(board.availableMana),
      brief: cur.brief,
      adviceText,
      playedText,
      adviceSource: cur.advice ? cur.advice.source : "",
    };
    this.divergences.push(entry);
    return entry;
  }

  /** 对局结束：收口最后一回合，返回已排好序的关键回合（最多 3 条）。 */
  endGame({ result = null, finalBoard = null } = {}) {
    this._closeTurn({ gameEnded: true, result, finalBoard });
    // 赢在自己回合时，上一帧可能先把回合收掉了（盘面先翻成对手回合），
    // 那条「漏斩」必然是误判：赢的回合不可能同时漏斩。只清最后一回合。
    if (result === "win" && this.divergences.length) {
      const lastTurn = Math.max(...this.divergences.map((d) => toNum(d.turn)));
      this.divergences = this.divergences.filter(
        (d) => !(d.reason === "missed_lethal" && toNum(d.turn) === lastTurn)
      );
    }
    const turns = selectKeyTurns(this.divergences);
    this.divergences = [];
    return { turns };
  }
}

/** 优先级排序：漏斩置顶 → 中后期高费 → 前期；同档靠后的回合更接近胜负手。 */
function selectKeyTurns(divergences, max = MAX_REVIEW_TURNS) {
  const list = Array.isArray(divergences) ? divergences.filter(Boolean) : [];
  const seen = new Set();
  const unique = [];
  for (const d of list) {
    const turn = toNum(d.turn);
    if (seen.has(turn)) continue;
    seen.add(turn);
    unique.push(d);
  }
  unique.sort((a, b) => toNum(a.tier) - toNum(b.tier) || toNum(b.turn) - toNum(a.turn));
  return unique.slice(0, Math.max(1, max));
}

/** 模型不可用时的兜底：用记录里的「建议 / 实际」直接拼一条，不编造。 */
function buildFallbackReview(turns) {
  return (turns || []).map((t) => ({
    turn: toNum(t.turn),
    diff: clip(`建议${t.adviceText || "斩杀"}，实际${t.playedText}`, MAX_DIFF_CHARS),
    takeaway: clip(REASON_TIPS[t.reason] || "这回合值得回看", MAX_TAKEAWAY_CHARS),
  }));
}

function buildPostgamePrompt({ turns = [], result = "", deckName = "", oppClassZh = "" } = {}) {
  const resultZh = result === "win" ? "胜" : result === "loss" ? "负" : "平";
  const header = [
    "你是炉石老哥，打完一局给兄弟复盘，说话直白，别用客服腔。",
    "只复盘下面这几个回合：diff 写清「当时建议什么、你实际打了什么」，别整段照抄建议；takeaway 用30字内大白话说下次怎么办。",
    "turn 必须原样照抄给你的回合号，不许自己编号。",
    '仅输出JSON：{"turns":[{"turn":6,"diff":"...","takeaway":"..."}]}',
    "",
  ].join("\n");
  const body = [`【局况】${resultZh} | ${clip(deckName || "我方", 12)} vs ${clip(oppClassZh || "对手", 10)}`];
  for (const t of turns) {
    body.push(
      `【T${toNum(t.turn)}】${t.brief || ""} | 建议: ${clip(t.adviceText || "斩杀", 30)} | 实际: ${clip(t.playedText, 24)}`
    );
  }
  return `${header}${body.join("\n")}`;
}

function extractJson(rawInput) {
  if (rawInput && typeof rawInput === "object") return rawInput;
  let text = String(rawInput == null ? "" : rawInput).trim();
  if (!text) return null;
  text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start !== -1 && end > start) text = text.slice(start, end + 1);
  try {
    const obj = JSON.parse(text);
    return obj && typeof obj === "object" ? obj : null;
  } catch {
    return null;
  }
}

/**
 * 严格解析：回合号必须是**我们给过**的回合，条数最多 3，超长按字上限截断。
 * 模型编回合号 / 编条目一律丢弃 —— 宁可比给过的少，也不能凭空多出一个回合。
 */
function parsePostgameResponse(rawInput, { turns = [] } = {}) {
  const obj = extractJson(rawInput);
  if (!obj) return null;
  const list = Array.isArray(obj.turns) ? obj.turns : Array.isArray(obj.items) ? obj.items : null;
  if (!list) return null;
  const allowed = new Set((turns || []).map((t) => toNum(t.turn)));
  const items = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const turn = toNum(item.turn, -1);
    if (!allowed.has(turn) || items.some((x) => x.turn === turn)) continue;
    const diff = clip(item.diff, MAX_DIFF_CHARS);
    const takeaway = clip(item.takeaway, MAX_TAKEAWAY_CHARS);
    if (!diff && !takeaway) continue;
    items.push({ turn, diff, takeaway });
    if (items.length >= MAX_REVIEW_TURNS) break;
  }
  return items.length ? { source: "ai", items } : null;
}

module.exports = {
  POSTGAME_TIMEOUT_MS,
  POSTGAME_JSON_SCHEMA,
  MAX_REVIEW_TURNS,
  MAX_DIFF_CHARS,
  MAX_TAKEAWAY_CHARS,
  TIER_LETHAL,
  TIER_KEY,
  TIER_EARLY,
  PostgameReviewTracker,
  formatBoardBrief,
  splitSteps,
  selectKeyTurns,
  buildFallbackReview,
  buildPostgamePrompt,
  parsePostgameResponse,
};
