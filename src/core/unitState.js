"use strict";

// 随从状态与战斗词条单点判定（纯 Node 零 Electron）。

const isObj = (v) => Boolean(v && typeof v === "object" && !Array.isArray(v));
const num = (v, d = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};

function hpOf(m, fallback = 0) {
  if (!isObj(m)) return 0;
  if (m.hp != null) return num(m.hp, fallback);
  if (m.health != null) return num(m.health, fallback) - num(m.damage, 0);
  return fallback;
}

function isAlive(m) {
  return Boolean(isObj(m) && !m.dead && hpOf(m) > 0);
}

const hasDeadHp = (m) => (m.hp != null || m.health != null) && hpOf(m) <= 0;

function hasShield(m) {
  return Boolean(isObj(m) && (m.shield || m.divineShield));
}

function isActiveTaunt(m) {
  return Boolean(isObj(m) && !m.dead && !hasDeadHp(m) && m.taunt && !m.stealth && !m.dormant);
}

function attackCount(m) {
  if (!isObj(m)) return 1;
  if (m.megaWindfury || num(m.windfury) >= 3) return 4;
  if (m.windfury === true || num(m.windfury) >= 1) return 2;
  return 1;
}

function canUnitAttackNow(m) {
  if (!isObj(m) || m.dead || hasDeadHp(m)) return false;
  const atk = num(m.atk != null ? m.atk : m.attack);
  if (atk <= 0) return false;
  return !(m.frozen || m.dormant || m.cantAttack || m.exhausted || m.canAttack === false);
}

module.exports = {
  hpOf,
  isAlive,
  hasShield,
  isActiveTaunt,
  attackCount,
  canUnitAttackNow,
};
