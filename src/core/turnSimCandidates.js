"use strict";

/**
 * 推演候选扩展与高价值规则加成（从 `turnSimulator.js` 拆出，纯 Node，零 Electron）。
 *   1. 禁止高费高压局 `hold` 空过反超；
 *   2. 为兹伊 5/5 兆示/高价值战吼、巨型随从与英雄清场牌补充候选线并补齐手牌属性；
 *   3. 给出对应的局面价值加成。
 */

const { getCardEffectText } = require("./cardTextIndex");
const { ZEE_READY_PROGRESS } = require("./heroPowerBrief");
const { isOppDrawBattlecry, isSymmetricAoePlay } = require("./turnOrderRules");
const { isCoinCardId } = require("./constants");
const { raceOf, synergySpecOf, isSynergySource } = require("./turnSettle");
const { evaluateCandidateHorizon } = require("./oppClapbackEvaluator");
const { applyBurnClockAdjustments } = require("./burnClockEvaluator");

function num(v, d = 0) {
  if (v == null || v === "") return d;
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function isMinionType(p) {
  return /^(M|MINION)$/i.test(String((p && (p.type || p.cardType)) || ""));
}

function cardTextOf(c, cardTextIndex) {
  if (!c) return "";
  return String(c.text || "") || getCardEffectText(String(c.cardId || ""), cardTextIndex);
}

function enrichPlayFromHand(play, hand, cardTextIndex = null) {
  if (!play) return play;
  const list = Array.isArray(hand) ? hand : [];
  const match = list.find(
    (c) =>
      c &&
      ((play.entityId && String(c.id || c.entityId || "") === String(play.entityId)) ||
        (play.cardId && c.cardId === play.cardId) ||
        (play.name && c.name === play.name))
  );
  if (!match) return play;
  const txt = cardTextOf(match, cardTextIndex);
  return {
    ...play,
    atk: play.atk != null ? play.atk : match.atk,
    hp: play.hp != null ? play.hp : match.hp,
    taunt: Boolean(play.taunt || match.taunt || /嘲讽/.test(txt)),
    shield: Boolean(play.shield || match.divineShield || /圣盾/.test(txt)),
    rush: Boolean(play.rush || match.rush || /突袭/.test(txt)),
    windfury: Boolean(play.windfury || match.windfury || /风怒/.test(txt)),
    charge: Boolean(play.charge || match.charge || /冲锋/.test(txt)),
    spellPower: play.spellPower != null ? play.spellPower : num(match.spellPower),
    text: play.text || txt,
    race: play.race || raceOf(match),
  };
}

/** 硬币类（含皮肤币 / 牌名兜底），用于保留幸运币候选判定。 */
function isCoinLike(c) {
  if (!c) return false;
  if (c.isCoin || c.isCoinCard) return true;
  if (c.cardId && isCoinCardId(c.cardId)) return true;
  const n = String(c.name || c.entityName || "").replace(/\s+/g, "");
  return n === "幸运币" || n === "硬币";
}

/**
 * 种族联动牌序：仅当同回合既有「在你使用一张 X 牌后获得增益」的触发随从，
 * 又有真实种族/类型匹配（race / CARDRACE）的触发源时，把触发器移到触发源之前。
 * 跨种族（如 BEAST 与 ELEMENTAL）绝不误判；无匹配源时保持原顺序。
 */
function orderRaceSynergyPlays(plays, cardTextIndex = null) {
  const list = Array.isArray(plays) ? plays.slice() : [];
  if (list.length < 2) return list;
  for (let i = 0; i < list.length; i++) {
    const spec = synergySpecOf(list[i], cardTextIndex);
    if (!spec) continue;
    let target = -1;
    for (let j = 0; j < i; j++) {
      if (list[j] && isSynergySource(list[j], spec.race)) {
        target = j;
        break;
      }
    }
    if (target >= 0) {
      const [trigger] = list.splice(i, 1);
      list.splice(target, 0, trigger);
    }
  }
  return list;
}

/** 可用费用>=5且敌方场面压力大（总场攻>=6或高血嘲讽墙），有可打线时禁选 hold 空过。 */
function isHighPressureNoHold(boardSnapshot, hasPlayableLine) {
  if (!hasPlayableLine || !boardSnapshot) return false;
  const avail = num(boardSnapshot.mana && boardSnapshot.mana.avail);
  if (avail < 5) return false;
  const oppMinions = (boardSnapshot.opp && Array.isArray(boardSnapshot.opp.minions)
    ? boardSnapshot.opp.minions
    : []
  ).filter((m) => m && (m.hp == null || num(m.hp) > 0));
  const oppAtk = oppMinions.reduce((sum, m) => sum + num(m.atk), 0);
  const bigTaunt = oppMinions.some((m) => m.taunt && num(m.hp, num(m.health)) >= 5);
  return oppAtk >= 6 || bigTaunt;
}

function toPlayObj(c, cardTextIndex) {
  const txt = cardTextOf(c, cardTextIndex);
  const t = String(c.type || (c.cardType === "MINION" ? "M" : c.cardType === "HERO" ? "H" : "S")).toUpperCase();
  return {
    name: c.name || c.entityName || "",
    cardId: c.cardId || "",
    entityId: String(c.id || c.entityId || ""),
    isTempMana: false,
    cost: num(c.cost, 99),
    type: t,
    atk: c.atk,
    hp: c.hp != null ? c.hp : c.health,
    taunt: Boolean(c.taunt || /嘲讽/.test(txt)),
    shield: Boolean(c.divineShield || /圣盾/.test(txt)),
    rush: Boolean(c.rush || /突袭/.test(txt)),
    windfury: Boolean(c.windfury || /风怒/.test(txt)),
    charge: Boolean(c.charge || /冲锋/.test(txt)),
    spellPower: num(c.spellPower),
    text: txt,
    race: raceOf(c),
  };
}

function lineSig(plays) {
  return (Array.isArray(plays) ? plays : []).map((p) => `${p.cardId || p.name}:${p.cost}`).sort().join("|");
}

function buildExtraSimCandidates(snap, existingPlays = [], { cardTextIndex = null } = {}) {
  if (!snap || !snap.me || !Array.isArray(snap.me.hand)) return [];
  const avail = num(snap.mana && snap.mana.avail);
  const hand = snap.me.hand.filter((c) => c && !isCoinLike(c) && c.cost != null && num(c.cost, 99) <= avail);
  if (!hand.length) return [];

  const hp = snap.me.heroPower || {};
  const zeeReady = hp.cardId === "JAIL_800hp2" && num(hp.scriptDataNum1) === ZEE_READY_PROGRESS;
  const oppCount = ((snap.opp && snap.opp.minions) || []).length;
  const usedSigs = new Set([lineSig(existingPlays)]);
  const extra = [];

  const addWithFillers = (id, anchor) => {
    const basePlay = toPlayObj(anchor, cardTextIndex);
    const chosen = [basePlay];
    let rem = avail - num(basePlay.cost);
    const fillers = hand
      .filter((c) => c !== anchor && num(c.cost, 99) > 0 && num(c.cost, 99) <= rem)
      .sort((a, b) => num(b.cost) - num(a.cost));
    for (const f of fillers) {
      const p = toPlayObj(f, cardTextIndex);
      if (num(p.cost) <= rem && !isSymmetricAoePlay(p, cardTextIndex)) {
        chosen.push(p);
        rem -= num(p.cost);
        if (chosen.length >= 3) break;
      }
    }
    const sig = lineSig(chosen);
    if (usedSigs.has(sig)) return;
    usedSigs.add(sig);
    extra.push({ id, label: basePlay.name || id, plays: chosen, attack: "trade" });
  };

  if (zeeReady) {
    const omenMinions = hand
      .filter((c) => isMinionType(c) && /战吼/.test(cardTextOf(c, cardTextIndex)) && /兆示/.test(cardTextOf(c, cardTextIndex)))
      .sort((a, b) => num(b.cost) - num(a.cost));
    if (omenMinions[0]) addWithFillers("zee-omen", omenMinions[0]);
  }

  const anchorCards = hand
    .filter((c) => {
      const txt = cardTextOf(c, cardTextIndex);
      const t = String(c.type || c.cardType || "").toUpperCase();
      const isHero = (t === "H" || t === "HERO") && oppCount >= 2;
      const isColossal = isMinionType(c) && /巨型\+/.test(txt);
      return isHero || isColossal;
    })
    .sort((a, b) => num(b.cost) - num(a.cost));
  if (anchorCards[0]) addWithFillers("anchor-power", anchorCards[0]);

  // 保留幸运币单下路线：手牌有币且当前路线要交币时，补「不交币单出一张」候选，
  // 让手牌资产估值（留币 + 留牌）能真正和交币铺场同台比较。
  const rawHand = Array.isArray(snap.me.hand) ? snap.me.hand : [];
  const hasCoin = rawHand.some(isCoinLike);
  const usedCoin = (Array.isArray(existingPlays) ? existingPlays : []).some(
    (p) => p && (p.isTempMana || isCoinLike(p) || /^(激活|伺机待发)$/.test(String(p.name || "")))
  );
  if (hasCoin && usedCoin) {
    const singles = hand
      .filter((c) => isMinionType(c) || /^S$/i.test(String(c.type || "")))
      .slice()
      .sort(
        (a, b) =>
          num(b.atk) * 2 + num(b.hp) - (num(a.atk) * 2 + num(a.hp)) || num(b.cost) - num(a.cost)
      );
    let added = 0;
    for (const c of singles) {
      const p = toPlayObj(c, cardTextIndex);
      if (isSymmetricAoePlay(p, cardTextIndex)) continue;
      const sig = lineSig([p]);
      if (usedSigs.has(sig)) continue;
      usedSigs.add(sig);
      extra.push({ id: "hold-coin", label: p.name || "保留幸运币", plays: [p], attack: "trade" });
      added += 1;
      if (added >= 2) break;
    }
  }

  return extra.slice(0, 2);
}

/** 高价值机制加分：兹伊5/5兆示战吼、巨型+、英雄牌清场。 */
function extraPlayValueBonus(plays, boardSnapshot, opts = {}) {
  const list = Array.isArray(plays) ? plays : [];
  if (!list.length || !boardSnapshot) return 0;
  const cardTextIndex = (opts && opts.cardTextIndex) || null;
  const me = boardSnapshot.me || {};
  const hp = me.heroPower || {};
  const oppCount = ((boardSnapshot.opp && boardSnapshot.opp.minions) || []).length;
  let bonus = 0;

  if (hp.cardId === "JAIL_800hp2" && num(hp.scriptDataNum1) === ZEE_READY_PROGRESS) {
    const firstMinion = list.find((p) => isMinionType(p));
    if (firstMinion && !isOppDrawBattlecry(firstMinion, cardTextIndex)) {
      const txt = cardTextOf(firstMinion, cardTextIndex);
      if (/战吼/.test(txt) && /兆示/.test(txt)) bonus += 55;
      else if (/战吼/.test(txt) && num(firstMinion.cost) >= 3) bonus += 15;
    }
  }

  for (const p of list) {
    if (!p) continue;
    const t = String(p.type || "").toUpperCase();
    const txt = cardTextOf(p, cardTextIndex);
    if ((t === "H" || t === "HERO") && oppCount >= 2) bonus += 35;
    if (isMinionType(p) && /巨型\+/.test(txt)) bonus += 25;
  }
  return bonus;
}

/** 路线动作摘要：最多 3 张不同牌名用 `+` 连接（如 `癫狂元素+雷霆动地`）。 */
function summarizeCandidatePlays(plays, fallback = "") {
  const names = [];
  for (const p of Array.isArray(plays) ? plays : []) {
    const n = String((p && (p.name || p.cardId)) || "").trim();
    if (n && !names.includes(n)) names.push(n);
    if (names.length >= 3) break;
  }
  const body = names.length ? names.join("+") : String(fallback || "").trim() || "空过";
  return body.length > 24 ? `${body.slice(0, 23)}…` : body;
}

/**
 * 给已打分的推演路线补充 `scoreDelta`（相对最优解，最优 0、次优负数）与简明动作摘要，
 * 去重后取 Top-K。返回新数组，不改 `simResult` 原结构（旧调用方零影响）。
 * D99：传入 snapshot 时叠加 `evaluateCandidateHorizon` 的 horizonDelta（反打/亡语/复生/防清场）
 * 再排序并计算分差，使候选顺序与 `【候选分差】` 同步体现跨回合风险。
 */
function annotateSimCandidates(simResult, { limit = 3, snapshot = null, context = null } = {}) {
  if (!simResult) return [];
  const src = Array.isArray(simResult.lines) && simResult.lines.length
    ? simResult.lines
    : simResult.bestLine
      ? [{ ...simResult.bestLine, score: simResult.score }]
      : [];
  const rawScored = src
    .filter((l) => l && Number.isFinite(Number(l.score)))
    .map((l) => {
      const base = Number(l.score);
      let horizon = null;
      if (snapshot) {
        try {
          horizon = evaluateCandidateHorizon(snapshot, l, context || {});
        } catch {
          horizon = null;
        }
      }
      const hd = horizon && Number.isFinite(Number(horizon.horizonDelta)) ? Number(horizon.horizonDelta) : 0;
      return {
        ...l,
        baseScore: base,
        score: base + hd,
        horizonDelta: hd,
        horizonRisk: (horizon && horizon.riskTag) || "",
      };
    });
  const scored = context && context.burnClock ? applyBurnClockAdjustments(rawScored, snapshot, context.burnClock) : rawScored;
  scored.sort((a, b) => b.score - a.score);
  if (!scored.length) return [];
  const best = scored[0].score;
  const seen = new Set();
  const out = [];
  const cap = Math.max(1, Number(limit) || 3);
  for (const l of scored) {
    const plays = Array.isArray(l.plays) ? l.plays : [];
    const sig = plays.length
      ? plays
          .map((p) => `${(p && (p.cardId || p.name)) || ""}:${Number(p && p.cost) || 0}`)
          .sort()
          .join("|")
      : `label:${l.label || l.id || ""}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    const delta = Math.round(l.score - best);
    const baseSummary = summarizeCandidatePlays(plays, l.label || "");
    out.push({
      id: l.id || `L${out.length + 1}`,
      label: l.label || "",
      attack: l.attack || "trade",
      score: Math.round(l.score),
      scoreDelta: delta === 0 ? 0 : delta,
      horizonDelta: l.horizonDelta || 0,
      horizonRisk: l.horizonRisk || "",
      burnDelta: l.burnDelta || 0,
      burnTag: l.burnTag || "",
      summary: l.horizonRisk ? `${baseSummary}·${l.horizonRisk}` : baseSummary,
    });
    if (out.length >= cap) break;
  }
  return out;
}

module.exports = {
  enrichPlayFromHand,
  isCoinLike,
  orderRaceSynergyPlays,
  isHighPressureNoHold,
  buildExtraSimCandidates,
  extraPlayValueBonus,
  summarizeCandidatePlays,
  annotateSimCandidates,
};
