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
const { cloneState, lineMetrics } = require("./turnSimulator");
const { applyPlay, applyAttack, consumeHand, isCoinCard } = require("./turnSettle");
const { getCardEffectText } = require("./cardTextIndex");
const { speedFromText } = require("./deckProfile");
const { matchesRef, normalizeAction, resolveTargetMinion } = require("./planValidatorHelpers");

const WIN_WEIGHT = 1.0;
const LOSS_WEIGHT = 0.4;
const MAX_PENDING = 200;
const FEATURE_KEYS = ["face", "board", "hold", "mana", "presence"];

function clamp01(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000;
}

function hasFeatureDiff(a, b) {
  if (!a || !b) return false;
  return FEATURE_KEYS.some((k) => Math.abs((Number(a[k]) || 0) - (Number(b[k]) || 0)) > 1e-9);
}

/** 归一化特征向量：抢脸 / 解场 / 留牌 / 余费 / 站场，全部落在 0..1。 */
function featuresOf(line, base = null) {
  const m = (line && line.metrics) || {};
  const d = (line && line.deltas) || {};
  const baseOppHp = base && Number.isFinite(Number(base.oppHp)) ? Number(base.oppHp) : 30;
  const faceDmg =
    d.faceDmg != null
      ? Number(d.faceDmg)
      : Math.max(0, baseOppHp - Number(m.oppHp ?? baseOppHp));
  const boardKill =
    d.boardKill != null
      ? Number(d.boardKill)
      : base && Number.isFinite(Number(base.oppBoardAtk))
        ? Math.max(0, Number(base.oppBoardAtk) - Number(m.oppBoardAtk ?? base.oppBoardAtk))
        : 0;
  return {
    face: clamp01(faceDmg / 15),
    board: clamp01((Number(boardKill) || 0) / 10),
    hold: clamp01((Number(m.handLeft) || 0) / 10),
    mana: clamp01((Number(m.manaLeft) || 0) / 10),
    presence: clamp01((Number(m.meBoardAtk) || 0) / 20),
  };
}

function dealHeroDmg(side, dmg) {
  let left = Math.max(0, Number(dmg) || 0);
  if (!side || left <= 0) return;
  if (Number(side.armor) > 0) {
    const a = Math.min(Number(side.armor), left);
    side.armor -= a;
    left -= a;
  }
  side.hp -= left;
}

function parseStepOrAction(raw, idx) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const hasNormTarget = !raw.target || (typeof raw.target === "object" && Boolean(raw.target.ref));
    if (raw.kind && raw.ref && hasNormTarget) return raw;
    const norm = normalizeAction(raw, idx);
    return {
      ...norm,
      ...(raw.target && typeof raw.target === "object" && raw.target.ref ? { target: raw.target } : {}),
      ...(raw.resolvedId != null ? { resolvedId: raw.resolvedId } : {}),
      ...(raw.resolvedName ? { resolvedName: raw.resolvedName } : {}),
      ...(raw.targetFace != null ? { targetFace: Boolean(raw.targetFace) } : {}),
    };
  }
  const s = String(raw == null ? "" : raw).replace(/\s+/g, " ").trim();
  if (!s) return { kind: "invalid" };
  if (/^(?:场上)?全员(?:打脸|走脸)|^(?:走脸|打脸)$/.test(s)) return { kind: "all_face" };
  const playM = s.match(/^(?:打出|使用|施放|挂任务[:：]?)\s*(.+?)(?:\s*\(\d+费[^)]*\))?$/);
  if (playM) return { kind: "play", ref: playM[1].trim(), target: null, useCoin: false };
  const tradeM = s.match(
    /^(.+?)\s*(?:剧毒吃掉|白吃|吃掉|换掉|交换|过墙|解掉|攻击|撞|解|打|->|→)\s*(?:敌方\s*)?(.+)$/
  );
  if (tradeM) {
    const tRef = tradeM[2].trim();
    const face = /^(?:face|hero|脸|英雄|对方英雄|敌方英雄)$/i.test(tRef);
    return { kind: "attack", ref: tradeM[1].trim(), target: { ref: tRef, id: "", face }, targetFace: face };
  }
  return normalizeAction(s, idx);
}

/** 按回合初盘面逐步结算动作序列（兼容 check.actions 与 localSteps），输出五维归一化特征。 */
function featuresFromActions(boardSnapshot, actions = [], { cardTextIndex = null } = {}) {
  if (!boardSnapshot || typeof boardSnapshot !== "object") return null;
  const state = cloneState(boardSnapshot, { cardTextIndex });
  const base = lineMetrics(state);
  const me = boardSnapshot.me || {};
  const rawHand = Array.isArray(me.hand) ? me.hand : [];
  let heroAtk = Math.max(0, Number(me.atk) || Number(me.weapon && me.weapon.atk) || 0);
  const usedRawIdx = new Set();

  for (let i = 0; i < (Array.isArray(actions) ? actions.length : 0); i += 1) {
    const act = parseStepOrAction(actions[i], i);
    if (!act || act.kind === "invalid") continue;
    if (act.kind === "all_face") {
      applyAttack(state, "face");
      continue;
    }
    if (act.useCoin) {
      const coin = state.hand.find((c) => isCoinCard(c));
      if (coin) {
        consumeHand(state, coin);
        state.mana += 1;
      }
    }
    if (act.kind === "play") {
      const ref = act.resolvedId != null ? String(act.resolvedId) : act.ref || act.resolvedName || act.name;
      const handItem = state.hand.find(
        (c) => (act.resolvedId != null && String(c.entityId) === String(act.resolvedId)) || matchesRef({ id: c.entityId, cardId: c.cardId, name: c.name }, ref)
      );
      const rawIdx = rawHand.findIndex(
        (c, idx) => !usedRawIdx.has(idx) && ((act.resolvedId != null && String(c && (c.id ?? c.entityId)) === String(act.resolvedId)) || matchesRef(c, ref))
      );
      if (rawIdx >= 0) usedRawIdx.add(rawIdx);
      const src = (rawIdx >= 0 ? rawHand[rawIdx] : null) || handItem;
      if (!src) continue;
      const oppTarget = act.target && !act.target.face ? resolveTargetMinion(state.opp.minions.filter((m) => m && m.hp > 0), act.target) : null;
      const cost = act.cost != null && Number.isFinite(Number(act.cost)) ? Number(act.cost) : Number(src.cost) || 0;
      const hp = src.hp != null ? Number(src.hp) : Math.max(1, (Number(src.health) || 1) - (Number(src.damage) || 0));
      const playObj = { ...src, entityId: String((handItem && handItem.entityId) || src.id || src.entityId || ""), cost, hp, ...(oppTarget ? { targetId: oppTarget.id } : {}) };
      const prevTargetHp = oppTarget ? oppTarget.hp : null;
      const prevTargetShield = oppTarget ? oppTarget.shield : null;
      const prevHeroHp = state.opp.hp + state.opp.armor;
      const type = String(playObj.type || "").toUpperCase();
      if (type === "W") {
        state.mana = Math.max(0, state.mana - cost);
        consumeHand(state, playObj);
        heroAtk = Math.max(1, Number(src.atk) || 1);
        continue;
      }
      applyPlay(state, playObj);
      const txt = getCardEffectText(String(playObj.cardId || ""), cardTextIndex) || String(playObj.text || "");
      if (oppTarget && state.opp.minions.includes(oppTarget) && oppTarget.hp === prevTargetHp && oppTarget.shield === prevTargetShield) {
        if (/消灭|移除/.test(txt)) state.opp.minions = state.opp.minions.filter((m) => m !== oppTarget);
        else {
          const dm = txt.match(/造成\s*\*?\s*(\d+)\s*点伤害/);
          if (dm) {
            if (oppTarget.shield) oppTarget.shield = false;
            else oppTarget.hp -= (Number(dm[1]) || 0) + (Number(state.spellPower) || 0);
            if (oppTarget.hp <= 0) state.opp.minions = state.opp.minions.filter((m) => m !== oppTarget);
          }
        }
      } else if (type === "S" && (!act.target || act.target.face) && state.opp.hp + state.opp.armor === prevHeroHp) {
        const dm = (act.target && act.target.face ? txt.match(/造成\s*\*?\s*(\d+)\s*点伤害/) : null) || txt.match(/(?:对敌方英雄|对所有敌人)[^。；]*造成\s*\*?\s*(\d+)\s*点伤害/);
        if (dm) dealHeroDmg(state.opp, (Number(dm[1]) || 0) + (Number(state.spellPower) || 0));
      }
      continue;
    }
    if (act.kind === "attack") {
      const ref = String(act.resolvedName || act.ref || act.name || "");
      const isHero = act.resolvedId === "hero" || /^(?:hero|英雄|我方英雄|己方英雄|主角|脸)$/i.test(ref);
      const attacker = isHero
        ? null
        : state.me.minions.find((m) => m && m.hp > 0 && act.resolvedId != null && String(m.id) === String(act.resolvedId)) ||
          state.me.minions.find((m) => m && m.hp > 0 && matchesRef(m, ref));
      const atk = isHero ? heroAtk : Number(attacker && attacker.atk) || 0;
      if (attacker) attacker.rem = Math.max(0, (Number(attacker.rem) || 1) - 1);
      if (atk <= 0 && !(attacker && attacker.poisonous)) continue;
      if (act.targetFace || (act.target && act.target.face)) dealHeroDmg(state.opp, atk);
      else {
        const aliveOpp = state.opp.minions.filter((m) => m && m.hp > 0);
        const victim = resolveTargetMinion(aliveOpp, act.target) || aliveOpp.find((m) => m.taunt) || aliveOpp[0];
        if (victim) {
          const vAtk = Number(victim.atk) || 0;
          if (victim.shield) victim.shield = false;
          else victim.hp -= attacker && attacker.poisonous ? victim.hp : atk;
          if (attacker) { if (attacker.shield) attacker.shield = false; else attacker.hp -= vAtk; }
          state.opp.minions = state.opp.minions.filter((m) => m && m.hp > 0);
          state.me.minions = state.me.minions.filter((m) => m && m.hp > 0);
        }
      }
      continue;
    }
    const fallbackCost = act.kind === "forge" ? 2 : act.kind === "trade" ? 1 : act.kind === "hero_power" ? Number((me.heroPower && me.heroPower.cost) ?? 2) : 0;
    const cost = act.cost != null && Number.isFinite(Number(act.cost)) ? Number(act.cost) : fallbackCost;
    state.mana = Math.max(0, state.mana - cost);
  }
  return featuresOf({ metrics: lineMetrics(state) }, base);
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
  const revisedTurns = new Set();
  const pending = [];
  let samples = 0;
  let adopted = 0;
  let diverged = 0;
  let revised = 0;

  const keyOf = (gameId, turn) => `${String(gameId || "")}#${String(turn || 0)}`;

  function dropTurnState(gameId = "") {
    if (!gameId) {
      turns.clear();
      revisedTurns.clear();
      return;
    }
    const prefix = `${String(gameId)}#`;
    for (const k of [...turns.keys()]) if (k.startsWith(prefix)) turns.delete(k);
    for (const k of [...revisedTurns]) if (k.startsWith(prefix)) revisedTurns.delete(k);
  }

  /** 记一条回合候选（同回合重复调用以最后一次为准）。 */
  function recordTurn({
    gameId = "",
    turn = 0,
    archetype = "",
    speed = "",
    lines = [],
    primaryId = "",
    alternativeId = "",
    boardSnapshot = null,
  } = {}) {
    const list = (Array.isArray(lines) ? lines : []).filter((l) => l && Array.isArray(l.plays) && l.plays.length);
    if (!list.length) return false;
    const base = boardSnapshot ? lineMetrics(cloneState(boardSnapshot)) : null;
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
        features: featuresOf(l, base),
        score: Number(l.score) || 0,
      })),
    });
    if (turns.size > 40) turns.delete(turns.keys().next().value);
    return true;
  }

  /** 记一条 free_plan 改判样本（verdict==="revised"、有本地基线且五维特征有实质差值，同回合去重）。 */
  function recordRevision({
    gameId = "",
    turn = 0,
    archetype = "",
    speed = "",
    deckName = "",
    verdict = "",
    boardSnapshot = null,
    winnerActions = [],
    loserSteps = [],
    localSig = "",
    cloudSig = "",
    cardTextIndex = null,
  } = {}) {
    try {
      if (verdict !== "revised") return false;
      if (!boardSnapshot || !Array.isArray(winnerActions) || !winnerActions.length) return false;
      if (!Array.isArray(loserSteps) || !loserSteps.length) return false;
      const t = Number(turn) || 0;
      const key = keyOf(gameId, t);
      if (revisedTurns.has(key)) return false;
      const winnerFeatures = featuresFromActions(boardSnapshot, winnerActions, { cardTextIndex });
      const loserFeatures = featuresFromActions(boardSnapshot, loserSteps, { cardTextIndex });
      if (!hasFeatureDiff(winnerFeatures, loserFeatures)) return false;
      revisedTurns.add(key);
      if (revisedTurns.size > 80) revisedTurns.delete(revisedTurns.values().next().value);
      turns.delete(key);
      revised += 1;
      pending.push({
        source: "free_plan_revised",
        verdict: "revised",
        archetype: String(archetype || ""),
        speed: String(speed || speedFromText(deckName) || ""),
        turn: t,
        gameId: String(gameId || ""),
        winnerId: "C",
        loserId: "A",
        localSig: String(localSig || ""),
        cloudSig: String(cloudSig || ""),
        winnerFeatures,
        loserFeatures,
        weight: WIN_WEIGHT,
      });
      if (pending.length > MAX_PENDING) pending.shift();
      return true;
    } catch {
      return false;
    }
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
    dropTurnState(gameId);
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

  /** 清空未结算残局待写池（退局 reset / 平局 tie / 日志追赶），防止串到下局胜负。 */
  function clearPending(gameId = "") {
    dropTurnState(gameId);
    if (!gameId) {
      pending.length = 0;
      return;
    }
    for (let i = pending.length - 1; i >= 0; i -= 1) {
      if (pending[i].gameId === gameId) pending.splice(i, 1);
    }
  }

  function stats() {
    return { adopted, diverged, revised, pending: pending.length, samples };
  }

  function reset() {
    clearPending();
    adopted = 0;
    diverged = 0;
    revised = 0;
    samples = 0;
  }

  return { recordTurn, recordRevision, observeTurn, finishGame, clearPending, stats, reset };
}

module.exports = {
  WIN_WEIGHT,
  LOSS_WEIGHT,
  hasFeatureDiff,
  featuresOf,
  featuresFromActions,
  createPreferenceCollector,
};
