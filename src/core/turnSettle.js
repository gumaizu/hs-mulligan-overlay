"use strict";

/**
 * D82：单回合结算原语（手牌估值与种族联动拆至 `turnSettleHelpers.js`，保持统一导出）。
 *
 * 只做「把一张牌 / 一次攻击落到内存盘面上」，不打分、不选线。
 */
const { DIRECT_DAMAGE_BY_NAME, DIRECT_DAMAGE_BY_CARDID } = require("./lethalSolver");
const { stripCorePrefix } = require("./boardSnapshot");
const { attackCount } = require("./unitState");
const { getAoeSpec } = require("./aoeSpec");
const { isTempManaPlay } = require("./tempoDiscipline");
const { getCardEffectText } = require("./cardTextIndex");
const {
  HERALD_SOLDIER_ID,
  HERALD_SOLDIER_NAME,
  heraldBonusFromCount,
  classifyHeraldCard,
  pickHeraldMinionTarget,
  findRightmostMinion,
  formatHeraldStep,
} = require("./heraldCombat");
const {
  num,
  HAND_CARD_BASE,
  HAND_CARD_COST_RATE,
  HAND_CARD_COST_CAP,
  COIN_HOLD_BONUS,
  isCoinCard,
  coinHoldWeight,
  cardHoldValue,
  handAssetValue,
  raceOf,
  synergySpecOf,
  isSynergySource,
  applySynergyBuffs,
} = require("./turnSettleHelpers");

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

function damageSpec(name, cardId, explicitDamage, play = null) {
  const rawId = String(cardId || "").trim();
  const baseId = stripCorePrefix(rawId);
  const key =
    DIRECT_DAMAGE_BY_CARDID[rawId] ||
    DIRECT_DAMAGE_BY_CARDID[baseId] ||
    String(name || "").trim();
  const direct = DIRECT_DAMAGE_BY_NAME[key];
  const isHeroPower = Boolean(
    play && (play.isHeroPower || String(play.type || "").toUpperCase() === "HP")
  );
  const spellScaling = !isHeroPower && (!play || play.spellScaling !== false);
  if (explicitDamage != null && Number.isFinite(Number(explicitDamage))) {
    const bypassTaunt =
      play && play.bypassTaunt != null
        ? Boolean(play.bypassTaunt)
        : direct
          ? Boolean(direct.bypassTaunt)
          : true;
    return { damage: num(explicitDamage), kind: "spell", bypassTaunt, spellScaling };
  }
  if (direct && direct.type === "spell") {
    return {
      damage: num(direct.damage),
      kind: "spell",
      bypassTaunt: Boolean(direct.bypassTaunt),
      spellScaling,
    };
  }
  return null;
}

function applyHeroDamage(side, amount) {
  let left = Math.max(0, num(amount));
  if (!side || side.immune || left <= 0) return;
  if (num(side.armor) > 0) {
    const a = Math.min(num(side.armor), left);
    side.armor -= a;
    left -= a;
  }
  side.hp -= left;
}

// 一次命中只破一层盾，消灭不受圣盾保护。复生后失去本回合剩余攻击次数。
function hitUnit(u, damage, { destroy = false, poisonous = false } = {}) {
  if (u.hp <= 0 || u.immune || u.dormant || (!destroy && damage <= 0)) return;
  if (!destroy && u.shield) {
    u.shield = false;
    return;
  }
  u.hp = destroy || poisonous ? 0 : u.hp - damage;
  if (u.hp <= 0 && u.reborn) {
    u.reborn = u.shield = false;
    u.hp = 1;
    u.rem = 0;
  }
}

function applyAoeDamageToSide(minions, dmg, hits, destroy) {
  for (const e of minions) {
    if (!e) continue;
    for (let i = 0; i < hits && e.hp > 0; i++) hitUnit(e, dmg, { destroy });
  }
  const alive = minions.filter((e) => e && e.hp > 0);
  return { alive, killed: minions.length - alive.length };
}

const isActiveEnemyTarget = (e) =>
  Boolean(e && e.hp > 0 && !e.stealth && !e.dormant && !e.immune);

/** 结算一张出牌：扣法力；随从/地标进场（严格守 7 格上限）；直伤/AOE 结算。 */
function applyPlay(state, play) {
  if (!play || play.cantPlay) return null;
  const name = play.name || "";
  const cost = num(play.cost);
  if (cost > state.mana) return null; // 法力不够，这条动作不生效

  const type = String(play.type || "").toUpperCase();
  const isMinion = type === "M" || type === "MINION";
  const isLocation = type === "L" || type === "LOCATION";
  const aliveBefore = state.me.minions.filter((m) => m && m.hp > 0);
  const boardUsed = aliveBefore.length + num(state.locationsCount);
  if ((isMinion || isLocation) && boardUsed >= 7) return null; // 满 7 格无法再拍随从或地标

  state.mana -= cost;
  consumeHand(state, play);

  // D82：跳费牌必须真的把费加上（硬币 / 激活 / 伺机待发统一按 +1 费近似）。
  if (isTempManaPlay(play, state._cardTextIndex)) {
    state.mana += 1;
    return { text: `${name} 跳费+1`, tempMana: true };
  }

  if (isLocation) {
    state.locationsCount = num(state.locationsCount) + 1;
    return { text: `放置 ${name}`, location: true };
  }

  const hInfo = classifyHeraldCard(play, null, state._cardTextIndex || null, state);
  if (isMinion) {
    const atk = num(play.atk, 1);
    const hp = num(play.hp, 1);
    const playTxt =
      String(play.text || "") || getCardEffectText(play.cardId || "", state._cardTextIndex || null);
    const hasRush = Boolean(play.rush) || /突袭/.test(playTxt);
    const hasCharge = Boolean(play.charge) || /冲锋/.test(playTxt);
    const hasWindfury = Boolean(play.windfury) || /风怒/.test(playTxt);
    const swings = attackCount({ ...play, megaWindfury: play.megaWindfury || /超级风怒/.test(playTxt) });
    const initRem = hasCharge || hasRush ? Math.max(1, num(play.rem, hasWindfury ? Math.max(2, swings) : swings)) : 0;
    const unit = {
      id: play.cardId || `new-${name}`,
      cardId: play.cardId || "",
      name,
      atk,
      hp,
      taunt: Boolean(play.taunt) || /嘲讽/.test(playTxt),
      shield: Boolean(play.shield || play.divineShield) || /圣盾/.test(playTxt),
      poisonous: Boolean(play.poisonous) || /剧毒/.test(playTxt),
      reborn: Boolean(play.reborn) || /复生/.test(playTxt),
      charge: hasCharge,
      rush: hasRush,
      spellPower: num(play.spellPower),
      rem: initRem,
      canHitFace: hasCharge || !hasRush,
      race: raceOf(play),
      text: playTxt,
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
      applySynergyBuffs(state, play, unit);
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
    applySynergyBuffs(state, play, unit);
    if (unit.spellPower > 0) state.spellPower += unit.spellPower;
    const colossalMatch = playTxt.match(/巨型\+(\d+)/);
    if (colossalMatch) {
      const arms = Math.min(2, Math.max(1, Number(colossalMatch[1]) || 0));
      const freeAfter = Math.max(
        0,
        7 - state.me.minions.filter((m) => m && m.hp > 0).length - num(state.locationsCount)
      );
      const summoned = Math.min(arms, freeAfter);
      const isAlakir = String(unit.cardId || "").toUpperCase() === "CATA_153";
      for (let a = 0; a < summoned; a++) {
        state.me.minions.push({
          id: `${unit.id}-arm-${a}`,
          cardId: "",
          name: `${name}部件`,
          atk: isAlakir ? 4 : Math.max(2, Math.floor(atk / 3)),
          hp: isAlakir ? 8 : Math.max(4, Math.floor(hp / 2)),
          taunt: false,
          shield: false,
          poisonous: false,
          charge: false,
          spellPower: 0,
          rem: 0,
          canHitFace: false,
        });
      }
      if (isAlakir && summoned > 0) unit.atk += summoned * 4;
    }
    return { text: `出场 ${name}`, unit };
  }

  let spellRes = null;
  // AOE：按 aoeSpec 结算（支持对称范围自伤己方随从/英雄）。
  const aoe = getAoeSpec(play.cardId) || getAoeSpec(stripCorePrefix(play.cardId));
  if (aoe && (aoe.kind === "damage" || aoe.kind === "destroy")) {
    const destroy = aoe.kind === "destroy";
    const dmg = num(aoe.damage) + num(state.spellPower);
    const hits = num(aoe.hits, 1);
    const oppRes = applyAoeDamageToSide(state.opp.minions, dmg, hits, destroy);
    state.opp.minions = oppRes.alive;
    const killed = oppRes.killed;
    const scope = String(aoe.scope || "enemy_minions");
    if (scope === "all_minions" || scope === "all_characters" || scope === "all_other_minions") {
      const meRes = applyAoeDamageToSide(state.me.minions, dmg, hits, destroy);
      for (const m of state.me.minions) {
        if (m && m.hp <= 0) state.spellPower = Math.max(0, state.spellPower - num(m.spellPower));
      }
      state.me.minions = meRes.alive;
      if (scope === "all_characters") applyHeroDamage(state.me, dmg * hits);
    }
    const face = scope === "all_characters" || scope === "enemy_characters" ? dmg * hits : 0;
    applyHeroDamage(state.opp, face);
    const text = name + (killed ? " 清场×" + killed : " 群伤") + (face ? " 打脸 " + face : "");
    spellRes = { text, aoe: true, damageToFace: face };
  }

  // 直伤：优先打脸（走脸路线）；若指定 target 则打该敌方随从；英雄技能不吃法强。
  const spec = spellRes ? null : damageSpec(name, play.cardId, play.damage, play);
  if (spec) {
    const dmg = spec.damage + (spec.spellScaling ? state.spellPower : 0);
    if (play.targetId != null) {
      const target = state.opp.minions.find(
        (e) => isActiveEnemyTarget(e) && String(e.id) === String(play.targetId)
      );
      if (target) {
        hitUnit(target, dmg);
        if (target.hp <= 0) state.opp.minions = state.opp.minions.filter((e) => e !== target);
        spellRes = { text: `${name} 解 ${target.name}`, damageToBoard: dmg };
      }
    }
    if (play.targetId == null) {
      const taunt = state.opp.minions.find((e) => isActiveEnemyTarget(e) && e.taunt);
      if (taunt && !spec.bypassTaunt) {
        hitUnit(taunt, dmg);
        if (taunt.hp <= 0) state.opp.minions = state.opp.minions.filter((e) => e !== taunt);
        spellRes = { text: `${name} 破墙`, damageToBoard: dmg };
      } else {
        applyHeroDamage(state.opp, dmg);
        spellRes = { text: `${name} 打脸 ${dmg}`, damageToFace: dmg };
      }
    }
  }

  if (hInfo && hInfo.kind === "spell") {
    applySynergyBuffs(state, play, null);
    const aliveNow = state.me.minions.filter((m) => m && m.hp > 0);
    const usedNow = aliveNow.length + num(state.locationsCount);
    if (usedNow <= 6) {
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
      return spellRes
        ? { ...spellRes, text: step, heraldBuff: canBuff ? bonus : 0 }
        : { text: step, heraldBuff: canBuff ? bonus : 0 };
    }
    return spellRes || { text: `打出 ${name}` };
  }

  // 普通法术触发场上「使用一张法术牌后获得增益」随从（如法力浮龙等），占位空动作("无")除外。
  if ((type === "S" || type === "SPELL" || !type) && name && name !== "无") {
    applySynergyBuffs(state, { ...play, type: type || "S" }, null);
  }
  return spellRes;
}

/**
 * 战斗阶段：按 attack 策略结算（遵守冰冻/休眠/潜行/免疫/剧毒规则）。
 */
function applyAttack(state, strategy) {
  const notes = [];
  for (const m of state.me.minions) {
    if (!m || m.hp <= 0 || m.frozen || m.dormant || m.cantAttack || num(m.rem) <= 0 || num(m.atk) <= 0) {
      continue;
    }
    let swings = Math.max(1, num(m.rem, 1));
    while (swings-- > 0) {
      const taunts = state.opp.minions.filter((e) => isActiveEnemyTarget(e) && e.taunt);
      const trades = strategy === "trade" && !taunts.length
        ? state.opp.minions.filter((e) => isActiveEnemyTarget(e) && !e.shield &&
            (e.hp <= m.atk || m.poisonous) && num(e.atk) >= Math.max(2, Math.ceil(m.hp / 2)))
        : [];
      const pool = taunts.length ? taunts : trades;
      if (pool.length) {
        const target = strategy === "trade" ? pool.sort((a, b) => num(b.atk) - num(a.atk))[0] : pool[0];
        const shield = target.shield;
        hitUnit(target, m.atk, m);
        hitUnit(m, num(target.atk), target);
        const action = strategy !== "trade" ? "被迫撞墙" : shield ? "破盾" : target.hp <= 0 ? "吃掉" : "撞";
        notes.push(m.name + " " + action + " " + target.name);
        if (target.hp <= 0) state.opp.minions = state.opp.minions.filter((e) => e !== target);
        if (m.hp <= 0) notes.push(m.name + " 阵亡");
        if (m.hp <= 0 || !m.rem) break;
        continue;
      }
      if (m.canHitFace === false || state.opp.immune) break;
      applyHeroDamage(state.opp, m.atk);
      notes.push(`${m.name} 走脸 ${m.atk}`);
    }
    m.rem = 0;
  }
  return notes;
}

module.exports = {
  applyPlay,
  applyAttack,
  consumeHand,
  HAND_CARD_BASE,
  HAND_CARD_COST_RATE,
  HAND_CARD_COST_CAP,
  COIN_HOLD_BONUS,
  isCoinCard,
  coinHoldWeight,
  cardHoldValue,
  handAssetValue,
  raceOf,
  synergySpecOf,
  isSynergySource,
  applySynergyBuffs,
};
