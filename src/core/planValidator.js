"use strict";

/**
 * D87：云端自由规划的本地规则校验器。
 *
 * 云端只出主意，不能真动手：这里按当前快照逐步仿真一次，任何一步非法就
 * 整条判废，并返回一句精确中文原因给纠错 Prompt。校验只看「能不能这么做」，
 * 不评判战术好不好——战术分歧交给 D83 裁判 / D87 自由规划。
 */

const { lookupCardMeta } = require("./cardMeta");

const MAX_ACTIONS = 6;
const MAX_BOARD = 7;
const DEFAULT_HERO_POWER_COST = 2;

function num(value, fallback = 0) {
  if (value == null || value === "") return fallback;
  const v = Number(value);
  return Number.isFinite(v) ? v : fallback;
}

function label(value, fallback = "") {
  const s = String(value == null ? "" : value).trim();
  return s || fallback;
}

function refOf(action, keys = ["entityId", "id", "cardId", "name", "target"]) {
  for (const key of keys) {
    const v = action && action[key];
    if (v != null && String(v).trim() !== "") return String(v).trim();
  }
  return "";
}

function sameRef(candidate, ref) {
  if (!ref) return false;
  const keys = ["id", "entityId", "cardId", "name", "card", "entityName"];
  return keys.some((k) => {
    const v = candidate && candidate[k];
    return v != null && String(v).trim() === String(ref).trim();
  });
}

function findUnused(list, ref, usedSet) {
  if (!ref) return null;
  const hits = (Array.isArray(list) ? list : []).filter((item) => sameRef(item, ref));
  return hits.find((item) => !usedSet.has(String(item.id))) || hits[0] || null;
}

function costOf(card, action, cardIdIndex) {
  const direct = num(card && card.cost, NaN);
  if (Number.isFinite(direct)) return direct;
  const given = num(action && action.cost, NaN);
  if (Number.isFinite(given)) return Math.max(0, given);
  const meta = lookupCardMeta(
    String((card && card.cardId) || ""),
    cardIdIndex,
    String((card && card.name) || "")
  );
  return meta && Number.isFinite(meta.numericCost) && meta.numericCost < 999
    ? meta.numericCost
    : null;
}

function normalizeKind(raw) {
  const s = String(raw == null ? "" : raw).trim().toLowerCase();
  if (/^(?:hero|hero_power|heropower|技能|英雄技能)$/.test(s)) return "hero_power";
  if (/^(?:attack|攻击|撞|解)$/.test(s)) return "attack";
  return "play";
}

/** 文本步骤只做最小兼容；生产 Prompt 要求结构化 JSON。 */
function normalizeTarget(raw) {
  if (raw == null) return null;
  if (typeof raw === "object") {
    const ref = refOf(raw, ["entityId", "id", "cardId", "name", "target"]);
    const face =
      raw.face === true ||
      /^(?:face|hero|脸|对方英雄|敌方英雄)$/i.test(String(ref).trim());
    return ref ? { ref, face } : null;
  }
  const ref = String(raw).trim();
  if (!ref) return null;
  return { ref, face: /^(?:face|hero|脸|对方英雄|敌方英雄)$/i.test(ref) };
}

function normalizeAction(raw, index) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const kind = normalizeKind(raw.kind || raw.type || raw.action);
    return {
      kind,
      ref: refOf(raw),
      target: normalizeTarget(raw.target),
      useCoin: Boolean(raw.useCoin),
      name: label(raw.name || raw.cardName || raw.attacker || raw.entityName, ""),
      reason: label(raw.reason, ""),
    };
  }
  const text = label(raw, "");
  if (!text) return { kind: "invalid", index, ref: "", target: null, reason: "" };
  if (/英雄技能/.test(text)) return { kind: "hero_power", ref: "英雄技能", target: { ref: "face", face: true }, reason: "" };
  const atk = text.match(/^(.+?)\s*(?:解|撞|攻击|打)\s*(.+)$/);
  if (atk) {
    return {
      kind: "attack",
      ref: atk[1].trim(),
      target: { ref: atk[2].trim(), face: /^(?:脸|英雄)$/.test(atk[2].trim()) },
      reason: "",
    };
  }
  return { kind: "play", ref: text, target: null, useCoin: false, reason: "" };
}

function displayStep(action, refs) {
  if (action.kind === "hero_power") return "点英雄技能";
  if (action.kind === "attack") {
    const target = action.target && action.target.face ? "脸" : refs.targetName || action.target?.ref || "目标";
    return `${refs.attackerName || action.ref} 攻击 ${target}`;
  }
  return `打出 ${refs.cardName || action.ref}`;
}

/**
 * 逐步骤仿真校验。返回：
 *   `{ok, reason, steps, actions}` —— 失败时 `steps` 为空，绝不返回半成品。
 */
function validatePlan({
  boardSnapshot = null,
  actions = [],
  cardIdIndex = null,
} = {}) {
  const snap = boardSnapshot || {};
  const me = snap.me || {};
  const opp = snap.opp || {};
  const hand = Array.isArray(me.hand) ? me.hand : [];
  const myBoard = Array.isArray(me.minions) ? me.minions : [];
  const oppBoard = Array.isArray(opp.minions) ? opp.minions : [];
  const list = Array.isArray(actions) ? actions : [];
  const fail = (reason) => ({ ok: false, reason, steps: [], actions: [] });

  if (!list.length) return fail("第1步缺失：云端未给出可执行步骤");
  if (list.length > 6) return fail("步骤过多：一次最多6步");

  let mana = num((snap.mana && snap.mana.avail) || (me.mana && me.mana.avail), 0);
  let boardCount = myBoard.length;
  const usedHand = new Set();
  const usedAttack = new Map();
  const newSummons = new Map();
  const usedCoin = { value: false };
  let heroPowerUsed = false;
  const steps = [];
  const keptActions = [];

  const coinCard = () =>
    hand.find(
      (c) =>
        c &&
        !usedHand.has(String(c.id)) &&
        (c.isCoin || c.isCoinCard || /幸运币|硬币/.test(String(c.name || "")))
    ) || null;

  const grantCoin = (stepNo) => {
    const coin = coinCard();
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

    if (action.kind === "play") {
      const candidates = hand.filter(
        (c) =>
          String(c.id) === action.ref ||
          String(c.cardId) === action.ref ||
          String(c.name || "") === action.ref
      );
      const card = candidates.find((c) => !usedHand.has(String(c.id))) || candidates[0];
      if (!card) return fail(`第${stepNo}步非法出牌：手牌中没有「${action.ref}」`);
      const cardName = String(card.name || action.ref);
      if (usedHand.has(String(card.id))) {
        return fail(`第${stepNo}步重复出牌：「${cardName}」已在本次计划中使用`);
      }
      const cost = costOf(card, action, cardIdIndex);
      const isCoin = Boolean(card.isCoin || card.isCoinCard || /幸运币|硬币/.test(cardName));
      if (!isCoin && action.useCoin) {
        const coinErr = grantCoin(stepNo);
        if (coinErr) return fail(coinErr);
      }
      if (cost != null && mana < cost) {
        return fail(`第${stepNo}步费用不足：剩余${mana}费无法打出${cost}费「${cardName}」`);
      }
      const isMinion = String(card.type || "").toUpperCase() === "M";
      if (isMinion && boardCount >= MAX_BOARD) {
        return fail(`第${stepNo}步随从格子已满：场上已有${MAX_BOARD}个随从`);
      }
      mana = Math.max(0, mana - (cost || 0));
      usedHand.add(String(card.id));
      if (isCoin) {
        mana += 1;
        usedCoin.value = true;
      }
      if (isMinion) {
        boardCount += 1;
        newSummons.set(String(card.id), {
          name: cardName,
          charge: Boolean(card.charge),
          rush: Boolean(card.rush),
          attacks: 0,
        });
      }
      steps.push(displayStep(action, { cardName }));
      keptActions.push({ ...action, resolvedId: card.id, resolvedName: cardName, cost });
      continue;
    }

    if (action.kind === "attack") {
      const attackerRef = action.ref || action.name;
      const isHero = /^(?:英雄|我方英雄|脸)$/.test(attackerRef);
      const attacker = isHero
        ? null
        : myBoard.find(
            (m) =>
              String(m.id) === attackerRef ||
              String(m.cardId) === attackerRef ||
              String(m.name || "") === attackerRef
          ) ||
          hand
            .map((c) => newSummons.get(String(c.id)))
            .find((s) => s && s.name === attackerRef);
      const attackerKey = isHero ? "hero" : String(attacker && (attacker.id || attacker.name || attackerRef));
      if (!isHero && !attacker) {
        return fail(`第${stepNo}步非法攻击：场上没有「${attackerRef}」`);
      }
      const summon =
        (attacker && newSummons.get(String(attacker.id))) ||
        [...newSummons.values()].find((s) => s.name === attackerRef);
      const rem = summon ? 99 : attacker && attacker.rem != null ? num(attacker.rem, 0) : 1;
      const maxAttacks = attacker && (attacker.windfury || attacker.megaWindfury) ? 2 : 1;
      const already = num(usedAttack.get(attackerKey), 0);
      const limit = summon ? maxAttacks : Math.min(maxAttacks, rem);
      if (already >= limit) {
        return fail(`第${stepNo}步重复攻击：「${attackerRef}」本回合攻击次数已用完`);
      }
      if (!summon && (!attacker || rem <= 0 || attacker.ready === false)) {
        return fail(`第${stepNo}步非法攻击：「${attackerRef}」本回合无法攻击`);
      }

      const target = action.target;
      if (!target || !target.ref) {
        return fail(`第${stepNo}步目标不明：请写出对方英雄或随从名`);
      }
      const taunts = oppBoard.filter((m) => m && m.taunt);
      const toFace = target.face || /^(?:脸|英雄|对方英雄|敌方英雄)$/.test(target.ref);
      if (toFace) {
        if (summon && !summon.charge) {
          return fail(`第${stepNo}步非法目标：「${attackerRef}」刚上场且无冲锋，不能打脸`);
        }
        if (!isHero && attacker && attacker.canHitFace === false) {
          return fail(`第${stepNo}步非法目标：「${attackerRef}」本回合不能打脸`);
        }
        if (taunts.length) {
          return fail(`第${stepNo}步非法目标：对手场上有嘲讽随从，无法直接打脸`);
        }
      } else {
        if (summon && !summon.charge && !summon.rush) {
          return fail(`第${stepNo}步非法攻击：「${attackerRef}」刚上场且无突袭，不能攻击随从`);
        }
        const victim = oppBoard.find(
          (m) =>
            String(m.id) === target.ref ||
            String(m.cardId) === target.ref ||
            String(m.name || "") === target.ref
        );
        if (!victim) {
          return fail(`第${stepNo}步非法目标：对手场上没有「${target.ref}」`);
        }
        if (victim.stealth) {
          return fail(`第${stepNo}步非法目标：「${target.ref}」处于潜行，无法被指向`);
        }
        if (taunts.length && !victim.taunt) {
          return fail(`第${stepNo}步非法目标：对手有嘲讽，必须先攻击「${taunts[0].name || taunts[0].id}」`);
        }
      }
      usedAttack.set(attackerKey, already + 1);
      const attackerName = (attacker && attacker.name) || action.name || attackerRef;
      steps.push(displayStep(action, { attackerName, targetName: target.ref }));
      keptActions.push({ ...action, resolvedId: attackerKey, targetFace: toFace });
      continue;
    }

    if (heroPowerUsed) {
      return fail(`第${stepNo}步非法英雄技能：英雄技能本回合已用过`);
    }
    if (me.heroPower && me.heroPower.ready === false) {
      return fail(`第${stepNo}步非法英雄技能：英雄技能本回合已用过`);
    }
    const heroCost = num(me.heroPower && me.heroPower.cost, DEFAULT_HERO_POWER_COST);
    if (mana < heroCost) {
      return fail(`第${stepNo}步费用不足：剩余${mana}费无法使用${heroCost}费英雄技能`);
    }
    mana -= heroCost;
    heroPowerUsed = true;
    steps.push("点英雄技能");
    keptActions.push({ ...action, cost: heroCost });
  }

  return { ok: true, reason: "", steps, actions: keptActions };
}

module.exports = {
  MAX_ACTIONS,
  MAX_BOARD,
  DEFAULT_HERO_POWER_COST,
  normalizeAction,
  displayStep,
  validatePlan,
};
