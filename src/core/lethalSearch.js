"use strict";

// 有界 DFS 过墙斩杀搜索（D42）。
//
// 现有 `lethalSolver.solveTauntClear` 是「先把墙全清掉 → 再算手里能补多少伤」，
// 两段式，顺序固定。真实对局里更省资源的是交错：先贴 Buff 再撞、先下法强再放法术、
// 先跳费再解墙，甚至「用直伤补掉最后 1 血嘲讽，随从全打脸」。
//
// 本模块把「攻击」与「花法力」放进同一棵搜索树，用上界剪枝 + 节点/时间双预算兜底：
//   MAX_NODES = 3000 / MAX_MS = 15ms —— 每 100ms 一次推送里最多吃掉 15% CPU，
//   且只有「上界已经够斩杀」的局面才会真的展开（远未到时根节点就剪掉了）。
//
// 判定原则：**只有真的构造出一条能赢的线才返回 found**。
// 宁可漏报（旧的两段式结果还在），也不能报一个打不出来的斩杀。

const { getCardMetaName, getRemainingAttacks } = require("./boardSnapshot");
const { buildActions } = require("./lethalActions");
const { findRightmostMinion, pickHeraldMinionTarget, formatHeraldStep } = require("./heraldCombat");

const MAX_NODES = 3000;
const MAX_MS = 15;

function toNum(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function effHp(hero) {
  if (!hero) return 0;
  return Math.max(0, toNum(hero.health) - toNum(hero.damage) + toNum(hero.armor));
}

function buildContext(boardState, cardIdIndex, cardTextIndex = null) {
  const bs = boardState || {};
  const spellPower = Math.max(0, toNum(bs.spellPower));
  const rightMinion = findRightmostMinion(bs.friendlyMinions, bs.friendlyLocations);

  const attackers = [];
  for (const m of bs.friendlyMinions || []) {
    const cap = getRemainingAttacks(m, { isHero: false });
    if (cap.attacks <= 0) continue;
    const hp = Math.max(1, toNum(m.health) - toNum(m.damage));
    attackers.push({
      id: `m${m.id}`,
      name: getCardMetaName(m, cardIdIndex) || `${toNum(m.atk)}/${hp}随从`,
      atk: toNum(m.atk),
      hp,
      shield: Boolean(m.divineShield),
      poisonous: Boolean(m.poisonous),
      rem: cap.attacks,
      canHitFace: cap.canHitFace,
      isRightmost: Boolean(rightMinion && m.id === rightMinion.id),
    });
  }
  const hero = bs.friendlyHero;
  if (hero) {
    const cap = getRemainingAttacks(hero, { isHero: true });
    if (cap.attacks > 0 && toNum(hero.atk) > 0) {
      attackers.push({
        id: "hero",
        name: "我方英雄",
        atk: toNum(hero.atk),
        hp: Math.max(1, toNum(hero.health, 30) - toNum(hero.damage)),
        shield: Boolean(hero.immune),
        poisonous: Boolean(hero.poisonous || (bs.friendlyWeapon && bs.friendlyWeapon.poisonous)),
        rem: cap.attacks,
        canHitFace: cap.canHitFace,
        isHero: true,
      });
    }
  }

  const taunts = [];
  for (const om of bs.opponentMinions || []) {
    if (!om || !om.taunt || om.stealth || om.immune || om.dormant) continue;
    const hp = toNum(om.health) - toNum(om.damage);
    if (hp <= 0) continue;
    taunts.push({
      id: `t${om.id}`,
      name: getCardMetaName(om, cardIdIndex) || `${toNum(om.atk)}/${hp}嘲讽`,
      atk: toNum(om.atk),
      hp,
      shield: Boolean(om.divineShield),
      poisonous: Boolean(om.poisonous),
      reborn: Boolean(om.reborn),
    });
  }

  return {
    oppHp: effHp(bs.opponentHero),
    attackers,
    taunts,
    actions: buildActions(bs, cardIdIndex, spellPower, cardTextIndex),
    mana: Math.max(0, toNum(bs.availableMana)),
    slots: Math.max(0, 7 - (bs.friendlyMinions || []).length - (bs.friendlyLocations || []).length),
    spellPower,
  };
}

/** 还能打出多少「到脸」的伤害（粗上界，只用于剪枝，不用于判定）。 */
function upperBound(state) {
  let board = 0;
  for (const a of state.attackers) board += a.atk * a.rem;

  // 法强必须单独两段算：它只放大「还没打的直伤」，自己不下场就吃不到。
  // 这里放宽成「场上已有法强 + 手里法强全下」，仍然是个合法上界。
  let spellPower = state.spellPower;
  let spellBase = 0;
  let spellCount = 0;
  let other = 0;
  for (const act of state.actions) {
    if (act.used) continue;
    if (act.kind === "damage") {
      spellBase += act.baseDamage;
      spellCount += 1;
    } else if (act.kind === "charge") other += act.baseDamage;
    else if (act.kind === "heroBuff") other += act.baseDamage * 2;
    else if (act.kind === "buff") other += act.atk;
    else if (act.kind === "herald" && state.slots >= act.slotCost) {
      const maxRem = state.attackers.reduce((mx, a) => (!a.isHero && a.rem > mx ? a.rem : mx), 0);
      other += act.atk * maxRem;
    } else if (act.kind === "spellPower") spellPower += act.sp;
  }
  return board + spellBase + spellPower * spellCount + other;
}

function cloneState(state) {
  return {
    oppHp: state.oppHp,
    mana: state.mana,
    slots: state.slots,
    spellPower: state.spellPower,
    rightmostCovered: Boolean(state.rightmostCovered),
    attackers: state.attackers.map((a) => ({ ...a })),
    taunts: state.taunts.map((t) => ({ ...t })),
    actions: state.actions.map((a) => ({ ...a })),
    steps: state.steps,
  };
}

const aliveTaunts = (state) => state.taunts.filter((t) => t.hp > 0);

function facePotential(state) {
  let total = 0;
  for (const a of state.attackers) {
    if (a.canHitFace && a.rem > 0) total += a.atk * a.rem;
  }
  return total;
}

/**
 * 墙已清空时的收尾：先用随从打脸，差的部分用「还买得起的直伤」补齐。
 * 贪心（按每点法力伤害降序）只用来**构造**一条可行的线，构造成功才算斩杀。
 */
function tryFinish(state) {
  const face = facePotential(state);
  const need = state.oppHp - face;
  if (need <= 0) {
    return { ok: true, face, spells: [] };
  }
  const pool = state.actions
    .filter((a) => !a.used && a.kind === "damage" && a.bypassTaunt)
    .map((a) => ({ ...a, dmg: a.baseDamage + state.spellPower }))
    .filter((a) => a.dmg > 0)
    .sort((a, b) => b.dmg / Math.max(1, a.cost) - a.dmg / Math.max(1, a.cost));
  let mana = state.mana;
  let total = 0;
  const picked = [];
  for (const a of pool) {
    if (a.cost > mana) continue;
    mana -= a.cost;
    total += a.dmg;
    picked.push(a);
    if (face + total >= state.oppHp) return { ok: true, face, spells: picked };
  }
  return { ok: false };
}

// hadShield 必须在改状态之前取好：attackTaunt 会先把 shield 置 false 再算描述
function describeAttack(attacker, taunt, killed, hadShield) {
  if (hadShield) return `${attacker.name} 破 ${taunt.name}(圣盾)`;
  if (attacker.poisonous) return `${attacker.name} 剧毒撞 ${taunt.name}(击杀)`;
  return `${attacker.name} 撞 ${taunt.name}${killed ? "(击杀)" : ""}`;
}

/**
 * 主入口。返回 `{ found, steps, nodes, aborted }`。
 * `aborted` 为 "nodes" / "time" 时表示预算耗尽、结论是「没找到」而不是「不可能」。
 */
function searchLethal(boardState, { cardIdIndex = null, cardTextIndex = null, oppEffectiveHp = null, maxNodes = MAX_NODES, maxMs = MAX_MS } = {}) {
  const ctx = buildContext(boardState, cardIdIndex, cardTextIndex);
  const oppHp = oppEffectiveHp == null ? ctx.oppHp : toNum(oppEffectiveHp);
  if (!(oppHp > 0) || !boardState || !boardState.isMyTurn) {
    return { found: false, steps: [], nodes: 0, aborted: null };
  }

  const root = {
    oppHp,
    mana: ctx.mana,
    slots: ctx.slots,
    spellPower: ctx.spellPower,
    rightmostCovered: false,
    attackers: ctx.attackers,
    taunts: ctx.taunts,
    actions: ctx.actions,
    steps: [],
  };
  // 根节点先剪一刀：连理论上限都不够，直接返回，不做任何搜索
  if (upperBound(root) < oppHp) {
    return { found: false, steps: [], nodes: 0, aborted: null, pruned: true };
  }

  let nodes = 0;
  let aborted = null;
  const startedAt = Date.now();
  const visited = new Set();

  function stateKey(s) {
    const atks = [];
    for (const a of s.attackers) {
      if (a.rem > 0) atks.push(`${a.atk}/${a.hp}/${a.rem}/${a.shield ? 1 : 0}${a.poisonous ? 1 : 0}${a.canHitFace ? 1 : 0}${a.isHero ? 1 : 0}${a.isRightmost ? 1 : 0}`);
    }
    atks.sort();
    const ts = [];
    for (const t of s.taunts) {
      if (t.hp > 0) ts.push(`${t.atk}/${t.hp}/${t.shield ? 1 : 0}${t.poisonous ? 1 : 0}${t.reborn ? 1 : 0}`);
    }
    let um = "";
    for (let i = 0; i < s.actions.length; i++) um += s.actions[i].used ? "1" : "0";
    return `${s.oppHp}|${s.mana}|${s.slots}|${s.spellPower}|${s.rightmostCovered ? 1 : 0}|${atks.join(",")}|${ts.join(",")}|${um}`;
  }

  function dfs(state) {
    nodes += 1;
    if (nodes > maxNodes) {
      aborted = aborted || "nodes";
      return null;
    }
    // Date.now 调用本身有成本，每 16 个节点查一次足够
    if ((nodes & 15) === 0 && Date.now() - startedAt > maxMs) {
      aborted = aborted || "time";
      return null;
    }
    if (state.oppHp <= 0) return state.steps;
    if (upperBound(state) < state.oppHp) return null;
    const key = stateKey(state);
    if (visited.has(key)) return null;
    visited.add(key);

    const taunts = aliveTaunts(state);

    // 1) 墙没了：直接算收尾，算得出来就返回
    if (!taunts.length) {
      const fin = tryFinish(state);
      if (fin.ok) {
        const steps = [];
        for (const sp of fin.spells) steps.push(`${sp.name} 打脸 (${sp.dmg}伤)`);
        if (fin.face > 0) {
          const faceUnits = state.attackers.filter((a) => a.canHitFace && a.rem > 0);
          steps.push(
            faceUnits.length === 1 && faceUnits[0].rem === 1
              ? `${faceUnits[0].name} 打脸 (${fin.face}伤)`
              : `场上全员打脸 (${fin.face}伤)`
          );
        }
        return [...state.steps, ...steps];
      }
      // 收尾不了，只剩「先做点别的动作」有意义（例如贴 Buff 再打脸）
    }

    const moves = [];

    // 2) 打墙：按「能否一击破/杀」排序，同型随从去重
    if (taunts.length) {
      const target = taunts[0];
      const seen = new Set();
      for (const atk of state.attackers) {
        if (atk.rem <= 0 || atk.atk <= 0) continue;
        const sig = `${atk.atk}:${atk.hp}:${atk.shield ? 1 : 0}:${atk.poisonous ? 1 : 0}:${atk.rem}`;
        if (seen.has(sig)) continue;
        seen.add(sig);
        const kills = atk.atk >= target.hp || atk.poisonous;
        moves.push({ score: (kills ? 100 : 0) + atk.atk, apply: () => attackTaunt(state, atk.id, target.id) });
      }
    }

    // 3) 花法力：解墙 / AOE / Buff / 冲锋 / 法强 / 跳费 / 直伤
    for (const act of state.actions) {
      if (act.used || act.cost > state.mana) continue;
      if (act.kind === "damage" && !act.bypassTaunt && taunts.length) continue; // 非穿透直伤打不到脸
      if ((act.kind === "charge" || act.kind === "spellPower") && state.slots <= 0) continue;
      if (act.kind === "removal" && !taunts.length) continue;
      if (act.kind === "aoe" && !taunts.length) continue;
      if (act.kind === "buff" && !state.attackers.some((a) => a.rem > 0)) continue;
      if (act.kind === "heroBuff" && !state.attackers.some((a) => a.isHero)) continue;
      if (act.kind === "herald") {
        if (state.slots < act.slotCost) continue;
        if (act.heraldKind === "minion" && !state.attackers.some((a) => !a.isHero && a.rem > 0)) continue;
        if (act.heraldKind === "spell" && (state.rightmostCovered || !state.attackers.some((a) => !a.isHero && a.isRightmost && a.rem > 0))) continue;
      }
      moves.push({ score: act.kind === "removal" ? 90 : act.kind === "damage" ? 80 : act.kind === "herald" ? 65 : 40, apply: () => playAction(state, act.id) });
    }

    moves.sort((a, b) => b.score - a.score);

    for (const mv of moves) {
      const next = mv.apply();
      if (!next) continue;
      const res = dfs(next);
      if (res) return res;
      if (aborted) return null;
    }
    return null;
  }

  function attackTaunt(state, attackerId, tauntId) {
    const next = cloneState(state);
    const atk = next.attackers.find((a) => a.id === attackerId);
    const taunt = next.taunts.find((t) => t.id === tauntId && t.hp > 0);
    if (!atk || !taunt) return null;
    const hadShield = !!taunt.shield;
    let desc;
    if (taunt.shield) {
      taunt.shield = false;
      desc = describeAttack(atk, taunt, false, hadShield);
    } else if (atk.poisonous) {
      taunt.hp = 0;
      desc = describeAttack(atk, taunt, true, hadShield);
    } else {
      taunt.hp -= atk.atk;
      desc = describeAttack(atk, taunt, taunt.hp <= 0, hadShield);
    }
    if (taunt.hp <= 0 && taunt.reborn) {
      taunt.hp = 1;
      taunt.shield = false;
      taunt.reborn = false;
    }
    atk.rem -= 1;
    if (!atk.isHero && taunt.atk > 0) {
      if (atk.shield) atk.shield = false;
      else {
        atk.hp -= taunt.atk;
        if (taunt.poisonous || atk.hp <= 0) {
          atk.hp = 0;
          atk.rem = 0;
        }
      }
    }
    next.steps = [...state.steps, desc];
    return next;
  }

  function playAction(state, actionId) {
    const next = cloneState(state);
    const act = next.actions.find((a) => a.id === actionId);
    if (!act || act.used) return null;
    const taunts = aliveTaunts(next);
    let desc = "";
    switch (act.kind) {
      case "damage": {
        const dmg = act.baseDamage + next.spellPower;
        if (taunts.length && !act.bypassTaunt) {
          taunts[0].hp -= dmg;
          if (taunts[0].hp <= 0 && taunts[0].reborn) {
            taunts[0].hp = 1;
            taunts[0].reborn = false;
          }
          desc = `${act.name} 打 ${taunts[0].name} (${dmg}伤)`;
        } else {
          next.oppHp -= dmg;
          desc = `${act.name} 打脸 (${dmg}伤)`;
        }
        break;
      }
      case "aoe": {
        for (const t of taunts) {
          t.hp -= act.damage;
          if (t.hp <= 0 && t.reborn) {
            t.hp = 1;
            t.reborn = false;
          }
        }
        desc = `${act.name} 清场 (对墙 ${act.damage}伤)`;
        break;
      }
      case "removal": {
        const target = taunts[0];
        if (!target) return null;
        target.hp = 0;
        desc = `${act.name} ${act.label || "解"} ${target.name}`;
        break;
      }
      case "buff": {
        const target = next.attackers.filter((a) => a.rem > 0).sort((a, b) => b.atk - a.atk)[0];
        if (!target) return null;
        target.atk += act.atk;
        desc = `${act.name} 贴 ${target.name} (+${act.atk}攻)`;
        break;
      }
      case "herald": {
        if (next.slots < act.slotCost) return null;
        if (act.heraldKind === "spell") {
          const target = next.attackers.find((a) => !a.isHero && a.isRightmost && a.rem > 0);
          if (!target) return null;
          target.atk += act.atk;
          next.slots -= 1;
          next.rightmostCovered = true;
          desc = formatHeraldStep(act.name, "spell", target.name, act.atk);
        } else {
          const target = pickHeraldMinionTarget(next.attackers, { includeNonFace: true });
          if (!target) return null;
          target.atk += act.atk;
          next.slots -= 2;
          desc = formatHeraldStep(act.name, "minion", target.name, act.atk);
        }
        break;
      }
      case "heroBuff": {
        const hero = next.attackers.find((a) => a.isHero);
        if (!hero) return null;
        hero.atk += act.baseDamage;
        desc = `${act.name} (+${act.baseDamage}攻)`;
        break;
      }
      case "charge": {
        next.attackers.push({
          id: `${act.id}_c`,
          name: act.name,
          atk: act.baseDamage,
          hp: 1,
          shield: false,
          poisonous: false,
          rem: 1,
          canHitFace: true,
        });
        next.slots -= 1;
        desc = `拍下冲锋 ${act.name} (${act.baseDamage}伤)`;
        break;
      }
      case "spellPower": {
        next.spellPower += act.sp;
        next.slots -= 1;
        desc = `下场 ${act.name} (法强+${act.sp})`;
        break;
      }
      case "tempMana": {
        next.mana += 1;
        desc = `打出 ${act.name} (+1费)`;
        break;
      }
      default:
        return null;
    }
    act.used = true;
    next.mana -= act.cost;
    next.steps = [...state.steps, desc];
    return next;
  }

  const result = dfs(root);
  if (result) {
    return { found: true, steps: result.slice(0, 8), nodes, aborted: null };
  }
  return { found: false, steps: [], nodes, aborted };
}

module.exports = {
  MAX_NODES,
  MAX_MS,
  searchLethal,
  // 供单测直接验证建模细节
  buildContext,
  upperBound,
};
