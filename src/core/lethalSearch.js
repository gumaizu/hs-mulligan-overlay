"use strict";

// 有界 DFS 过墙斩杀搜索（D42；上下文建模与上界估计拆至 lethalSearchContext.js）。
// 判定原则：只有真的构造出一条能赢且己方不自杀的线才返回 found。

const { pickHeraldMinionTarget, formatHeraldStep } = require("./heraldCombat");
const {
  toNum,
  buildContext,
  upperBound,
  cloneState,
  aliveTaunts,
  tryFinish,
  describeAttack,
} = require("./lethalSearchContext");

const MAX_NODES = 3000;
const MAX_MS = 15;

/**
 * 主入口。返回 `{ found, steps, nodes, aborted }`。
 * `aborted` 为 "nodes" / "time" 时表示预算耗尽、结论是「没找到」而不是「不可能」。
 */
function searchLethal(
  boardState,
  { cardIdIndex = null, cardTextIndex = null, oppEffectiveHp = null, maxNodes = MAX_NODES, maxMs = MAX_MS } = {}
) {
  const ctx = buildContext(boardState, cardIdIndex, cardTextIndex);
  const oppHp = oppEffectiveHp == null ? ctx.oppHp : toNum(oppEffectiveHp);
  if (!(oppHp > 0) || !boardState || !boardState.isMyTurn) {
    return { found: false, steps: [], nodes: 0, aborted: null };
  }

  const root = {
    oppHp,
    myHp: ctx.myHp,
    heroImmune: ctx.heroImmune,
    mana: ctx.mana,
    slots: ctx.slots,
    spellPower: ctx.spellPower,
    rightmostCovered: false,
    attackers: ctx.attackers,
    taunts: ctx.taunts,
    actions: ctx.actions,
    steps: [],
  };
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
      if (a.rem > 0) {
        atks.push(
          `${a.atk}/${a.hp}/${a.rem}/${a.shield ? 1 : 0}${a.poisonous ? 1 : 0}${a.canHitFace ? 1 : 0}${a.isHero ? 1 : 0}${a.isRightmost ? 1 : 0}`
        );
      }
    }
    atks.sort();
    const ts = [];
    for (const t of s.taunts) {
      if (t.hp > 0) {
        ts.push(`${t.atk}/${t.hp}/${t.shield ? 1 : 0}${t.poisonous ? 1 : 0}${t.reborn ? 1 : 0}${t.damaged ? 1 : 0}`);
      }
    }
    let um = "";
    for (let i = 0; i < s.actions.length; i++) um += s.actions[i].used ? "1" : "0";
    return `${s.oppHp}|${s.myHp}|${s.mana}|${s.slots}|${s.spellPower}|${s.rightmostCovered ? 1 : 0}|${atks.join(",")}|${ts.join(",")}|${um}`;
  }

  function dfs(state) {
    nodes += 1;
    if (nodes > maxNodes) {
      aborted = aborted || "nodes";
      return null;
    }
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
    }

    const moves = [];

    if (taunts.length) {
      const target = taunts[0];
      const seen = new Set();
      for (const atk of state.attackers) {
        if (atk.rem <= 0 || atk.atk <= 0) continue;
        if (atk.isHero && !atk.shield && target.atk > 0 && atk.hp <= target.atk) continue;
        const sig = `${atk.isHero ? 1 : 0}:${atk.atk}:${atk.hp}:${atk.shield ? 1 : 0}:${atk.poisonous ? 1 : 0}:${atk.rem}:${atk.canHitFace ? 1 : 0}:${atk.isRightmost ? 1 : 0}`;
        if (seen.has(sig)) continue;
        seen.add(sig);
        const kills = !target.shield && (atk.atk >= target.hp || atk.poisonous);
        moves.push({
          score: (kills ? 100 : 0) + (!atk.canHitFace ? 20 : 0) + atk.atk,
          apply: () => attackTaunt(state, atk.id, target.id),
        });
      }
    }

    for (const act of state.actions) {
      if (act.used || act.cost > state.mana) continue;
      if (act.kind === "damage" && !act.bypassTaunt && taunts.length) continue;
      if (
        (act.kind === "charge" || act.kind === "spellPower" || (act.kind === "removal" && act.needsSlot)) &&
        state.slots <= 0
      ) {
        continue;
      }
      if (act.kind === "removal" && !taunts.length) continue;
      if (act.kind === "removal" && act.damagedOnly && !taunts[0].damaged) continue;
      if (act.kind === "aoe" && !taunts.length && !act.allCharacters) continue;
      if (act.kind === "buff" && !state.attackers.some((a) => a.rem > 0 && (taunts.length > 0 || a.canHitFace))) {
        continue;
      }
      if (act.kind === "heroBuff" && !state.attackers.some((a) => a.isHero && a.rem > 0)) continue;
      if (act.kind === "herald") {
        if (state.slots < act.slotCost) continue;
        if (act.heraldKind === "minion" && !state.attackers.some((a) => !a.isHero && a.rem > 0)) continue;
        if (
          act.heraldKind === "spell" &&
          (state.rightmostCovered || !state.attackers.some((a) => !a.isHero && a.isRightmost && a.rem > 0))
        ) {
          continue;
        }
      }
      moves.push({
        score: act.kind === "removal" ? 90 : act.kind === "damage" ? 80 : act.kind === "herald" ? 65 : 40,
        apply: () => playAction(state, act.id),
      });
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
      taunt.damaged = true;
      desc = describeAttack(atk, taunt, true, hadShield);
    } else {
      taunt.hp -= atk.atk;
      taunt.damaged = true;
      desc = describeAttack(atk, taunt, taunt.hp <= 0, hadShield);
    }
    if (taunt.hp <= 0 && taunt.reborn) {
      taunt.hp = 1;
      taunt.shield = false;
      taunt.reborn = false;
      taunt.damaged = (taunt.maxHp || 1) > 1;
    }
    atk.rem -= 1;
    if (atk.isHero && taunt.atk > 0 && !atk.shield) {
      atk.hp -= taunt.atk;
      next.myHp = atk.hp;
      if (atk.hp <= 0) return null;
    } else if (!atk.isHero && taunt.atk > 0) {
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
        const dmg = act.baseDamage + (act.isHeroPower || act.spellScaling === false ? 0 : next.spellPower);
        if (taunts.length && !act.bypassTaunt) {
          if (taunts[0].shield) {
            taunts[0].shield = false;
          } else {
            taunts[0].hp -= dmg;
            taunts[0].damaged = true;
            if (taunts[0].hp <= 0 && taunts[0].reborn) {
              taunts[0].hp = 1;
              taunts[0].shield = false;
              taunts[0].reborn = false;
              taunts[0].damaged = (taunts[0].maxHp || 1) > 1;
            }
          }
          desc = `${act.name} 打 ${taunts[0].name} (${dmg}伤)`;
        } else {
          next.oppHp -= dmg;
          desc = `${act.name} 打脸 (${dmg}伤)`;
        }
        break;
      }
      case "aoe": {
        const aoeDmg = act.damage + next.spellPower;
        if (act.allCharacters) {
          if (!next.heroImmune) {
            if (next.myHp <= aoeDmg) return null;
            next.myHp -= aoeDmg;
          }
          for (const a of next.attackers) {
            if (a.isHero) {
              if (!a.shield) a.hp = next.myHp;
              continue;
            }
            if (a.hp <= 0) continue;
            if (a.shield) a.shield = false;
            else {
              a.hp -= aoeDmg;
              if (a.hp <= 0) {
                a.hp = 0;
                a.rem = 0;
              }
            }
          }
          next.oppHp -= aoeDmg;
        }
        for (const t of taunts) {
          if (t.shield) {
            t.shield = false;
          } else {
            t.hp -= aoeDmg;
            t.damaged = true;
            if (t.hp <= 0 && t.reborn) {
              t.hp = 1;
              t.shield = false;
              t.reborn = false;
              t.damaged = (t.maxHp || 1) > 1;
            }
          }
        }
        desc = `${act.name} 清场 (对墙 ${aoeDmg}伤)`;
        break;
      }
      case "removal": {
        const target = taunts[0];
        if (!target) return null;
        if (act.needsSlot && next.slots <= 0) return null;
        if (act.damagedOnly && !target.damaged) return null;
        if (act.needsSlot) next.slots -= 1;
        if (act.removal === "destroy" && target.reborn) {
          target.hp = 1;
          target.shield = false;
          target.reborn = false;
          target.damaged = (target.maxHp || 1) > 1;
        } else {
          target.hp = 0;
        }
        desc = `${act.name} ${act.label || "解"} ${target.name}`;
        break;
      }
      case "buff": {
        const target = next.attackers
          .filter((a) => a.rem > 0 && (taunts.length > 0 || a.canHitFace))
          .sort((a, b) => (b.canHitFace ? 1 : 0) - (a.canHitFace ? 1 : 0) || b.atk - a.atk)[0];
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
        const hero = next.attackers.find((a) => a.isHero && a.rem > 0);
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
  buildContext,
  upperBound,
};
