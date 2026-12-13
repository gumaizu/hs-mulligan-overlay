"use strict";

/**
 * D80：实战分歧偏好静默采集（纯 Node）。
 *
 * 只做三件事，全程不阻塞对局、不碰 UI：
 *   ① 回合内记下引擎给出的候选线（Line A / Line B …）与各自归一化特征向量；
 *   ② 回合结束时拿玩家**实际打出的牌序**去比对——命中 Line A 记「采纳」，
 *      否决 Line A 却命中另一条线 → 生成一条 `winner > loser` 偏好样本；
 *   ③ 对局结束按胜负给样本加权（胜 1.0 / 败 0.4），以 JSONL 追加落盘。
 *
 * 写盘失败一律吞掉：采集是加分项，绝不能影响出牌建议与记牌窗。
 */

const fs = require("fs");
const path = require("path");

const WIN_WEIGHT = 1.0;
const LOSS_WEIGHT = 0.4;
const MAX_PENDING = 200;

function clamp01(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000;
}

/** 归一化特征向量：抢脸 / 解场 / 留牌 / 余费 / 站场，全部落在 0..1。 */
function featuresOf(line) {
  const m = (line && line.metrics) || {};
  const d = (line && line.deltas) || {};
  const faceDmg = d.faceDmg != null ? Number(d.faceDmg) : 30 - Number(m.oppHp ?? 30);
  return {
    face: clamp01(faceDmg / 15),
    board: clamp01((Number(d.boardKill) || 0) / 10),
    hold: clamp01((Number(m.handLeft) || 0) / 10),
    mana: clamp01((Number(m.manaLeft) || 0) / 10),
    presence: clamp01((Number(m.meBoardAtk) || 0) / 20),
  };
}

/** 牌名多重集签名：同名牌算两张，顺序不敏感（出牌顺序由引擎排过，不比顺序）。 */
function playsSignature(plays) {
  return (Array.isArray(plays) ? plays : [])
    .map((p) => String((p && p.name) || "").trim())
    .filter(Boolean)
    .sort()
    .join("|");
}

function lineSignature(line) {
  return playsSignature(line && line.plays);
}

function createPreferenceCollector({ filePath = "", fsImpl = fs, clock = Date.now } = {}) {
  const turns = new Map();
  const pending = [];
  let samples = 0;
  let adopted = 0;
  let diverged = 0;

  const keyOf = (gameId, turn) => `${String(gameId || "")}#${String(turn || 0)}`;

  /** 记一条回合候选（同回合重复调用以最后一次为准）。 */
  function recordTurn({ gameId = "", turn = 0, archetype = "", speed = "", lines = [], primaryId = "", alternativeId = "" } = {}) {
    const list = (Array.isArray(lines) ? lines : []).filter((l) => l && Array.isArray(l.plays) && l.plays.length);
    if (!list.length) return false;
    turns.set(keyOf(gameId, turn), {
      gameId,
      turn,
      archetype,
      speed,
      primaryId,
      alternativeId,
      lines: list.map((l) => ({
        id: String(l.id || ""),
        signature: lineSignature(l),
        features: featuresOf(l),
        score: Number(l.score) || 0,
      })),
    });
    if (turns.size > 40) turns.delete(turns.keys().next().value);
    return true;
  }

  /**
   * 回合结束比对实际出牌。返回 `"adopted"` / `"diverged"` / `"unknown"`。
   * 没有候选记录或实际牌序对不上任何一条线，都记 `unknown`（不产出样本）。
   */
  function observeTurn({ gameId = "", turn = 0, plays = [] } = {}) {
    const key = keyOf(gameId, turn);
    const rec = turns.get(key);
    if (!rec) return "unknown";
    const sig = playsSignature(plays);
    if (!sig) return "unknown";
    turns.delete(key);

    const primary = rec.lines.find((l) => l.id === rec.primaryId) || rec.lines[0];
    if (primary && sig === primary.signature) {
      adopted += 1;
      return "adopted";
    }
    const winner = rec.lines.find((l) => l.id !== (primary && primary.id) && sig === l.signature);
    if (!winner || !primary) return "unknown";
    diverged += 1;
    pending.push({
      archetype: rec.archetype,
      speed: rec.speed,
      turn: rec.turn,
      gameId: rec.gameId,
      winnerFeatures: winner.features,
      loserFeatures: primary.features,
      winnerId: winner.id,
      loserId: primary.id,
      weight: WIN_WEIGHT,
    });
    if (pending.length > MAX_PENDING) pending.shift();
    return "diverged";
  }

  /** 对局结束：按胜负给待写样本加权并追加 JSONL（纯静默）。 */
  function finishGame({ gameId = "", win = false } = {}) {
    const weight = win ? WIN_WEIGHT : LOSS_WEIGHT;
    const batch = [];
    for (const s of pending) {
      if (gameId && s.gameId && s.gameId !== gameId) continue;
      batch.push({ ...s, win: Boolean(win), weight, ts: clock() });
    }
    if (!batch.length) return { written: 0 };
    for (let i = pending.length - 1; i >= 0; i -= 1) {
      if (!gameId || !pending[i].gameId || pending[i].gameId === gameId) pending.splice(i, 1);
    }
    if (!filePath) return { written: 0 };
    try {
      fsImpl.mkdirSync(path.dirname(filePath), { recursive: true });
      fsImpl.appendFileSync(filePath, `${batch.map((s) => JSON.stringify(s)).join("\n")}\n`, "utf8");
    } catch {
      return { written: 0 };
    }
    samples += batch.length;
    return { written: batch.length };
  }

  function stats() {
    return { adopted, diverged, pending: pending.length, samples };
  }

  function reset() {
    turns.clear();
    pending.length = 0;
    adopted = 0;
    diverged = 0;
    samples = 0;
  }

  return { recordTurn, observeTurn, finishGame, stats, reset };
}

module.exports = {
  WIN_WEIGHT,
  LOSS_WEIGHT,
  MAX_PENDING,
  featuresOf,
  playsSignature,
  createPreferenceCollector,
};
