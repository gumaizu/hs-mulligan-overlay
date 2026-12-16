"use strict";
const { stripCorePrefix, extractSpellDamage, extractDirectSpellDamage, isFissionCopyCard } = require("./cardNormalize");
const { resolveHeroPowerAction, solveTauntClear, optimizeSpendableDamage } = require("./lethalSolver");
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const hpOf = (m) => (m && m.hp != null ? num(m.hp) : num(m && m.health) - num(m && m.damage));
const alive = (m) => Boolean(m && !m.dormant && hpOf(m) > 0);
const minionsOf = (me) => (Array.isArray(me.minions) && me.minions.length ? me.minions : Array.isArray(me.board) ? me.board : []);
const isSpell = (c) => { const t = String((c && c.type) || "").toUpperCase(); return !t || /^(S|SPELL)$/.test(t); };
const FW = 3, FC = 30, NF = -18, LB = 40, PG = -16;
function boardFaceDamage(me, mine, foes) {
  const atk = [];
  for (const m of mine) {
    if (num(m.atk) <= 0 || m.frozen || m.cantAttack || m.exhausted || m.canAttack === false || m.canHitFace === false || (m.rush && m.canHitFace !== true)) continue;
    const rem = m.rem != null ? num(m.rem) : 1;
    if (rem > 0) atk.push({ atk: num(m.atk), rem, canHitFace: true });
  }
  const w = me.weapon, heroAtk = Math.max(num(me.atk), w && num(w.durability) > 0 ? num(w.atk) : 0);
  if (num(me.rem) > 0 && heroAtk > 0 && me.canAttack !== false && !me.frozen && !me.dormant && !me.cantAttack && !me.cantAttackHeroes && !me.exhausted) {
    atk.push({ atk: heroAtk, rem: num(me.rem), canHitFace: true, isHero: true });
  }
  const taunts = foes.filter((m) => m.taunt && !m.stealth).map((m) => ({ atk: num(m.atk), hp: hpOf(m), shield: Boolean(m.divineShield || m.shield), poisonous: Boolean(m.poisonous), reborn: Boolean(m.reborn) }));
  if (!taunts.length) return atk.reduce((s, a) => s + a.atk * a.rem, 0);
  const cl = solveTauntClear(atk, taunts);
  return cl.cleared ? cl.faceDamage || 0 : 0;
}
function analyzeHand(me, idx, foeHas) {
  const spells = [], spMinions = [];
  const hand = Array.isArray(me.hand) ? me.hand : [];
  const copyBases = new Set();
  for (const c of hand) if (c && isFissionCopyCard(c, idx)) copyBases.add(stripCorePrefix(String(c.cardId || "").replace(/t\d*$/i, "")));
  const room = Math.max(0, 11 - hand.length);
  let burnBase = 0, spSum = 0, burnCount = 0;
  for (const c of hand) {
    if (!c || c.cantPlay || c.quest || c.isCoin) continue;
    const name = String(c.name || c.entityName || c.cardId || "");
    if (/幸运币|硬币/.test(name)) continue;
    const sp = extractSpellDamage(c, idx);
    if (sp > 0 && !/^(S|SPELL)$/.test(String(c.type || "").toUpperCase())) { spMinions.push({ cost: Math.max(0, num(c.cost, 99)), sp }); spSum += sp; }
    if (!isSpell(c)) continue;
    const dd = extractDirectSpellDamage(c, idx);
    if (!(dd.damage > 0) || !dd.canFace || (dd.randomSplit && foeHas)) continue;
    const ready = c.prepareReady === true || c.ready === true || c.prepared === true || /已经就绪/.test(String(c.text || ""));
    const dmg = dd.damage + (dd.bonusDamage > 0 && ready ? dd.bonusDamage : 0);
    spells.push({ cost: Math.max(0, num(c.cost, 99)), base: dmg });
    burnBase += dmg; burnCount++;
    if (dd.fission && !dd.fissionCopy && Array.isArray(dd.fissionCopyDamages) && room > 0 && !copyBases.has(stripCorePrefix(String(c.cardId || "")))) {
      const sc = Math.max(0, dd.splitCost != null ? num(dd.splitCost, num(c.cost, 99)) : num(c.cost, 99));
      for (const part of dd.fissionCopyDamages.filter((x) => x > 0).slice(0, room)) spells.push({ cost: sc, base: part });
    }
  }
  return { burnCount, burnBase, spSum, spells, spMinions };
}
function heroPowerOf(me) {
  const hp = me.heroPower;
  if (!hp || hp.passive || hp.cantPlay) return null;
  const act = resolveHeroPowerAction({ ...hp, exhausted: false }, { atk: num(me.atk) }, null);
  if (!act || act.kind === "hero_buff" || act.kind === "dagger_mastery") return null;
  const damage = num(act.damage);
  return damage > 0 ? { cost: Math.max(0, num(act.cost, 2)), damage, ready: hp.ready !== false } : null;
}
function bestHandDamage(hand, boardSp, mana, slots, hpInfo, hpUses) {
  let best = 0;
  const mins = hand.spMinions, max = Math.min(mins.length, 4);
  for (let mask = 0; mask < (1 << max); mask++) {
    let cost = 0, sp = 0, cnt = 0;
    for (let i = 0; i < max; i++) if (mask & (1 << i)) { cost += mins[i].cost; sp += mins[i].sp; cnt++; }
    if (cost > mana || cnt > slots) continue;
    const power = boardSp + sp;
    const acts = hand.spells.map((x) => ({ kind: "spell", cost: x.cost, damage: x.base + power, needsBoardSlot: false }));
    if (hpInfo) for (let i = 0; i < hpUses; i++) acts.push({ kind: "spell", cost: hpInfo.cost, damage: hpInfo.damage, needsBoardSlot: false });
    const opt = optimizeSpendableDamage(acts, { manaBudget: Math.max(0, mana - cost), freeBoardSlots: Math.max(0, slots - cnt), heroFaceSwings: 0 });
    if (opt.damage > best) best = opt.damage;
  }
  return best;
}
function evaluateBurnClock(snapshot, context = {}) {
  const ctx = context && typeof context === "object" ? context : {};
  const s = snapshot || {}, me = s.me || s.self || {}, opp = s.opp || s.enemy || {};
  const idx = ctx.cardTextIndex || null;
  const mine = minionsOf(me).filter(alive);
  const foes = (Array.isArray(opp.minions) ? opp.minions : []).filter(alive);
  const eHp = Math.max(0, num(opp.hp)) + Math.max(0, num(opp.armor));
  const sHp = Math.max(0, num(me.hp)) + Math.max(0, num(me.armor));
  const oAtk = foes.reduce((sum, m) => sum + Math.max(0, num(m.atk)), 0) + (opp.weapon && num(opp.weapon.durability, 1) > 0 ? Math.max(0, num(opp.weapon.atk)) : 0);
  const ttd = oAtk <= 0 ? 99 : Math.ceil(sHp / oAtk);
  const avail = Math.max(0, num(s.mana && s.mana.avail));
  const nm = Math.min(10, Math.max(0, num(s.mana && s.mana.max, avail)) + 1);

  let minionSp = 0;
  for (const m of mine) minionSp += extractSpellDamage(m, idx);
  const snapSp = Math.max(num(me.spellPower), num(me.spellDamage), num(s.self && s.self.spellDamage));
  const bsp = Math.max(0, snapSp, minionSp);
  const hand = analyzeHand(me, idx, foes.length > 0);
  const bf = boardFaceDamage(me, mine, foes);
  const slots = Math.max(0, 7 - (mine.length + ((me.locations || []).length)));
  const hp = heroPowerOf(me);
  const rdy = hp && hp.ready && avail >= hp.cost ? 1 : 0;
  const thisTurnMaxFace = bf + bestHandDamage(hand, bsp, avail, slots, hp, rdy);
  const hpUses = hp ? rdy + (nm >= hp.cost ? 1 : 0) : 0;
  const twoTurnTotalDamage = bf + bestHandDamage(hand, bsp, avail + nm, slots, hp, hpUses);

  const lethalNow = Boolean(ctx.lethal && (ctx.lethal.canLethal || ctx.lethal.lethal === true));
  const hasBurn = hand.burnBase >= 6 || hand.burnCount >= 2;
  const active = Boolean(s.active && s.isMyTurn !== false && eHp > 0 && !lethalNow && ttd >= 2 && hasBurn && twoTurnTotalDamage >= eHp);
  const arche = String((ctx.myDeck && ctx.myDeck.archetypeName) || ctx.myDeckName || ctx.archetypeName || "");
  const protectMode = Boolean(s.active && s.isMyTurn !== false && !lethalNow && ttd >= 3 && (/直伤|法师/.test(arche) || hand.burnCount >= 2));
  let reason = "";
  if (!active) {
    if (lethalNow) reason = "本回合已可斩杀";
    else if (ttd < 2) reason = "下回合会被场攻击杀";
    else if (!hasBurn) reason = "手牌直伤不足";
    else if (twoTurnTotalDamage < eHp) reason = "两回合伤害不够";
    else reason = "未激活";
  }
  const out = {
    active, mode: active ? "FACE_RACE" : "NONE",
    enemyEffectiveHp: eHp, selfEffectiveHp: sHp, oppBoardAttack: oAtk, turnsToDie: ttd, thisTurnMaxFace, twoTurnTotalDamage,
    burnHandCount: hand.burnCount, burnHandBase: hand.burnBase,
    boardSpellPower: bsp, handSpellPower: hand.spSum, heroPowerDamage: hp ? hp.damage : 0,
    protectMode, reason,
    summary: active ? `两回合可打${twoTurnTotalDamage}/敌${eHp}，${ttd}回合后阵亡` : reason,
  };
  Object.defineProperty(out, "_cardTextIndex", { value: idx, enumerable: false });
  return out;
}
function candidateFace(cand, bc) {
  if (!cand) return 0;
  if (Number.isFinite(Number(cand.faceDmg))) return Math.max(0, Number(cand.faceDmg));
  if (cand.metrics && Number.isFinite(Number(cand.metrics.faceDmg))) return Math.max(0, Number(cand.metrics.faceDmg));
  if (cand.metrics && Number.isFinite(Number(cand.metrics.oppHp))) return Math.max(0, num(bc.enemyEffectiveHp) - num(cand.metrics.oppHp));
  let dmg = 0;
  const idx = bc._cardTextIndex || null;
  for (const p of Array.isArray(cand.plays) ? cand.plays : []) {
    const dd = extractDirectSpellDamage(p, idx);
    if (dd.damage > 0 && dd.canFace) dmg += dd.damage + num(bc.handSpellPower) + num(bc.boardSpellPower);
    const atk = num(p && p.atk);
    if (p && (p.charge || /冲锋/.test(String(p.text || ""))) && atk > 0) dmg += atk;
  }
  return dmg;
}
function applyBurnClockAdjustments(candidates, snapshot, burnClock) {
  const list = Array.isArray(candidates) ? candidates : [];
  const bc = burnClock || evaluateBurnClock(snapshot, {});
  if (!bc || (!bc.active && !bc.protectMode)) return list.map((c) => ({ ...c, burnDelta: 0, burnTag: "" }));
  const opp = (snapshot && (snapshot.opp || snapshot.enemy)) || {};
  const lowThreat = (Array.isArray(opp.minions) ? opp.minions : []).some((m) => alive(m) && !m.taunt && num(m.atk) <= 3);
  const idx = bc._cardTextIndex || null;
  return list.map((c) => {
    const face = candidateFace(c, bc);
    const lethal = Boolean(c && c.metrics && c.metrics.lethal);
    let delta = 0, tag = "";
    if (!bc.active) {
      const waste = lowThreat && face <= 0 && !lethal && (Array.isArray(c && c.plays) ? c.plays : []).some((p) => {
        const dd = extractDirectSpellDamage(p, idx);
        return isSpell(p) && dd.damage > 0 && dd.canFace;
      });
      if (waste) { delta = PG; tag = "直伤护脸"; }
    } else {
      delta = lethal ? LB : Math.min(FC, Math.round(face * FW));
      if (!lethal && face <= 0) delta = NF;
      tag = delta > 0 ? "抢脸时钟" : delta < 0 ? "拖节奏" : "";
    }
    return { ...c, score: num(c && c.score) + delta, burnDelta: delta, burnTag: tag };
  }).sort((a, b) => num(b.score) - num(a.score));
}
module.exports = { evaluateBurnClock, applyBurnClockAdjustments };
