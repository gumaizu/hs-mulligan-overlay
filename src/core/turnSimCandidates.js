"use strict";

/** 推演候选扩展与高价值规则加成（从 turnSimulator.js 拆出，纯 Node）。 */

const { getCardEffectText } = require("./cardTextIndex");
const { ZEE_READY_PROGRESS } = require("./heroPowerBrief");
const { isOppDrawBattlecry, isSymmetricAoePlay } = require("./turnOrderRules");
const { isCoinCard: isCoinLike } = require("./constants");
const { raceOf, synergySpecOf, isSynergySource } = require("./turnSettle");
const { evaluateCandidateHorizon } = require("./oppClapbackEvaluator");
const { applyBurnClockAdjustments } = require("./burnClockEvaluator");
const { extractDirectSpellDamage, extractSpellDamage } = require("./cardNormalize");
const { filterGuardedPlays, lineGuardPenalty } = require("./spellTargetGuards");
const { scoreCardEffects } = require("./turnScoring");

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
  const matchType =
    match.type ||
    (match.cardType === "MINION"
      ? "M"
      : match.cardType === "SPELL"
        ? "S"
        : match.cardType === "LOCATION"
          ? "L"
          : match.cardType === "WEAPON"
            ? "W"
            : "");
  return {
    ...play,
    type: play.type || matchType,
    cost: play.cost != null ? play.cost : match.cost,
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

/** 种族联动：把「使用 X 牌后触发」随从移到匹配的触发源之前。 */
function orderRaceSynergyPlays(plays, cardTextIndex = null) {
  const ctx = plays && plays._orderCtx ? plays._orderCtx : null;
  const list = Array.isArray(plays) ? plays.slice() : [];
  if (list.length >= 2) {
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
  }
  const out = filterGuardedPlays(list, ctx && ctx.snap, cardTextIndex);
  if (ctx) attachAoeInfo(out, ctx);
  return out;
}

/** AOE 清场/随机顺序盘面元数据，挂到 play._aoeOrder 供评分与兜底步骤复用。 */
function attachAoeInfo(list, ctx) {
  const snap = ctx && ctx.snap, idx = (ctx && ctx.cardTextIndex) || null;
  if (!snap || !list.length) return;
  const me = snap.me || {}, opp = snap.opp || {};
  const hpOf = (m) => num(m && (m.hp != null ? m.hp : num(m.health) - num(m.damage)));
  const fieldSp = (Array.isArray(me.minions) ? me.minions : []).reduce(
    (s, m) => s + (hpOf(m) > 0 ? num(m.sp != null ? m.sp : m.spellPower) : 0), 0);
  let sp = num(me.spellPower) + fieldSp, hasAoe = false, hasRand = false, aoeIndex = -1, randIndex = -1;
  const foes = (Array.isArray(opp.minions) ? opp.minions : []).filter((m) => hpOf(m) > 0).map((m) => ({
    id: String(m.id != null ? m.id : m.entityId != null ? m.entityId : ""),
    name: String(m.name || m.entityName || m.cardId || "").trim(),
    hp: hpOf(m), shield: Boolean(m.shield || m.divineShield), taunt: Boolean(m.taunt),
  }));
  list.forEach((p, k) => {
    if (!p) return;
    if (isMinionType(p) && (num(p.spellPower) > 0 || /法术伤害\s*[+＋]\s*\d+/.test(cardTextOf(p, idx)))) {
      sp += num(p.spellPower) || extractSpellDamage(p, idx);
      return;
    }
    const dd = extractDirectSpellDamage(p, idx);
    if (dd.isRandomSplitDamage) { hasRand = true; if (randIndex < 0) randIndex = k; }
    if (!dd.isAoeDamage) return;
    hasAoe = true;
    if (aoeIndex < 0) aoeIndex = k;
    const dmg = (num(dd.aoeDamage) || num(dd.baseDamage)) + sp;
    if (dmg <= 0) return;
    for (const f of foes) {
      if (f.hp <= 0) continue;
      if (f.shield) { f.shield = false; continue; }
      f.hp -= dmg;
    }
  });
  const dead = foes.filter((f) => f.hp <= 0);
  const taunts = foes.filter((f) => f.hp > 0 && f.taunt);
  const info = {
    cleared: dead.map((f) => f.name).filter(Boolean),
    clearedIds: dead.map((f) => f.id).filter(Boolean),
    remainingTaunts: taunts.length,
    tauntNames: taunts.map((f) => f.name),
    hasAoe, hasRand, aoeIndex, randIndex,
  };
  for (const p of list) if (p && typeof p === "object") Object.defineProperty(p, "_aoeOrder", { value: info, configurable: true, writable: true });
}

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

  // 保留幸运币单下路线。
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

  // 确定性 AOE 必须早于随机分配：旧序重罚，正确序加分并奖励清场后释放打脸。
  const ddOf = (p) => extractDirectSpellDamage(p, cardTextIndex);
  const aoeIdx = list.findIndex((p) => ddOf(p).isAoeDamage);
  const randIdx = list.findIndex((p) => ddOf(p).isRandomSplitDamage);
  if (aoeIdx >= 0 && randIdx >= 0) bonus += randIdx < aoeIdx ? -80 : 18;
  const info = list.map((p) => p && p._aoeOrder).find(Boolean) || null;
  if (aoeIdx >= 0 && info && info.remainingTaunts === 0 && info.cleared.length) {
    const freed = (Array.isArray(me.minions) ? me.minions : []).reduce((s, m) => {
      if (!m || num(m.atk) <= 0 || m.canHitFace === false) return s;
      return s + num(m.atk) * Math.max(0, m.rem != null ? num(m.rem) : 1);
    }, 0);
    if (freed > 0) bonus += Math.min(36, freed * 4);
  }
  return bonus + lineGuardPenalty(list, boardSnapshot, opts) + scoreCardEffects(list, boardSnapshot, opts);
}

/** 路线动作摘要：最多 3 张不同牌名用 `+` 连接。 */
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

/** 补充 scoreDelta/摘要，去重取 Top-K；传入 snapshot 时叠加 horizonDelta 与 burnClock。 */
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
  orderRaceSynergyPlays,
  isHighPressureNoHold,
  buildExtraSimCandidates,
  extraPlayValueBonus,
  annotateSimCandidates,
};
