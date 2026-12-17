"use strict";

/**
 * D83 `full` 自由规划存在性校验（纯 Node，零 Electron）。
 *
 * 拦截模型在无随从可攻或手牌无此牌时凭空编造的攻击/出牌幻觉（如空场输出
 * 「两个 3/3 元素 -> 9/7」），并放行本回合先打武器或突袭/冲锋牌后的合法攻击。
 */

const { getCardEffectText } = require("./cardTextIndex");
const { isCoinCard } = require("./constants");

const PLAY_STEP_RE = /^(?:打出|使用|挂任务[:：]?)\s*(.+)$/;
const ALL_FACE_RE = /^(?:场上)?全员(?:打脸|走脸)|^(?:走脸|打脸)$/;
const ATTACK_VERB_RE = /^(.+?)\s*(?:攻击|撞|白吃|剧毒吃掉|吃掉|换掉|解掉|解|打)\s*(?:敌方\s*)?(.+)$/;
const ARROW_RE = /^(.+?)\s*(?:->|→)\s*(.+)$/;
const HERO_TOKEN_RE = /^(?:我方)?(?:英雄|本体|武器)$/;

function cleanName(raw) {
  return String(raw || "")
    .replace(/[（(][^）)]*[）)]/g, "")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanAttackerName(raw) {
  return cleanName(raw)
    .replace(/^我方\s*/, "")
    .replace(/^(?:至少)?(?:[一二两三四五六七八九十\d]+个\s*)/, "")
    .replace(/^\d+\/\d+\s*/, "")
    .trim();
}

function namesMatch(a, b) {
  const na = cleanName(a).toLowerCase();
  const nb = cleanName(b).toLowerCase();
  if (!na || !nb) return false;
  return na === nb || (na.length >= 2 && nb.includes(na)) || (nb.length >= 2 && na.includes(nb));
}

function findMatchingHandCard(cand, hand) {
  const cleaned = cleanName(cand);
  if (!cleaned) return null;
  if (/幸运币/.test(cleaned)) {
    const coin = hand.find((c) => c && isCoinCard(c));
    if (coin) return coin;
  }
  return hand.find((c) => c && namesMatch(cleaned, c.name || c.cardId)) || null;
}

function canMinionAttack(m) {
  if (!m) return false;
  if (m.canAttack === true) return Number(m.atk) > 0;
  return (
    Number(m.atk) > 0 &&
    !m.exhausted &&
    !m.cantAttack &&
    !m.frozen &&
    m.ready !== false &&
    m.canAttack !== false &&
    (m.rem == null || Number(m.rem) > 0)
  );
}

function canHeroAttack(me) {
  if (!me) return false;
  const atk = Number(me.atk) > 0 || (me.weapon && Number(me.weapon.atk) > 0);
  if (!atk) return false;
  return (
    !me.exhausted &&
    !me.cantAttack &&
    !me.frozen &&
    me.ready !== false &&
    (me.rem == null || Number(me.rem) > 0)
  );
}

function validateFullSteps(steps, boardSnapshot, { cardTextIndex = null } = {}) {
  if (!Array.isArray(steps) || !steps.length || !boardSnapshot || !boardSnapshot.me) {
    return { ok: true, reason: "" };
  }
  const me = boardSnapshot.me;
  const hand = Array.isArray(me.hand) ? me.hand : [];
  const attackable = (Array.isArray(me.minions) ? me.minions : []).filter(canMinionAttack);
  const heroReady = canHeroAttack(me);
  const weaponName = me.weapon && me.weapon.name ? cleanName(me.weapon.name) : "";

  let playedWeapon = false;
  let playedRushOrCharge = false;

  for (const raw of steps) {
    const step = String(raw || "").replace(/\s+/g, " ").trim();
    if (!step) continue;

    const playMatch = step.match(PLAY_STEP_RE);
    if (playMatch) {
      const target = playMatch[1];
      if (/英雄技能/.test(target)) continue;
      const hit = findMatchingHandCard(target, hand);
      if (!hit) return { ok: false, reason: "full_hallucination" };
      if (String(hit.type || "").toUpperCase() === "W") playedWeapon = true;
      const text = getCardEffectText(hit.cardId, cardTextIndex);
      if (hit.rush || hit.charge || /突袭|冲锋/.test(text)) playedRushOrCharge = true;
      continue;
    }

    if (/^(?:点|使用)?英雄技能|^(?:启用地标|锻造|交易)\s+/.test(step)) continue;

    if (ALL_FACE_RE.test(step)) {
      if (!attackable.length && !heroReady && !playedWeapon && !playedRushOrCharge) {
        return { ok: false, reason: "full_hallucination" };
      }
      continue;
    }

    const atkMatch = step.match(ATTACK_VERB_RE) || step.match(ARROW_RE);
    if (!atkMatch) continue;
    const attacker = cleanAttackerName(atkMatch[1]);
    if (!attacker) continue;

    if (HERO_TOKEN_RE.test(attacker) || (weaponName && namesMatch(attacker, weaponName))) {
      if (!heroReady && !playedWeapon) return { ok: false, reason: "full_hallucination" };
      continue;
    }

    if (playedRushOrCharge) continue;
    const isHandSpell = hand.some(
      (c) =>
        c &&
        (String(c.type || "").toUpperCase() === "S" || String(c.cardType || "").toUpperCase() === "SPELL") &&
        namesMatch(attacker, c.name || c.cardId)
    );
    if (isHandSpell) continue;
    const minionOk = attackable.some((m) => namesMatch(attacker, m.name || m.cardId));
    if (!minionOk) return { ok: false, reason: "full_hallucination" };
  }

  return { ok: true, reason: "" };
}

module.exports = { validateFullSteps };
