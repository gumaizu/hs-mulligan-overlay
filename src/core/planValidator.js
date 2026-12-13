"use strict";

/** D87：按快照逐步仿真校验云端规划，只看能否执行，不评判战术优劣。 */

const { isAoeCard } = require("./aoeSpec");
const {
  MAX_ACTIONS,
  MAX_BOARD,
  DEFAULT_HERO_POWER_COST,
  FORGE_COST,
  TRADE_COST,
  HERO_UNIT_RE,
  OPP_FACE_RE,
  AOE_TEXT_RE,
  num,
  matchesRef,
  isCoinLike,
  cardTextOf,
  costOf,
  manaGainOf,
  discountOf,
  windfuryGrantOf,
  normalizeAction,
  displayStep,
  maxAttacksOf,
  resolveTargetMinion,
  checkPointlessCoin,
} = require("./planValidatorHelpers");

/** 逐步仿真：失败时 steps 为空，绝不返回半成品。 */
function validatePlan({
  boardSnapshot = null,
  actions = [],
  cardIdIndex = null,
  cardTextIndex = null,
} = {}) {
  const snap = boardSnapshot || {};
  const me = snap.me || {};
  const opp = snap.opp || {};
  const hand = Array.isArray(me.hand) ? me.hand : [];
  const myBoard = Array.isArray(me.minions) ? me.minions : [];
  const myLocations = Array.isArray(me.locations) ? me.locations : [];
  // 只读浅拷贝，按步结算死亡随从。
  const oppBoard = (Array.isArray(opp.minions) ? opp.minions : []).map((m) => ({
    ...m,
    hp: Number(m.hp != null ? m.hp : (Number(m.health) || 0) - (Number(m.damage) || 0)),
    shield: Boolean(m.divineShield || m.shield),
    dead: false,
  }));
  const list = Array.isArray(actions) ? actions : [];
  const fail = (reason) => ({ ok: false, reason, steps: [], actions: [] });

  if (!list.length) return fail("第1步缺失：云端未给出可执行步骤");
  if (list.length > MAX_ACTIONS) return fail(`步骤过多：一次最多${MAX_ACTIONS}步`);

  const rawMana =
    snap.mana && snap.mana.avail != null
      ? snap.mana.avail
      : me.mana && me.mana.avail != null
        ? me.mana.avail
        : 0;
  let mana = Math.max(0, num(rawMana, 0));
  const initialMana = mana;
  let totalNonCoinSpent = 0;
  const maxMana = Math.max(
    mana,
    num(
      snap.mana && snap.mana.max != null
        ? snap.mana.max
        : me.mana && me.mana.total != null
          ? me.mana.total
          : mana,
      10
    )
  );
  let boardCount = myBoard.length + myLocations.length;
  const usedHand = new Set();
  const forgedHand = new Set();
  const usedAttack = new Map();
  const newSummons = new Map();
  const newLocations = new Map();
  const usedLocations = new Set();
  const usedCoin = { value: false };
  const windfuryGrants = new Map();
  const discounts = { nextSpell: 0, nextAny: 0, auraSpell: 0, auraAny: 0 };
  let heroPowerUsed = false;
  let boardTouched = false;
  let heroWeapon = me.weapon ? { ...me.weapon } : null;
  const steps = [];
  const keptActions = [];
  const grantLimitOf = (key, baseLim, canAct) => {
    if (!canAct) return baseLim;
    const g = Math.max(num(windfuryGrants.get(key), 0), num(windfuryGrants.get("*"), 0));
    return g > baseLim ? g : baseLim;
  };

  const findHandCard = (ref) => {
    const hits = hand.filter((c) => matchesRef(c, ref));
    return hits.find((c) => !usedHand.has(String(c.id))) || hits[0] || null;
  };

  const findLocation = (ref) => {
    const allLocs = [...myLocations, ...newLocations.values()];
    const hits = allLocs.filter((l) => matchesRef(l, ref));
    return hits.find((l) => !usedLocations.has(String(l.id || l.name))) || hits[0] || null;
  };

  const grantCoin = (stepNo) => {
    const coin = hand.find((c) => c && !usedHand.has(String(c.id)) && isCoinLike(c)) || null;
    if (!coin) return `第${stepNo}步费用不足：手里没有可用的硬币`;
    usedHand.add(String(coin.id));
    usedCoin.value = true;
    mana += 1;
    return "";
  };

  const checkExplicitTarget = (action, card, stepNo) => {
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
  };

  const activateLocation = (loc, action, stepNo) => {
    const locKey = String(loc.id || loc.name || action.ref);
    const locName = String(loc.name || action.ref);
    if (usedLocations.has(locKey)) {
      return fail(`第${stepNo}步重复启用地标：「${locName}」本回合已使用`);
    }
    if (loc.dormant) return fail(`第${stepNo}步非法地标：「${locName}」处于休眠，无法启用`);
    if (loc.ready === false || num(loc.cooldown, 0) > 0) {
      return fail(`第${stepNo}步非法地标：「${locName}」冷却中，本回合无法启用`);
    }
    if (loc.charges != null && num(loc.charges, 0) <= 0) {
      return fail(`第${stepNo}步非法地标：「${locName}」耐久已耗尽`);
    }
    usedLocations.add(locKey);
    boardTouched = true;
    steps.push(displayStep({ kind: "location", ref: action.ref }, { locationName: locName }));
    keptActions.push({ ...action, kind: "location", resolvedId: loc.id || locKey, resolvedName: locName, cost: 0 });
    return null;
  };

  for (let i = 0; i < list.length; i += 1) {
    const stepNo = i + 1;
    const action = normalizeAction(list[i], i);
    if (action.kind === "invalid") return fail(`第${stepNo}步格式错误：步骤必须是对象或中文命令`);

    if (action.kind === "location") {
      const loc = findLocation(action.ref);
      if (!loc) return fail(`第${stepNo}步非法地标：场上没有「${action.ref}」`);
      const err = activateLocation(loc, action, stepNo);
      if (err) return err;
      continue;
    }

    if (action.kind === "forge") {
      const card = findHandCard(action.ref);
      if (!card) return fail(`第${stepNo}步非法锻造：手牌中没有「${action.ref}」`);
      const cardName = String(card.name || action.ref);
      if (usedHand.has(String(card.id))) return fail(`第${stepNo}步非法锻造：「${cardName}」已在本次计划中使用`);
      if (forgedHand.has(String(card.id))) return fail(`第${stepNo}步重复锻造：「${cardName}」已锻造过`);
      if (action.useCoin) {
        const coinErr = grantCoin(stepNo);
        if (coinErr) return fail(coinErr);
      }
      if (mana < FORGE_COST) {
        return fail(`第${stepNo}步费用不足：剩余${mana}费无法锻造${FORGE_COST}费「${cardName}」`);
      }
      mana -= FORGE_COST;
      totalNonCoinSpent += FORGE_COST;
      forgedHand.add(String(card.id));
      steps.push(displayStep(action, { cardName }));
      keptActions.push({ ...action, resolvedId: card.id, resolvedName: cardName, cost: FORGE_COST });
      continue;
    }

    if (action.kind === "trade") {
      const card = findHandCard(action.ref);
      if (!card) return fail(`第${stepNo}步非法交易：手牌中没有「${action.ref}」`);
      const cardName = String(card.name || action.ref);
      if (usedHand.has(String(card.id))) return fail(`第${stepNo}步非法交易：「${cardName}」已在本次计划中使用`);
      if (me.deckCount != null && num(me.deckCount, 1) <= 0) {
        return fail(`第${stepNo}步非法交易：牌库已空，无法交易「${cardName}」`);
      }
      if (action.useCoin) {
        const coinErr = grantCoin(stepNo);
        if (coinErr) return fail(coinErr);
      }
      if (mana < TRADE_COST) {
        return fail(`第${stepNo}步费用不足：剩余${mana}费无法交易${TRADE_COST}费「${cardName}」`);
      }
      mana -= TRADE_COST;
      totalNonCoinSpent += TRADE_COST;
      usedHand.add(String(card.id));
      steps.push(displayStep(action, { cardName }));
      keptActions.push({ ...action, resolvedId: card.id, resolvedName: cardName, cost: TRADE_COST });
      continue;
    }

    if (action.kind === "play") {
      const card = findHandCard(action.ref);
      if (!card) {
        const loc = findLocation(action.ref);
        if (loc) {
          const err = activateLocation(loc, action, stepNo);
          if (err) return err;
          continue;
        }
        return fail(`第${stepNo}步非法出牌：手牌中没有「${action.ref}」`);
      }
      const cardName = String(card.name || action.ref);
      if (usedHand.has(String(card.id))) {
        return fail(`第${stepNo}步重复出牌：「${cardName}」已在本次计划中使用`);
      }
      const baseCost = costOf(card, action, cardIdIndex);
      const cardType = String(card.type || "").toUpperCase();
      const isSpell = cardType === "S";
      const appliedDiscount =
        discounts.auraAny +
        discounts.nextAny +
        (isSpell ? discounts.auraSpell + discounts.nextSpell : 0);
      const cost = baseCost == null ? null : Math.max(0, baseCost - appliedDiscount);
      const isCoin = isCoinLike(card);
      if (!isCoin && action.useCoin) {
        const coinErr = grantCoin(stepNo);
        if (coinErr) return fail(coinErr);
      }
      if (cost != null && mana < cost) {
        return fail(`第${stepNo}步费用不足：剩余${mana}费无法打出${cost}费「${cardName}」`);
      }
      const isMinion = cardType === "M";
      const isLocation = cardType === "L";
      const isWeapon = cardType === "W";
      if ((isMinion || isLocation) && boardCount >= MAX_BOARD) {
        return fail(`第${stepNo}步随从格子已满：场上已有${MAX_BOARD}个随从`);
      }
      const targetErr = checkExplicitTarget(action, card, stepNo);
      if (targetErr) return fail(targetErr);

      mana = Math.max(0, mana - (cost || 0));
      if (!isCoin && cost != null) totalNonCoinSpent += cost;
      discounts.nextAny = 0;
      if (isSpell) discounts.nextSpell = 0;
      usedHand.add(String(card.id));

      const mg = manaGainOf(card, cardTextIndex);
      if (mg.gain > 0) mana += mg.gain;
      if (mg.refresh > 0) mana = Math.min(Math.max(maxMana, mana), mana + mg.refresh);
      if (isCoin) usedCoin.value = true;

      const disc = discountOf(card, cardTextIndex);
      if (disc && disc.amount > 0) {
        if (disc.scope === "next_spell") discounts.nextSpell += disc.amount;
        else if (disc.scope === "next_any") discounts.nextAny += disc.amount;
        else if (disc.scope === "aura_spell") discounts.auraSpell += disc.amount;
        else if (disc.scope === "aura_any") discounts.auraAny += disc.amount;
      }
      const wfGrant = windfuryGrantOf(card, cardTextIndex);
      if (wfGrant > 0) {
        const wfTarget = action.target && !action.target.face && action.target.ref ? resolveTargetMinion(myBoard, action.target) : null;
        const wfKey = wfTarget ? String(wfTarget.id) : "*";
        windfuryGrants.set(wfKey, Math.max(num(windfuryGrants.get(wfKey), 0), wfGrant));
      }

      if (isMinion) {
        boardCount += 1;
        boardTouched = true;
        newSummons.set(String(card.id), {
          id: card.id,
          cardId: card.cardId,
          name: cardName,
          charge: Boolean(card.charge),
          rush: Boolean(card.rush),
          windfury: Boolean(card.windfury),
          megaWindfury: Boolean(card.megaWindfury),
          attacks: 0,
        });
      } else if (isLocation) {
        boardCount += 1;
        newLocations.set(String(card.id), {
          id: card.id,
          cardId: card.cardId,
          name: cardName,
          ready: true,
          cooldown: 0,
          charges: 2,
        });
      } else if (isWeapon) {
        boardTouched = true;
        heroWeapon = {
          name: cardName,
          atk: Math.max(1, num(card.atk, 1)),
          windfury: Boolean(card.windfury),
          megaWindfury: Boolean(card.megaWindfury),
        };
      } else if (isSpell) {
        boardTouched = true;
      }
      steps.push(displayStep(action, { cardName }));
      keptActions.push({ ...action, resolvedId: card.id, resolvedName: cardName, cost });
      continue;
    }

    if (action.kind === "attack") {
      const attackerRef = action.ref || action.name;
      const isHero = HERO_UNIT_RE.test(attackerRef);
      let attacker = null;
      let summon = null;
      let attackerKey = "hero";

      if (isHero) {
        if (me.dormant || me.frozen || me.cantAttack || me.ready === false) {
          return fail(`第${stepNo}步非法攻击：「我方英雄」本回合无法攻击`);
        }
        const heroAtk = num(me.atk, 0) || (heroWeapon ? num(heroWeapon.atk, 1) : 0);
        if (heroAtk <= 0 && !boardTouched && (me.atk != null || heroWeapon === null)) {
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
          victim.hp -= a && a.poisonous ? victim.hp : num(a && a.atk, 0);
          if (victim.hp <= 0) victim.dead = true;
        }
      }
      usedAttack.set(attackerKey, num(usedAttack.get(attackerKey), 0) + 1);
      const attackerName = isHero ? "我方英雄" : (attacker && attacker.name) || action.name || attackerRef;
      const targetName = victim ? victim.name || target.ref : target.ref;
      steps.push(displayStep(action, { attackerName, targetName }));
      keptActions.push({ ...action, resolvedId: attackerKey, targetFace: toFace });
      continue;
    }

    if (heroPowerUsed || (me.heroPower && me.heroPower.ready === false)) {
      return fail(`第${stepNo}步非法英雄技能：英雄技能本回合已用过`);
    }
    const heroCost = num(me.heroPower && me.heroPower.cost, DEFAULT_HERO_POWER_COST);
    if (mana < heroCost) {
      return fail(`第${stepNo}步费用不足：剩余${mana}费无法使用${heroCost}费英雄技能`);
    }
    const hpTargetErr = checkExplicitTarget(action, null, stepNo);
    if (hpTargetErr) return fail(hpTargetErr);
    mana -= heroCost;
    totalNonCoinSpent += heroCost;
    heroPowerUsed = true;
    boardTouched = true;
    steps.push("点英雄技能");
    keptActions.push({ ...action, cost: heroCost });
  }

  const coinErr = checkPointlessCoin({
    initialMana,
    totalNonCoinSpent,
    usedCoin: usedCoin.value,
    keptActions,
    hand,
    myBoard,
    cardTextIndex,
  });
  if (coinErr) return fail(coinErr);

  return { ok: true, reason: "", steps, actions: keptActions };
}

module.exports = {
  MAX_ACTIONS,
  MAX_BOARD,
  DEFAULT_HERO_POWER_COST,
  FORGE_COST,
  TRADE_COST,
  normalizeAction,
  displayStep,
  validatePlan,
};
