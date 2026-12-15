"use strict";

/**
 * 萨满「兆示奥拉基尔」战斗与站位单点规则（纯 Node/JS，零 Electron）。
 *
 * - 兆示加攻档位：优先读场上附魔 CATA_153e 或士兵 CATA_565t 的 scriptDataNum1；
 *   无场上实测值时按本局兆示次数推导：0–1 次 +1、2–3 次 +2、>=4 次 +4。
 * - 空位边界：
 *   * 随从战吼兆示（如奥卓克希昂 CATA_497）：需场上 <= 5 占格（留本体 + 士兵 2 格），
 *     放在可攻随从左侧提供 +N 攻（风怒按可攻击次数倍率算）。
 *   * 法术兆示：需场上 <= 6 占格（留士兵 1 格），士兵召在最右，
 *     若最右占格是可攻随从则提供 +N 攻（风怒按倍率算）。
 */

const { normalizeCardId } = require("./constants");
const { getCardEffectText } = require("./cardTextIndex");

const HERALD_SOLDIER_ID = "CATA_565T";
const HERALD_ENCHANT_ID = "CATA_153E";
const HERALD_SOLDIER_NAME = "奥拉基尔的士兵";
const KNOWN_HERALD_MINION_IDS = new Set(["CATA_497", "CATA_565"]);
const KNOWN_HERALD_MINION_NAMES = new Set(["奥卓克希昂", "天空之墙哨兵"]);
const SHAMAN_HP_IDS = new Set(["HERO_02BP", "JAIL_800HP2"]);
const SHAMAN_HP_NAMES = new Set(["图腾召唤", "兹伊的力量"]);

function num(v, d = 0) {
  if (v == null || v === "") return d;
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function normId(v) {
  return normalizeCardId(v).toUpperCase();
}

function heraldBonusFromCount(count) {
  const c = Math.max(0, num(count));
  if (c >= 4) return 4;
  if (c >= 2) return 2;
  return 1;
}

function detectShamanContext(source) {
  if (!source || typeof source !== "object") return true;
  const me = source.me || {};
  const hero = source.friendlyHero || {};
  const cls = String(hero.classEnum || me.classEnum || "").trim().toUpperCase();
  const hp = source.friendlyHeroPower || me.heroPower || {};
  const hpId = normId(hp.cardId);
  const hpName = String(hp.name || hp.entityName || "").trim();
  if (SHAMAN_HP_IDS.has(hpId) || SHAMAN_HP_NAMES.has(hpName)) return true;

  const minions = source.friendlyMinions || me.minions || [];
  const hand = source.friendlyHand || source.hand || me.hand || [];
  const hasHeraldMarker =
    num(source.heraldCount || me.heraldCount) > 0 ||
    num(source.heraldAtkBonus || me.heraldAtkBonus) > 0 ||
    [...minions, ...hand].some((u) => {
      if (!u) return false;
      const id = normId(u.cardId);
      const name = String(u.name || u.entityName || "").trim();
      return (
        id === HERALD_SOLDIER_ID ||
        id === HERALD_ENCHANT_ID ||
        KNOWN_HERALD_MINION_IDS.has(id) ||
        name === HERALD_SOLDIER_NAME ||
        KNOWN_HERALD_MINION_NAMES.has(name)
      );
    });
  if (hasHeraldMarker) return true;
  if (cls && cls !== "SHAMAN") return false;
  return true;
}

function resolveHeraldState(source) {
  if (!source || typeof source !== "object") {
    return { count: 0, atkBonus: 1, isShamanContext: true };
  }
  if (source.herald && typeof source.herald === "object" && source.herald.atkBonus > 0) {
    return { ...source.herald };
  }
  const me = source.me || {};
  const isShamanContext = detectShamanContext(source);
  const explicitBonus = Math.max(num(source.heraldAtkBonus), num(me.heraldAtkBonus));
  const explicitCount = Math.max(num(source.heraldCount), num(me.heraldCount));

  let liveBonus = explicitBonus;
  const minions = Array.isArray(source.friendlyMinions)
    ? source.friendlyMinions
    : Array.isArray(me.minions)
      ? me.minions
      : [];
  const enchGroups = [
    source.friendlyEnchantments,
    source.enchantments,
    me.enchantments,
    source.friendlyHero && source.friendlyHero.enchantments,
  ];
  for (const list of enchGroups) {
    if (!Array.isArray(list)) continue;
    for (const en of list) {
      if (!en) continue;
      if (normId(en.cardId) === HERALD_ENCHANT_ID) {
        liveBonus = Math.max(liveBonus, num(en.scriptDataNum1));
      }
    }
  }

  let soldierOnBoard = 0;
  for (const m of minions) {
    if (!m) continue;
    const mid = normId(m.cardId);
    const mName = String(m.name || m.entityName || "").trim();
    if (mid === HERALD_SOLDIER_ID || mName === HERALD_SOLDIER_NAME) {
      soldierOnBoard += 1;
      liveBonus = Math.max(liveBonus, num(m.scriptDataNum1));
    }
    if (Array.isArray(m.enchantments)) {
      for (const en of m.enchantments) {
        if (en && normId(en.cardId) === HERALD_ENCHANT_ID) {
          liveBonus = Math.max(liveBonus, num(en.scriptDataNum1));
        }
      }
    }
  }

  const count = explicitCount > 0 ? explicitCount : soldierOnBoard;
  const fromCount = heraldBonusFromCount(count);
  const atkBonus = liveBonus > 0 ? Math.max(liveBonus, count > 0 ? fromCount : 0) : fromCount;
  return { count, atkBonus, isShamanContext };
}

function cardKind(card, cardIdIndex) {
  if (!card) return "";
  const raw = String(card.type || card.cardType || "").toUpperCase();
  if (raw === "M" || raw === "MINION") return "minion";
  if (raw === "S" || raw === "SPELL") return "spell";
  if (raw === "W" || raw === "WEAPON" || raw === "L" || raw === "LOCATION" || raw === "H" || raw === "HERO") {
    return "other";
  }
  const id = String(card.cardId || "").trim();
  const meta =
    id && cardIdIndex && typeof cardIdIndex.get === "function"
      ? cardIdIndex.get(id) || cardIdIndex.get(normalizeCardId(id))
      : null;
  const mt = String((meta && meta.type) || "").toUpperCase();
  if (mt === "M" || mt === "MINION") return "minion";
  if (mt === "S" || mt === "SPELL") return "spell";
  return mt ? "other" : "";
}

function classifyHeraldCard(card, cardIdIndex = null, cardTextIndex = null, context = null) {
  if (!card) return null;
  if (context && context.herald && context.herald.isShamanContext === false) return null;
  if (context && !context.herald && !detectShamanContext(context)) return null;

  const id = normId(card.cardId);
  const name = String(card.name || card.entityName || "").trim();
  if (id === HERALD_SOLDIER_ID || name === HERALD_SOLDIER_NAME) return null;

  const kind = cardKind(card, cardIdIndex);
  if (kind === "other") return null;

  if (KNOWN_HERALD_MINION_IDS.has(id) || KNOWN_HERALD_MINION_NAMES.has(name)) {
    return kind === "spell" ? { kind: "spell" } : { kind: "minion" };
  }

  const rawText = String(card.text || "") || getCardEffectText(card.cardId, cardTextIndex);
  if (!rawText) return null;
  const clean = rawText
    .replace(/（兆示：[^）]*）/g, "")
    .replace(/(?:每当|当|如果)[^。；，]*?兆示[^。；]*/g, "");
  if (!/兆示/.test(clean)) return null;

  if (kind === "spell") return { kind: "spell" };
  if (/亡语[^。]*兆示/.test(clean) && !/战吼[^。]*兆示/.test(clean)) return null;
  return { kind: "minion" };
}

function pickHeraldMinionTarget(attackers, { includeNonFace = false } = {}) {
  const list = Array.isArray(attackers) ? attackers : [];
  let best = null;
  for (const a of list) {
    if (!a || a.isHero) continue;
    if (a.hp != null && num(a.hp) <= 0) continue;
    const rem = num(a.rem);
    if (rem <= 0) continue;
    if (!includeNonFace && a.canHitFace === false) continue;
    if (!best || rem > num(best.rem)) best = a;
  }
  return best;
}

function findRightmostMinion(minions, locations = []) {
  const alive = (Array.isArray(minions) ? minions : []).filter(
    (m) => m && (m.hp != null ? num(m.hp) > 0 : Math.max(0, num(m.health) - num(m.damage)) > 0)
  );
  if (!alive.length) return null;
  const ordered = alive.slice().sort((a, b) => num(a.pos || a.zonePos) - num(b.pos || b.zonePos));
  const rightmost = ordered[ordered.length - 1];
  const rPos = num(rightmost.pos || rightmost.zonePos);
  if (rPos > 0 && Array.isArray(locations)) {
    const blockedByLoc = locations.some((l) => l && num(l.pos || l.zonePos) > rPos);
    if (blockedByLoc) return null;
  }
  return rightmost;
}

function formatHeraldStep(name, kind, targetName, atkBonus) {
  const bonus = Math.max(1, num(atkBonus, 1));
  if (kind === "spell") {
    return `打出 ${name}（最右召兆示士兵给 ${targetName} +${bonus}攻）`;
  }
  return `打出 ${name}（放在 ${targetName} 左侧，兆示士兵+${bonus}攻）`;
}

function formatOmenBrief(atkBonus = 1) {
  const bonus = Math.max(1, num(atkBonus, 1));
  if (bonus >= 4) return `兆示：召奥拉基尔的士兵，相邻+${bonus}攻（已满级）`;
  if (bonus >= 2) return `兆示：召奥拉基尔的士兵，相邻+${bonus}攻，兆示4次升级`;
  return "兆示：召奥拉基尔的士兵，相邻+1攻，兆示2次升级";
}

function computeBestHeraldFaceGain(boardSnapshot, cardTextIndex = null) {
  const snap = boardSnapshot || {};
  const me = snap.me || {};
  const herald = resolveHeraldState(snap);
  if (!herald.isShamanContext) return 0;

  const minions = Array.isArray(me.minions) ? me.minions : [];
  const locations = Array.isArray(me.locations) ? me.locations : [];
  const usedSlots = minions.length + locations.length;
  const freeSlots = Math.max(0, 7 - usedSlots);
  const availMana = Math.max(0, num(snap.mana && snap.mana.avail));
  const hand = Array.isArray(me.hand) ? me.hand : [];
  if (!hand.length || freeSlots <= 0) return 0;

  const faceAttackers = minions.filter((m) => m && num(m.hp, 1) > 0 && num(m.rem) > 0 && m.canHitFace !== false);
  const minionTarget = pickHeraldMinionTarget(faceAttackers);
  const rightMinion = findRightmostMinion(minions, locations);
  const rightCanFace = rightMinion && num(rightMinion.rem) > 0 && rightMinion.canHitFace !== false;

  const items = [];
  for (const c of hand) {
    if (!c) continue;
    const info = classifyHeraldCard(c, null, cardTextIndex, snap);
    if (!info) continue;
    const cost = num(c.cost, 99);
    if (cost > availMana) continue;
    if (info.kind === "minion" && minionTarget) {
      items.push({ kind: "minion", cost, slots: 2, gain: herald.atkBonus * num(minionTarget.rem, 1) });
    } else if (info.kind === "spell" && rightCanFace) {
      items.push({ kind: "spell", cost, slots: 1, gain: herald.atkBonus * num(rightMinion.rem, 1) });
    }
  }
  if (!items.length) return 0;

  let best = 0;
  function dfs(idx, remMana, remSlots, spellUsed, curGain) {
    if (curGain > best) best = curGain;
    if (idx >= items.length) return;
    const it = items[idx];
    if (it.cost <= remMana && it.slots <= remSlots && !(it.kind === "spell" && spellUsed)) {
      dfs(idx + 1, remMana - it.cost, remSlots - it.slots, spellUsed || it.kind === "spell", curGain + it.gain);
    }
    dfs(idx + 1, remMana, remSlots, spellUsed, curGain);
  }
  dfs(0, availMana, freeSlots, false, 0);
  return best;
}

module.exports = {
  HERALD_SOLDIER_ID,
  HERALD_ENCHANT_ID,
  HERALD_SOLDIER_NAME,
  KNOWN_HERALD_MINION_IDS,
  KNOWN_HERALD_MINION_NAMES,
  heraldBonusFromCount,
  resolveHeraldState,
  classifyHeraldCard,
  pickHeraldMinionTarget,
  findRightmostMinion,
  formatHeraldStep,
  formatOmenBrief,
  computeBestHeraldFaceGain,
};
