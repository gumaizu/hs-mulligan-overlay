"use strict";

const fs = require("fs");
const path = require("path");

/**
 * 正向稳健习惯记忆（D55）。
 *
 * 只记**做对的稳健操作**，不记失误 —— D69 起不再有局内偏差账本，这本账
 * 单独记、单独用，只给教练锚点供能，永远不出负面结论。
 *
 * 四类（都是本地可判的客观事实，不是「打得好」这种主观评价）：
 *   CLEAN_LETHAL          本地算出必斩，当回合干净收掉
 *   DISCOVER_FIRST        有发现/找牌机会，先找再打而不是盲铺
 *   RESPECTED_PLAY_AROUND 对手关键回合预警生效时没有盲铺
 *   DISCIPLINED_DEFEND    保命姿态下果断控场（解掉场面而不是贪脸）
 *
 * 三个约束决定了实现形态：
 *   1. 同类单局最多计 1 次（`Set` 去重）—— 否则一局刷出 8 次「干净斩杀」，
 *      锚点就成了噪音。
 *   2. 锚点只在累计 ≥ 2 次且**当前场景命中**时才出，且 ≤ 25 字。
 *      一次是巧合，两次才是习惯；而习惯只在该用的时候提，平时闭嘴。
 *   3. 落盘失败一律吞掉：这是加分项，不许因为它崩主流程。
 *
 * 纯 Node/JS：不 require electron，路径由外层注入，可在回放里直接喂样本。
 */

const HABIT_KINDS = [
  "CLEAN_LETHAL",
  "DISCOVER_FIRST",
  "RESPECTED_PLAY_AROUND",
  "DISCIPLINED_DEFEND",
];

/** 复盘卡上的短标签：四个字以内，与瑞士暗黑印刷风的字阶对齐。 */
const HABIT_LABELS = {
  CLEAN_LETHAL: "干净斩杀",
  DISCOVER_FIRST: "先找再打",
  RESPECTED_PLAY_AROUND: "防住关键回合",
  DISCIPLINED_DEFEND: "保命控场",
};

/**
 * 锚点文案：一句大白话，不夸、不劝、不复读。
 * 长度硬约束 25 字（见 MAX_ANCHOR_CHARS），超了就会把出牌 Prompt 顶破预算。
 */
const ANCHOR_TEXTS = {
  CLEAN_LETHAL: "斩杀算得干净，这次也先算伤害",
  DISCOVER_FIRST: "你习惯先找牌再打，这次也一样",
  RESPECTED_PLAY_AROUND: "关键回合你不盲铺，稳住",
  DISCIPLINED_DEFEND: "保命回合你控得住场，别急",
};

const MAX_ANCHOR_CHARS = 25;
const ANCHOR_MIN_COUNT = 2;
const MEMORY_VERSION = 1;

function toCount(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function emptyCounts() {
  const out = {};
  for (const k of HABIT_KINDS) out[k] = 0;
  return out;
}

/**
 * 单回合 / 单局的四类判定。纯函数：喂什么判什么，不看历史、不碰文件。
 *
 * @param {object} ctx
 * @param {boolean} [ctx.sawLethal]         本回合曾出现必斩
 * @param {boolean} [ctx.gameEnded]         该回合是否就是结束局的那一回合
 * @param {string}  [ctx.result]            win / loss / tie
 * @param {boolean} [ctx.sawDiscover]       本回合出现过发现/找牌
 * @param {boolean} [ctx.discoverBeforePlay]发现发生在任何出牌之前
 * @param {number}  [ctx.playedCount]       本回合实际出牌数（不含币）
 * @param {string}  [ctx.keyTurnWarning]    对手关键回合预警（空串 = 没预警）
 * @param {number}  [ctx.newMinions]        本回合新下的随从数
 * @param {number}  [ctx.boardMinionsAfter] 回合结束时我方随从数
 * @param {string}  [ctx.postureCode]       本回合战术姿态码
 * @param {number}  [ctx.enemyMinionsKilled]本回合解掉的敌方随从数
 * @returns {string[]} 命中的习惯（同一回合可多类，去重由调用方按局做）
 */
function detectHabits(ctx) {
  // null / 非对象一律当空场景：习惯判定永远不许抛错，它在 100ms 推送路径上。
  const c = ctx && typeof ctx === "object" ? ctx : {};
  const out = [];

  // 必斩且当回合收掉：赢了才算「干净」，赢了但没在这回合结束的不算。
  if (c.sawLethal === true && c.gameEnded === true && c.result === "win") {
    out.push("CLEAN_LETHAL");
  }

  // 先找牌再打：发现必须发生在出牌之前，且这回合确实打了牌。
  // 只开发现不出牌不算（那可能是被迫找牌），盲打后再发现也不算。
  if (
    c.sawDiscover === true &&
    c.discoverBeforePlay === true &&
    toCount(c.playedCount) > 0
  ) {
    out.push("DISCOVER_FIRST");
  }

  // 关键回合不盲铺：有预警、新下随从 ≤1、且回合结束时场面没堆起来。
  if (
    String(c.keyTurnWarning || "").trim() &&
    toCount(c.newMinions) <= 1 &&
    toCount(c.boardMinionsAfter) <= 3
  ) {
    out.push("RESPECTED_PLAY_AROUND");
  }

  // 保命回合控场：姿态是保命，并且真的解掉了东西（不是空喊保命）。
  if (c.postureCode === "DEFEND" && toCount(c.enemyMinionsKilled) > 0) {
    out.push("DISCIPLINED_DEFEND");
  }

  return out;
}

/**
 * 回合内解掉了几个敌方随从：按「回合开始时在场、结束时不在」算。
 * 正向习惯判定要这个数，所以只留一处实现。
 */
function countEnemyKills(turn, board) {
  const idsNow = new Set(((board && board.opponentMinions) || []).map((m) => m.id));
  let killed = 0;
  for (const id of (turn && turn.oppMinionIds) || []) {
    if (!idsNow.has(id)) killed += 1;
  }
  return killed;
}

/**
 * 从 `HabitObserver` 的 openTurn 结构直接判定 —— 观测点由它采集，
 * 判定规则在本文件。分开的理由：观察器只负责「看到了什么」，
 * 「什么算干净斩杀」只在这里定义一次。
 */
function detectTurnHabits(turn, { gameEnded = false, result = "", finalBoard = null } = {}) {
  const t = turn || {};
  const board = finalBoard || t.lastBoard || {};
  const after = (board.friendlyMinions || []).length;
  return detectHabits({
    sawLethal: t.sawLethal === true,
    gameEnded: gameEnded === true,
    result,
    sawDiscover: t.sawDiscover === true,
    discoverBeforePlay: t.discoverBeforePlay === true,
    playedCount: (t.plays || []).filter((p) => !p.isCoinCard).length,
    keyTurnWarning: t.keyTurn ? "key_turn" : "",
    newMinions: after - toCount(t.minionsAtStart),
    boardMinionsAfter: after,
    postureCode: t.postureCode || "",
    enemyMinionsKilled: countEnemyKills(t, board),
  });
}

/**
 * 正向锚点：**只在**「累计 ≥2 次」且「当前场景命中」时给一句 ≤25 字的提示。
 *
 * 两条都满足才出，是为了让这句话保持稀有 —— 每回合都夸一句，玩家两天就学会无视它。
 * 多个习惯同时命中时取累计次数最高的那个（同数按 HABIT_KINDS 顺序），只给一句。
 *
 * @param {object} memory `HabitMemory#snapshot()` 或同形对象
 * @param {object} currentContext
 * @param {string[]} [currentContext.kinds] 当前场景命中的习惯
 * @returns {string} 锚点文案；不满足条件返回空串
 */
function buildHabitAnchor(memory, currentContext = {}) {
  const counts = (memory && memory.counts) || {};
  const current = Array.isArray(currentContext.kinds) ? currentContext.kinds : [];
  let best = "";
  let bestCount = 0;
  for (const kind of HABIT_KINDS) {
    if (!current.includes(kind)) continue;
    const n = toCount(counts[kind]);
    if (n < ANCHOR_MIN_COUNT) continue;
    if (n > bestCount) {
      best = kind;
      bestCount = n;
    }
  }
  if (!best) return "";
  const text = ANCHOR_TEXTS[best] || "";
  return text.length > MAX_ANCHOR_CHARS ? text.slice(0, MAX_ANCHOR_CHARS) : text;
}

/**
 * 本地 JSON 持久化。
 *
 * 文件坏了就当没记过（不抛错、不阻断主流程）：习惯记忆是加分项，
 * 它挂掉最多是少一句鼓励，不该影响任何一局。
 */
class HabitMemory {
  constructor({ filePath = null } = {}) {
    this.filePath = filePath || null;
    this.counts = emptyCounts();
    this.lastAt = {};
    this.games = 0;
    this._load();
  }

  _load() {
    this.counts = emptyCounts();
    this.lastAt = {};
    this.games = 0;
    if (!this.filePath) return;
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, "utf8");
      if (!raw || !raw.trim()) return;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return;
      for (const kind of HABIT_KINDS) {
        this.counts[kind] = toCount(parsed.counts && parsed.counts[kind]);
        const at = Number(parsed.lastAt && parsed.lastAt[kind]);
        if (Number.isFinite(at) && at > 0) this.lastAt[kind] = at;
      }
      this.games = toCount(parsed.games);
    } catch {
      // 损坏 / 无权限 / 半截写入 → 回退空态，下次写盘覆盖
      this.counts = emptyCounts();
      this.lastAt = {};
      this.games = 0;
    }
  }

  _save() {
    if (!this.filePath) return false;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const payload = JSON.stringify({
        version: MEMORY_VERSION,
        games: this.games,
        counts: this.counts,
        lastAt: this.lastAt,
      });
      const tmpPath = `${this.filePath}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(tmpPath, `${payload}\n`, "utf8");
      fs.renameSync(tmpPath, this.filePath);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 记一局。同类重复只算一次（调用方已用 Set 去重，这里再兜一层）。
   * @param {string[]} kinds
   * @param {number} [timestamp]
   * @returns {object} 记完后的快照
   */
  recordGame(kinds, timestamp = Date.now()) {
    const ts = Number.isFinite(Number(timestamp)) ? Number(timestamp) : Date.now();
    const seen = new Set();
    for (const kind of kinds || []) {
      if (!HABIT_KINDS.includes(kind) || seen.has(kind)) continue;
      seen.add(kind);
      this.counts[kind] = toCount(this.counts[kind]) + 1;
      this.lastAt[kind] = ts;
    }
    if (seen.size > 0) this.games += 1;
    if (seen.size > 0) this._save();
    return this.snapshot();
  }

  snapshot() {
    const counts = {};
    const lastAt = {};
    for (const kind of HABIT_KINDS) {
      counts[kind] = toCount(this.counts[kind]);
      if (this.lastAt[kind]) lastAt[kind] = this.lastAt[kind];
    }
    return { games: this.games, counts, lastAt };
  }

  reset() {
    const before = this.games;
    this.counts = emptyCounts();
    this.lastAt = {};
    this.games = 0;
    this._save();
    return { removedGames: before };
  }
}


/**
 * 正向习惯的回合观察器（D69 从偏差账本收回）。
 *
 * 只负责记录「做对了什么」所需的最小观测点；不算偏差率、不落自己的文件，
 * 盘面到手就丢，唯一出口是结算时喂给 `HabitMemory.recordGame`。
 */
class HabitObserver {
  constructor({ habitMemory = null } = {}) {
    this.habitMemory = habitMemory || null;
    this.current = null;
  }

  reset() {
    this.current = { habits: new Set(), openTurn: null };
  }

  _ensure() {
    if (!this.current) this.reset();
    return this.current;
  }

  _open(board, tactical, turnKey, keyTurnWarning = "") {
    const cur = this._ensure();
    cur.openTurn = {
      turnKey,
      turn: toCount(board.turn),
      minionsAtStart: ((board && board.friendlyMinions) || []).length,
      oppMinionIds: new Set(((board && board.opponentMinions) || []).map((m) => m && m.id)),
      plays: [],
      lastBoard: board,
      sawLethal: Boolean(tactical && tactical.hasLethal),
      postureCode: (tactical && tactical.posture && tactical.posture.code) || "",
      keyTurn: Boolean(keyTurnWarning),
      sawDiscover: false,
      discoverBeforePlay: false,
    };
  }

  _close({ gameEnded = false, result = "", finalBoard = null } = {}) {
    const cur = this._ensure();
    const turn = cur.openTurn;
    if (!turn) return [];
    cur.openTurn = null;
    const kinds = detectTurnHabits(turn, {
      gameEnded,
      result,
      finalBoard: finalBoard || turn.lastBoard || null,
    });
    for (const kind of kinds) cur.habits.add(kind);
    return kinds;
  }

  onState({ board, tactical = null, keyTurnWarning = "" } = {}) {
    if (!board || !board.active) return;
    const cur = this._ensure();
    const turnKey = `${board.turn}|${board.displayTurn}`;
    if (!board.isMyTurn) {
      if (cur.openTurn) cur.openTurn.lastBoard = board;
      this._close();
      return;
    }
    if (!cur.openTurn || cur.openTurn.turnKey !== turnKey) {
      this._close();
      this._open(board, tactical, turnKey, keyTurnWarning);
      return;
    }
    cur.openTurn.lastBoard = board;
    if (tactical && tactical.hasLethal) cur.openTurn.sawLethal = true;
  }

  onCardPlayed(payload = {}) {
    const cur = this._ensure();
    const turn = cur.openTurn;
    if (!turn || !payload.cardId) return;
    turn.plays.push({
      cardId: String(payload.cardId),
      name: String(payload.name || ""),
      isCoinCard: Boolean(payload.isCoinCard),
    });
  }

  onDiscoverStart() {
    const cur = this._ensure();
    const turn = cur.openTurn;
    if (!turn) return;
    turn.sawDiscover = true;
    if (!turn.plays.length) turn.discoverBeforePlay = true;
  }

  endGame(meta = {}) {
    const cur = this._ensure();
    this._close({
      gameEnded: true,
      result: meta.result,
      finalBoard: meta.finalBoard || null,
    });
    this.current = null;
    const result = meta.result;
    if (result !== "win" && result !== "loss" && result !== "tie") {
      return { added: false, reason: "invalid_result", habits: [] };
    }
    const habits = Array.from(cur.habits || []);
    if (this.habitMemory) {
      try {
        this.habitMemory.recordGame(habits, meta.timestamp || Date.now());
      } catch {
        // 习惯是加分项：写盘失败不许影响主流程
      }
    }
    return { added: habits.length > 0, habits };
  }
}

module.exports = {
  HabitObserver,
  HABIT_KINDS,
  HABIT_LABELS,
  ANCHOR_TEXTS,
  ANCHOR_MIN_COUNT,
  MAX_ANCHOR_CHARS,
  detectHabits,
  detectTurnHabits,
  countEnemyKills,
  buildHabitAnchor,
  HabitMemory,
  emptyCounts,
};
