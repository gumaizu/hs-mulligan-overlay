"use strict";

/**
 * validatePlan 的单步规则与结算（从 `planValidator` 拆出，纯 Node，零 Electron 依赖）：
 * 显式目标校验、地标激活校验、攻击步骤结算。
 */

const { isAoeCard } = require("./aoeSpec");
const {
  HERO_UNIT_RE,
  OPP_FACE_RE,
  AOE_TEXT_RE,
  num,
  matchesRef,
  cardTextOf,
  displayStep,
  maxAttacksOf,
  resolveTargetMinion,
} = require("./planValidatorHelpers");

function checkExplicitTarget(action, card, stepNo, oppBoard, myBoard, cardTextIndex) {
  if (!action.target || action.target.face || !action.target.ref) return "";
  if (card) {
    if (String(card.type || "").toUpperCase() !== "S") return "";
    if (isAoeCard(card.cardId) || AOE_TEXT_RE.test(cardTextOf(card, cardTextIndex))) return "";
  }
  const enemyVictim = resolveTargetMinion(oppBoard, action.target);
  const victim = enemyVictim || resolveTargetMinion(myBoard, action.target);
  if (!victim) return "";
  const victimName = victim.name || action.target.ref;
  if (victim.dormant) return `第${stepNo}步非法目标：「${victimName}」处于休眠，无法被指向`;
  if (victim.elusive) return `第${stepNo}步非法目标：「${victimName}」具有魔免，无法成为法术或英雄技能目标`;
  if (enemyVictim && victim.stealth) return `第${stepNo}步非法目标：「${victimName}」处于潜行，无法被指向`;
  if (enemyVictim && victim.immune) return `第${stepNo}步非法目标：「${victimName}」处于免疫，无法被指向`;
  return "";
}

function activateLocation({ usedLocations, fail }, loc, action, stepNo) {
  const locKey = String(loc.id || loc.name || action.ref);
  const locName = String(loc.name || action.ref);
  if (usedLocations.has(locKey)) {
    return { error: fail(`第${stepNo}步重复启用地标：「${locName}」本回合已使用`) };
  }
  if (loc.dormant) return { error: fail(`第${stepNo}步非法地标：「${locName}」处于休眠，无法启用`) };
  if (loc.ready === false || num(loc.cooldown, 0) > 0) {
    return { error: fail(`第${stepNo}步非法地标：「${locName}」冷却中，本回合无法启用`) };
  }
  if (loc.charges != null && num(loc.charges, 0) <= 0) {
    return { error: fail(`第${stepNo}步非法地标：「${locName}」耐久已耗尽`) };
  }
  usedLocations.add(locKey);
  return {
    step: displayStep({ kind: "location", ref: action.ref }, { locationName: locName }),
    keptAction: { ...action, kind: "location", resolvedId: loc.id || locKey, resolvedName: locName, cost: 0 },
  };
}

function runAttackStep(ctx, action, stepNo) {
  const {
    me,
    heroWeapon,
    boardTouched,
    usedAttack,
    myBoard,
    newSummons,
    windfuryGrants,
    oppBoard,
    fail,
    steps,
    keptActions,
  } = ctx;
  const grantLimitOf = (key, baseLim, canAct) => {
    if (!canAct) return baseLim;
    const g = Math.max(num(windfuryGrants.get(key), 0), num(windfuryGrants.get("*"), 0));
    return g > baseLim ? g : baseLim;
  };

  const attackerRef = action.ref || action.name;
  const isHero = HERO_UNIT_RE.test(attackerRef);
  let attacker = null;
  let summon = null;
  let attackerKey = "hero";
  let heroAtk = 0;

  if (isHero) {
    if (me.dormant || me.frozen || me.cantAttack || me.ready === false) {
      return fail(`第${stepNo}步非法攻击：「我方英雄」本回合无法攻击`);
    }
    heroAtk = num(me.atk, 0) || (heroWeapon ? num(heroWeapon.atk, 1) : 0);
    if (heroAtk <= 0) {
      return fail(`第${stepNo}步非法攻击：「我方英雄」攻击力为0，无法攻击`);
    }
    const heroMax = Math.max(maxAttacksOf(me), maxAttacksOf(heroWeapon));
    const heroRem = me.rem != null ? num(me.rem, 0) : heroMax;
    const already = num(usedAttack.get("hero"), 0);
    if (already >= Math.min(heroMax, heroRem)) {
      return fail(`第${stepNo}步重复攻击：「我方英雄」本回合攻击次数已用完`);
    }
  } else {
    const boardHits = myBoard.filter((m) => matchesRef(m, attackerRef));
    attacker =
      boardHits.find((m) => {
        if (m.dormant || m.frozen || m.cantAttack || m.ready === false) return false;
        const mRem = m.rem != null ? num(m.rem, 0) : 1;
        const canZeroBuff = boardTouched && num(m.atk, 0) === 0;
        const effRem = mRem <= 0 && canZeroBuff ? 1 : mRem;
        const mKey = String(m.id);
        const mLim = grantLimitOf(mKey, Math.min(maxAttacksOf(m), effRem), effRem > 0);
        return effRem > 0 && num(usedAttack.get(mKey), 0) < mLim;
      }) ||
      boardHits[0] ||
      [...newSummons.values()].find((s) => matchesRef(s, attackerRef)) ||
      null;
    if (!attacker) return fail(`第${stepNo}步非法攻击：场上没有「${attackerRef}」`);
    summon =
      (attacker.id != null && newSummons.get(String(attacker.id))) ||
      [...newSummons.values()].find((s) => s === attacker || matchesRef(s, attackerRef)) ||
      null;
    attackerKey = String(attacker.id || attacker.name || attackerRef);
    if (!summon && (attacker.dormant || attacker.frozen || attacker.cantAttack || attacker.ready === false)) {
      return fail(`第${stepNo}步非法攻击：「${attackerRef}」本回合无法攻击`);
    }
    const rawRem = summon ? 99 : attacker.rem != null ? num(attacker.rem, 0) : 1;
    const effectiveRem = !summon && rawRem <= 0 && boardTouched && num(attacker.atk, 0) === 0 ? 1 : rawRem;
    if (!summon && effectiveRem <= 0) {
      return fail(`第${stepNo}步非法攻击：「${attackerRef}」本回合无法攻击`);
    }
    const already = num(usedAttack.get(attackerKey), 0);
    const baseLim = summon ? maxAttacksOf(summon) : Math.min(maxAttacksOf(attacker), effectiveRem);
    const limit = grantLimitOf(attackerKey, baseLim, summon ? true : effectiveRem > 0);
    if (already >= limit) {
      return fail(`第${stepNo}步重复攻击：「${attackerRef}」本回合攻击次数已用完`);
    }
    if (already + 1 > baseLim && !windfuryGrants.has(attackerKey) && windfuryGrants.has("*")) {
      windfuryGrants.set(attackerKey, windfuryGrants.get("*"));
      windfuryGrants.delete("*");
    }
  }

  const target = action.target;
  if (!target || !target.ref) return fail(`第${stepNo}步目标不明：请写出对方英雄或随从名`);
  const activeTaunts = oppBoard.filter((m) => m && !m.dead && m.taunt && !m.dormant && !m.stealth && !m.immune);
  const toFace = target.face || OPP_FACE_RE.test(target.ref);
  let victim = null;
  if (toFace) {
    if (summon && !summon.charge) {
      return fail(`第${stepNo}步非法目标：「${attackerRef}」刚上场且无冲锋，不能打脸`);
    }
    const cantFace = isHero
      ? me.canHitFace === false || me.cantAttackHeroes === true
      : attacker && (attacker.canHitFace === false || attacker.cantAttackHeroes === true);
    if (cantFace) return fail(`第${stepNo}步非法目标：「${attackerRef}」本回合不能打脸`);
    if (activeTaunts.length) return fail(`第${stepNo}步非法目标：对手场上有嘲讽随从，无法直接打脸`);
  } else {
    if (summon && !summon.charge && !summon.rush) {
      return fail(`第${stepNo}步非法攻击：「${attackerRef}」刚上场且无突袭，不能攻击随从`);
    }
    victim = resolveTargetMinion(
      oppBoard.filter((m) => !m.dead),
      target,
      (m) => !m.dormant && !m.stealth && !m.immune && (!activeTaunts.length || m.taunt)
    );
    if (!victim) return fail(`第${stepNo}步非法目标：对手场上没有「${target.ref}」`);
    const vName = victim.name || target.ref;
    if (victim.dormant) return fail(`第${stepNo}步非法目标：「${vName}」处于休眠，无法被攻击`);
    if (victim.stealth) return fail(`第${stepNo}步非法目标：「${vName}」处于潜行，无法被指向`);
    if (victim.immune) return fail(`第${stepNo}步非法目标：「${vName}」处于免疫，无法被攻击`);
    if (activeTaunts.length && !victim.taunt) {
      return fail(`第${stepNo}步非法目标：对手有嘲讽，必须先攻击「${activeTaunts[0].name || activeTaunts[0].id}」`);
    }
  }
  // 圣盾先破；否则扣血/剧毒归零；死亡不再挡嘲讽。
  if (victim && !victim.dead) {
    if (victim.shield) victim.shield = false;
    else {
      const a = isHero ? me : attacker;
      const hitAtk = isHero ? heroAtk : num(a && a.atk, 0);
      victim.hp -= a && a.poisonous ? victim.hp : hitAtk;
      if (victim.hp <= 0) victim.dead = true;
    }
  }
  usedAttack.set(attackerKey, num(usedAttack.get(attackerKey), 0) + 1);
  const attackerName = isHero ? "我方英雄" : (attacker && attacker.name) || action.name || attackerRef;
  const targetName = victim ? victim.name || target.ref : target.ref;
  steps.push(displayStep(action, { attackerName, targetName }));
  keptActions.push({ ...action, resolvedId: attackerKey, resolvedName: attackerName, targetFace: toFace });
  return null;
}

module.exports = {
  checkExplicitTarget,
  activateLocation,
  runAttackStep,
};
