"use strict";

/** D87：按快照逐步仿真校验云端规划，只看能否执行，不评判战术优劣。 */

const {
  MAX_ACTIONS,
  MAX_BOARD,
  DEFAULT_HERO_POWER_COST,
  FORGE_COST,
  TRADE_COST,
  num,
  matchesRef,
  isCoinLike,
  costOf,
  manaGainOf,
  discountOf,
  windfuryGrantOf,
  normalizeAction,
  displayStep,
  resolveTargetMinion,
  checkPointlessCoin,
} = require("./planValidatorHelpers");
const {
  checkExplicitTarget,
  activateLocation,
  applyCardEffect,
  runAttackStep,
} = require("./planValidatorRules");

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
  let weaponPlayed = false;
  const steps = [];
  const keptActions = [];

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

  for (let i = 0; i < list.length; i += 1) {
    const stepNo = i + 1;
    const action = normalizeAction(list[i], i);
    if (action.kind === "invalid") return fail(`第${stepNo}步格式错误：步骤必须是对象或中文命令`);

    if (action.kind === "location") {
      const loc = findLocation(action.ref);
      if (!loc) return fail(`第${stepNo}步非法地标：场上没有「${action.ref}」`);
      const locRes = activateLocation({ usedLocations, fail }, loc, action, stepNo);
      if (locRes.error) return locRes.error;
      boardTouched = true;
      steps.push(locRes.step);
      keptActions.push(locRes.keptAction);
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
          const locRes = activateLocation({ usedLocations, fail }, loc, action, stepNo);
          if (locRes.error) return locRes.error;
          boardTouched = true;
          steps.push(locRes.step);
          keptActions.push(locRes.keptAction);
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
      const targetErr = checkExplicitTarget(action, card, stepNo, oppBoard, myBoard, cardTextIndex);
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
        weaponPlayed = true;
        heroWeapon = {
          name: cardName,
          atk: Math.max(1, num(card.atk, 1)),
          windfury: Boolean(card.windfury),
          megaWindfury: Boolean(card.megaWindfury),
        };
      } else if (isSpell) {
        boardTouched = true;
      }
      applyCardEffect({ card, cardType, action, oppBoard, cardTextIndex });
      steps.push(displayStep(action, { cardName }));
      keptActions.push({ ...action, resolvedId: card.id, resolvedName: cardName, cost });
      continue;
    }

    if (action.kind === "attack") {
      const attackErr = runAttackStep(
        {
          me,
          heroWeapon,
          weaponPlayed,
          boardTouched,
          usedAttack,
          myBoard,
          newSummons,
          windfuryGrants,
          oppBoard,
          fail,
          steps,
          keptActions,
        },
        action,
        stepNo
      );
      if (attackErr) return attackErr;
      continue;
    }

    if (heroPowerUsed || (me.heroPower && me.heroPower.ready === false)) {
      return fail(`第${stepNo}步非法英雄技能：英雄技能本回合已用过`);
    }
    const heroCost = num(me.heroPower && me.heroPower.cost, DEFAULT_HERO_POWER_COST);
    if (mana < heroCost) {
      return fail(`第${stepNo}步费用不足：剩余${mana}费无法使用${heroCost}费英雄技能`);
    }
    const hpTargetErr = checkExplicitTarget(action, null, stepNo, oppBoard, myBoard, cardTextIndex);
    if (hpTargetErr) return fail(hpTargetErr);
    mana -= heroCost;
    totalNonCoinSpent += heroCost;
    heroPowerUsed = true;
    boardTouched = true;
    applyCardEffect({
      card: me.heroPower || {},
      cardType: "S",
      action,
      oppBoard,
      cardTextIndex,
      isHeroPower: true,
    });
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
  validatePlan,
};
