"use strict";

/**
 * D82：单回合结算原语（从 `turnSimulator` 拆出，防 20KB 红线）。
 *
 * 只做「把一张牌 / 一次攻击落到内存盘面上」，不打分、不选线。
 * 拆分前后口径逐条不变；`turnSimulator` 只 import 这两个函数。
 */
const { DIRECT_DAMAGE_BY_NAME } = require("./lethalSolver");
const { getAoeSpec } = require("./aoeSpec");
const { isTempManaPlay } = require("./tempoDiscipline");
const {
  HERALD_SOLDIER_ID,
  HERALD_SOLDIER_NAME,
  heraldBonusFromCount,
  classifyHeraldCard,
  pickHeraldMinionTarget,
  findRightmostMinion,
  formatHeraldStep,
} = require("./heraldCombat");

function num(v, d = 0) {
  if (v == null || v === "") return d;
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

/** 打出的牌从手牌副本里扣掉一张（D77 要算「留牌 / 交资源」差值）。 */
function consumeHand(state, play) {
  const name = String(play.name || "").trim();
  const cardId = String(play.cardId || "").trim();
  const entityId = String(play.entityId || "").trim();
  let idx = -1;
  // D79：先按实体实例扣（双愤怒 / 双横扫是两张牌），没有实体 ID 才退回牌名 / cardId。
  if (entityId) idx = state.hand.findIndex((c) => c.entityId && c.entityId === entityId);
  if (idx < 0) {
    idx = state.hand.findIndex(
      (c) => (cardId && c.cardId === cardId) || (name && c.name === name)
    );
  }
  if (idx >= 0) state.hand.splice(idx, 1);
}

function damageSpec(name, cardId, explicitDamage) {
  if (explicitDamage != null && Number.isFinite(Number(explicitDamage))) {
    return { damage: num(explicitDamage), kind: "spell" };
  }
  const key = String(name || "").trim();
  const direct = DIRECT_DAMAGE_BY_NAME[key];
  if (direct && direct.type === "spell") return { damage: num(direct.damage), kind: "spell" };
  return null;
}

/** 结算一张出牌：扣法力；随从进场（带法强）；直伤/AOE 打敌方。 */
function applyPlay(state, play) {
  if (!play) return null;
  const name = play.name || "";
  const cost = num(play.cost);
  if (cost > state.mana) return null; // 法力不够，这条动作不生效
  state.mana -= cost;
  consumeHand(state, play);

  // D82：跳费牌必须真的把费加上（硬币 / 激活 / 伺机待发统一按 +1 费近似）。
  if (isTempManaPlay(play)) {
    state.mana += 1;
    return { text: `${name} 跳费+1`, tempMana: true };
  }

  const hInfo = classifyHeraldCard(play, null, state._cardTextIndex || null, state);
  const type = String(play.type || "").toUpperCase();
  if (type === "M" || type === "MINION") {
    const aliveBefore = state.me.minions.filter((m) => m && m.hp > 0);
    const boardUsed = aliveBefore.length + num(state.locationsCount);
    const atk = num(play.atk, 1);
    const hp = num(play.hp, 1);
    const unit = {
      id: play.cardId || `new-${name}`,
      cardId: play.cardId || "",
      name,
      atk,
      hp,
      taunt: Boolean(play.taunt),
      shield: Boolean(play.shield),
      poisonous: Boolean(play.poisonous),
      charge: Boolean(play.charge),
      spellPower: num(play.spellPower),
      rem: play.charge ? Math.max(0, num(play.rem, 1)) : 0,
      canHitFace: true,
    };
    if (hInfo && hInfo.kind === "minion" && boardUsed <= 5) {
      const bonus = num(state.herald && state.herald.atkBonus, 1);
      const target = pickHeraldMinionTarget(aliveBefore, { includeNonFace: true });
      const soldier = {
        id: HERALD_SOLDIER_ID,
        cardId: HERALD_SOLDIER_ID,
        name: HERALD_SOLDIER_NAME,
        atk: bonus,
        hp: bonus * 2,
        taunt: false,
        shield: false,
        poisonous: false,
        charge: false,
        spellPower: 0,
        rem: 0,
        canHitFace: false,
        pos: 0,
      };
      if (target) {
        target.atk += bonus;
        const idx = state.me.minions.indexOf(target);
        state.me.minions.splice(idx >= 0 ? idx : state.me.minions.length, 0, unit, soldier);
      } else {
        state.me.minions.push(unit, soldier);
      }
      if (unit.spellPower > 0) state.spellPower += unit.spellPower;
      if (state.herald) {
        state.herald.count = num(state.herald.count) + 1;
        state.herald.atkBonus = Math.max(bonus, heraldBonusFromCount(state.herald.count));
      }
      return {
        text: target ? formatHeraldStep(name, "minion", target.name, bonus) : `出场 ${name}`,
        unit,
        heraldBuff: target ? bonus : 0,
      };
    }
    state.me.minions.push(unit);
    if (unit.spellPower > 0) state.spellPower += unit.spellPower;
    return { text: `出场 ${name}`, unit };
  }

  let spellRes = null;
  // AOE：按 aoeSpec 结算打全场（本回合在场随从才吃），法强对 damage 类加成。
  const aoe = getAoeSpec(play.cardId);
  if (aoe && (aoe.kind === "damage" || aoe.kind === "destroy")) {
    const dmg = aoe.kind === "destroy" ? 999 : num(aoe.damage) + state.spellPower;
    let killed = 0;
    for (const e of state.opp.minions) {
      if (!e || e.hp <= 0) continue;
      if (e.shield) {
        e.shield = false;
        continue;
      }
      e.hp -= dmg * num(aoe.hits, 1);
      killed += e.hp <= 0 ? 1 : 0;
    }
    state.opp.minions = state.opp.minions.filter((e) => e && e.hp > 0);
    spellRes = { text: `${name} 清场${killed ? `×${killed}` : ""}`, aoe: true };
  }

  // 直伤：优先打脸（走脸路线）；若指定 target 则打该敌方随从。
  const spec = spellRes ? null : damageSpec(name, play.cardId, play.damage);
  if (spec) {
    const dmg = spec.damage + state.spellPower;
    if (play.targetId != null) {
      const target = state.opp.minions.find((e) => e && String(e.id) === String(play.targetId));
      if (target) {
        if (target.shield) target.shield = false;
        else target.hp -= dmg;
        if (target.hp <= 0) state.opp.minions = state.opp.minions.filter((e) => e !== target);
        spellRes = { text: `${name} 解 ${target.name}`, damageToBoard: dmg };
      }
    }
    if (!spellRes) {
      let left = dmg;
      const taunt = state.opp.minions.find((e) => e && e.taunt && e.hp > 0);
      if (taunt && !spec.bypassTaunt) {
        if (taunt.shield) taunt.shield = false;
        else taunt.hp -= left;
        if (taunt.hp <= 0) state.opp.minions = state.opp.minions.filter((e) => e !== taunt);
        spellRes = { text: `${name} 破墙`, damageToBoard: dmg };
      } else {
        if (state.opp.armor > 0) {
          const absorbed = Math.min(state.opp.armor, left);
          state.opp.armor -= absorbed;
          left -= absorbed;
        }
        state.opp.hp -= left;
        spellRes = { text: `${name} 打脸 ${dmg}`, damageToFace: dmg };
      }
    }
  }

  if (hInfo && hInfo.kind === "spell") {
    const aliveNow = state.me.minions.filter((m) => m && m.hp > 0);
    const boardUsed = aliveNow.length + num(state.locationsCount);
    if (boardUsed <= 6) {
      const locs = num(state.rightmostLocationPos) > 0 ? [{ pos: num(state.rightmostLocationPos) }] : [];
      const rightmost = findRightmostMinion(aliveNow, locs);
      const bonus = num(state.herald && state.herald.atkBonus, 1);
      const maxPos = aliveNow.reduce((mx, m) => Math.max(mx, num(m.pos)), 0);
      state.me.minions.push({
        id: HERALD_SOLDIER_ID,
        cardId: HERALD_SOLDIER_ID,
        name: HERALD_SOLDIER_NAME,
        atk: bonus,
        hp: bonus * 2,
        taunt: false,
        shield: false,
        poisonous: false,
        charge: false,
        spellPower: 0,
        rem: 0,
        canHitFace: false,
        pos: maxPos > 0 ? maxPos + 1 : 0,
      });
      const canBuff = Boolean(rightmost && num(rightmost.rem) > 0);
      if (canBuff) rightmost.atk += bonus;
      if (state.herald) {
        state.herald.count = num(state.herald.count) + 1;
        state.herald.atkBonus = Math.max(bonus, heraldBonusFromCount(state.herald.count));
      }
      const step = canBuff ? formatHeraldStep(name, "spell", rightmost.name, bonus) : `打出 ${name}（兆示召士兵）`;
      return spellRes ? { ...spellRes, text: step, heraldBuff: canBuff ? bonus : 0 } : { text: step, heraldBuff: canBuff ? bonus : 0 };
    }
    return spellRes || { text: `打出 ${name}` };
  }
  return spellRes;
}

/**
 * 战斗阶段：按 attack 策略结算。
 *  - "trade"：每个能动的我方随从先过墙（嘲讽），吃得起就换掉，否则打脸；
 *  - "face" ：无视墙直接打脸（实际规则不允许，但作为「盲目走脸」的对照分支，
 *             只在无嘲讽时才真正计入伤害，有墙时该分支会明显吃亏）。
 */
function applyAttack(state, strategy) {
  const notes = [];
  for (const m of state.me.minions) {
    if (!m || m.hp <= 0 || num(m.rem) <= 0 || num(m.atk) <= 0) continue;
    let swings = Math.max(1, num(m.rem, 1));
    while (swings-- > 0) {
      const taunts = state.opp.minions.filter((e) => e && e.taunt && e.hp > 0);
      if (strategy === "trade") {
        // 优先过墙（嘲讽）；墙清掉后，若存在「能吃掉且高威胁」的非嘲讽怪，换掉它保场面。
        const pool = taunts.length
          ? taunts
          : state.opp.minions.filter(
              (e) =>
                e &&
                e.hp > 0 &&
                !e.shield &&
                e.hp <= m.atk &&
                num(e.atk) >= Math.max(2, Math.ceil(num(m.hp) / 2))
            );
        if (pool.length) {
          const target = pool.slice().sort((a, b) => num(b.atk) - num(a.atk))[0];
          if (target.shield) {
            target.shield = false;
            notes.push(`${m.name} 破盾`);
          } else {
            const targetAtk = num(target.atk);
            const kills = m.atk >= target.hp;
            target.hp -= m.atk;
            // 反击：无圣盾的攻方吃到目标攻击力；双方可同时死亡。
            if (!m.shield && targetAtk > 0) m.hp -= targetAtk;
            notes.push(`${m.name} ${kills ? "吃掉" : "撞"} ${target.name}`);
            if (target.hp <= 0) state.opp.minions = state.opp.minions.filter((e) => e !== target);
            if (m.hp <= 0) {
              notes.push(`${m.name} 阵亡`);
              break; // 这张随从已死，不再继续挥
            }
          }
          continue;
        }
      }
      // 走脸：有墙按实际规则只能撞墙，不能越过；无墙才真正打脸
      if (taunts.length) {
        const target = taunts[0];
        if (target.shield) target.shield = false;
        else target.hp -= m.atk;
        if (target.hp <= 0) state.opp.minions = state.opp.minions.filter((e) => e !== target);
        notes.push(`${m.name} 被迫撞墙`);
        continue;
      }
      let left = m.atk;
      if (state.opp.armor > 0) {
        const a = Math.min(state.opp.armor, left);
        state.opp.armor -= a;
        left -= a;
      }
      state.opp.hp -= left;
      notes.push(`${m.name} 走脸 ${m.atk}`);
    }
    m.rem = 0;
  }
  return notes;
}

module.exports = { applyPlay, applyAttack, consumeHand };
