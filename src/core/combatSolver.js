"use strict";

/**
 * D63：纯本地战斗硬算（零 Electron、零网络）。
 *
 * 斩杀口径不另起炉灶：`detectLethal` 优先吃 `boardSnapshot.tactical` 里已有的真值；
 * 没有时才把快照还原成 raw board 交给 `tacticalEngine.evaluateBoard`（它复用 lethalSolver
 * 的伤害表、法强、英雄技能与有界过墙搜索）。这样 7B 收到的是「已经算过」的结论，
 * 而不是让它自己加身材。
 */
const { evaluateBoard } = require("./tacticalEngine");
const { getRemainingAttacks, unitDisplayName } = require("./boardSnapshot");
const { detectHandSpellPowerLethal } = require("./handSpellPowerLethal");
const { suggestCoordinatedTrades } = require("./multiUnitTradeSolver");

const MAX_LETHAL_SUMMARY_CHARS = 45;
const MAX_TRADE_SUMMARY_CHARS = 55;
const MAX_TRADES = 2;

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clip(text, max) {
  const s = String(text || "").trim();
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1)}…`;
}

function effectiveHp(unit) {
  if (!unit) return 0;
  if (unit.hp != null) return Math.max(0, num(unit.hp));
  return Math.max(0, num(unit.health) - num(unit.damage));
}

function isRawBoard(state) {
  return Boolean(
    state &&
      (Array.isArray(state.friendlyMinions) ||
        Array.isArray(state.friendlyHand) ||
        state.availableMana != null)
  );
}

/** 快照里的 `rem/canHitFace` 是算好的，还原成 raw 时不能让 windfury/rush 再放大。 */
function snapshotMinionToRaw(m, includeRem) {
  const hp = effectiveHp(m);
  const atk = num(m.atk);
  const rem = includeRem ? Math.max(0, num(m.rem, atk > 0 ? 1 : 0)) : 0;
  const wind =
    m.megaWindfury || num(m.windfury) >= 3 ? 4 : num(m.windfury) >= 1 ? 2 : 1;
  return {
    id: m.id,
    cardId: m.cardId,
    name: unitDisplayName(m),
    atk,
    health: hp,
    damage: 0,
    divineShield: Boolean(m.shield || m.divineShield),
    taunt: Boolean(m.taunt),
    poisonous: Boolean(m.poisonous),
    reborn: Boolean(m.reborn),
    frozen: Boolean(m.frozen),
    dormant: Boolean(m.dormant),
    cantAttack: Boolean(m.cantAttack),
    windfury: wind > 1 ? wind : 0,
    charge: Boolean(m.charge),
    rush: Boolean(m.rush),
    justPlayed: rem > 0 && Boolean(m.charge || m.rush),
    cantAttackHeroes: rem > 0 && m.canHitFace === false && !m.rush,
    numAttacksThisTurn: rem <= 0 ? 4 : 0,
    exhausted: rem <= 0,
  };
}

function snapshotToRaw(snap) {
  const me = snap.me || {};
  const opp = snap.opp || {};
  const minions = Array.isArray(me.minions) ? me.minions : [];
  const locations = Array.isArray(me.locations) ? me.locations : [];
  const heroRem = Math.max(
    0,
    num(me.heroRem != null ? me.heroRem : me.canHeroAttack === true ? 1 : 0)
  );
  return {
    active: snap.active !== false,
    isMyTurn: snap.isMyTurn !== false,
    availableMana: num(snap.mana && snap.mana.avail),
    resources: num(snap.mana && snap.mana.max),
    spellPower: num(me.spellPower != null ? me.spellPower : snap.spellPower),
    friendlyHand: (Array.isArray(me.hand) ? me.hand : []).map((c) => ({
      cardId: c.cardId,
      entityName: c.name || c.entityName,
      cost: c.cost,
      lastKnownCost: c.lastKnownCost,
    })),
    friendlyMinions: minions.map((m) => snapshotMinionToRaw(m, true)),
    friendlyLocations: locations.map((l) => ({ cardId: l.cardId, exhausted: !l.ready })),
    friendlyHero: {
      id: me.id || "hero",
      health: Math.max(1, num(me.hp, 30)),
      damage: 0,
      armor: num(me.armor),
      atk: num(me.atk),
      exhausted: heroRem <= 0,
      numAttacksThisTurn: heroRem <= 0 ? 4 : 0,
      frozen: Boolean(me.frozen),
      dormant: Boolean(me.dormant),
      cantAttack: Boolean(me.cantAttack),
      cantAttackHeroes: me.canHitFace === false,
    },
    friendlyHeroPower: me.heroPower
      ? {
          cardId: me.heroPower.cardId,
          name: me.heroPower.name,
          cost: me.heroPower.cost,
          exhausted: !me.heroPower.ready,
        }
      : null,
    opponentHero: {
      health: Math.max(0, num(opp.hp, 30)),
      damage: 0,
      armor: num(opp.armor),
      immune: Boolean(opp.immune),
    },
    opponentMinions: (Array.isArray(opp.minions) ? opp.minions : []).map((m) =>
      snapshotMinionToRaw(m, false)
    ),
  };
}

/**
 * 原逻辑未判必杀时的手牌法强兜底；命中返回可直接给 aiCoach 的必杀结果。
 */
function handFallback(state) {
  const r = detectHandSpellPowerLethal(state);
  if (!r || !r.hasLethal) return null;
  return {
    isLethal: true,
    summary: r.summary,
    steps: r.steps,
    source: "hand_spellpower",
    maxDamage: r.totalDamage,
    oppEffectiveHp: r.enemyEhp,
  };
}

/**
 * 必杀线检测。返回 `{ isLethal, summary, maxDamage, oppEffectiveHp }`。
 * 差 1 血判否：tactical 真值是 `>=`，本地兜底也只在真构造出斩杀线时才给 true。
 */
function detectLethal(state, { tactical = null, cardIdIndex = null } = {}) {
  const snap = state || {};
  const tac = tactical || snap.tactical || null;
  let maxDamage = 0;
  let oppEffectiveHp = 0;
  let steps = [];

  if (tac && typeof tac.hasLethal === "boolean") {
    maxDamage = num(tac.maxTotalDamage);
    oppEffectiveHp = num(tac.oppEffectiveHp);
    if (!tac.hasLethal) {
      return handFallback(state) || { isLethal: false, summary: "", maxDamage, oppEffectiveHp };
    }
    steps = Array.isArray(tac.lethalSteps) ? tac.lethalSteps : [];
    if (!steps.length && tac.playSuggestion && tac.playSuggestion.summary) {
      steps = [tac.playSuggestion.summary];
    }
  } else {
    const raw = isRawBoard(snap) ? snap : snapshotToRaw(snap);
    let ev = null;
    try {
      ev = evaluateBoard(raw, { cardIdIndex });
    } catch {
      return handFallback(state) || { isLethal: false, summary: "", maxDamage: 0, oppEffectiveHp: 0 };
    }
    maxDamage = num(ev && ev.maxTotalDamage);
    oppEffectiveHp = num(ev && ev.oppEffectiveHp);
    if (!ev || !ev.hasLethal || oppEffectiveHp <= 0) {
      return handFallback(state) || { isLethal: false, summary: "", maxDamage, oppEffectiveHp };
    }
    steps = Array.isArray(ev.lethalSteps) ? ev.lethalSteps : [];
  }

  const detail = steps.length
    ? steps.slice(0, 2).join("；")
    : `场攻+直伤 ${maxDamage}≥${oppEffectiveHp}血`;
  return {
    isLethal: true,
    summary: clip(`本回合可斩杀：${detail}`, MAX_LETHAL_SUMMARY_CHARS),
    maxDamage,
    oppEffectiveHp: oppEffectiveHp,
  };
}

function combatUnit(u, { includeRem = false, snap = false } = {}) {
  if (!u) return null;
  const atk = num(u.atk);
  const hp = effectiveHp(u);
  const rem = snap ? Math.max(0, num(u.rem, atk > 0 ? 1 : 0)) : includeRem ? getRemainingAttacks(u).attacks : 0;
  return {
    id: u.id,
    name: unitDisplayName(u),
    atk,
    hp,
    rem,
    shield: Boolean(snap ? u.shield || u.divineShield : u.divineShield),
    taunt: Boolean(u.taunt),
    poisonous: Boolean(u.poisonous),
    reborn: Boolean(u.reborn),
    cantAttack: Boolean(u.cantAttack || u.frozen || u.dormant),
    canHitMinion: Boolean(includeRem ? rem > 0 && !u.cantAttack && !u.frozen && !u.dormant : true),
  };
}

function combatView(state) {
  if (!state) return { friends: [], enemies: [] };
  const snap = !isRawBoard(state);
  const me = snap ? state.me || {} : null;
  const opp = snap ? state.opp || {} : null;
  const friends = (snap ? me.minions : state.friendlyMinions) || [];
  const enemies = (snap ? opp.minions : state.opponentMinions) || [];
  return {
    friends: friends
      .map((u) => combatUnit(u, { includeRem: !snap, snap }))
      .filter((u) => u.atk > 0 && u.rem > 0 && u.canHitMinion),
    enemies: enemies
      .map((u) => combatUnit(u, { snap }))
      .filter((u) => u.hp > 0),
  };
}

function evaluateTrade(attacker, target) {
  const targetHp = target.hp + (target.reborn ? 1 : 0);
  const shieldBreak = Boolean(target.shield);
  const kills = !shieldBreak && (attacker.poisonous || attacker.atk >= targetHp);
  if (!kills && !shieldBreak) return null;

  // 圣盾只挡伤害，不挡反击；攻方仍会吃到目标攻击力。
  const attackerDies =
    num(target.atk) > 0 &&
    !attacker.shield &&
    (target.poisonous || num(target.atk) >= attacker.hp);
  if (attackerDies && !kills) return null; // 白送且换不掉，一律不推荐

  const threat =
    num(target.atk) * 1.5 +
    (target.taunt ? 3 : 0) +
    (target.shield ? 2 : 0) +
    Math.min(target.hp, 8) * 0.4;
  const loss = attackerDies
    ? num(attacker.atk) * 1.2 + Math.min(attacker.hp, 8) * 0.4
    : 0;
  const score = kills
    ? threat - loss + (attackerDies ? 0 : 2.5)
    : 1.5 + num(target.atk) * 0.5 - (attacker.shield ? 0 : 0.5);
  if (score <= 0) return null;

  const who = `${attacker.atk}/${attacker.hp}`;
  const whom = `${target.atk}/${target.hp}${target.taunt ? "嘲讽" : ""}`;
  const text = kills
    ? `${who} ${attacker.poisonous ? "剧毒吃掉" : "吃掉"}敌方 ${whom}`
    : `${who} 破 ${whom} 圣盾`;
  return { score, text };
}

/**
 * 最优随从交换。只给本地能证明赚的 1~2 条；无优势交换返回 ""。
 * 已斩杀时不给交换建议，免得 Prompt 把模型带去多余解场。
 */
function suggestBestTrades(state, { lethal = null, tactical = null } = {}) {
  const kill = lethal || detectLethal(state, { tactical });
  if (kill.isLethal) return "";

  const view = combatView(state);
  if (!view.enemies.length || !view.friends.length) return "";

  const candidates = [];
  for (const friend of view.friends) {
    for (const enemy of view.enemies) {
      const trade = evaluateTrade(friend, enemy);
      if (trade) candidates.push({ ...trade, friend, enemy });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const usedFriends = new Set();
  const lines = [];
  for (const c of candidates) {
    const fKey = c.friend.id != null ? `id:${c.friend.id}` : `pos:${c.friend.name}:${c.friend.atk}/${c.friend.hp}`;
    if (usedFriends.has(fKey)) continue;
    usedFriends.add(fKey);
    lines.push(c.text);
    if (lines.length >= MAX_TRADES) break;
  }
  // 多单位协同解场 / 破盾+AOE：单条交换解不掉时补位，去重且控制总条数。
  let coordinated = [];
  try {
    coordinated = suggestCoordinatedTrades(state) || [];
  } catch (_) {
    coordinated = [];
  }
  const seen = new Set(lines);
  for (const text of coordinated) {
    if (!text || seen.has(text)) continue;
    seen.add(text);
    lines.push(text);
    if (lines.length >= MAX_TRADES + 1) break;
  }
  return lines.length ? clip(lines.join("；"), MAX_TRADE_SUMMARY_CHARS) : "";
}

module.exports = {
  detectLethal,
  suggestBestTrades,
  MAX_LETHAL_SUMMARY_CHARS,
  MAX_TRADE_SUMMARY_CHARS,
};
