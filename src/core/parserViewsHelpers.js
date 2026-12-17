"use strict";

const { normalizeCardId } = require("./constants");

const byZonePos = (a, b) => (a.zonePos || 0) - (b.zonePos || 0) || a.id - b.id;

function extractManaState(player) {
  const resources = player ? player.resources || 0 : 0;
  const resourcesUsed = player ? player.resourcesUsed || 0 : 0;
  const tempResources = player ? player.tempResources || 0 : 0;
  const overloadLocked = player ? player.overloadLocked || 0 : 0;
  const overloadOwed = player ? player.overloadOwed || 0 : 0;
  const availableMana = player
    ? Math.max(0, resources + tempResources - resourcesUsed - overloadLocked)
    : 0;
  return { resources, resourcesUsed, tempResources, overloadLocked, overloadOwed, availableMana };
}

function findPlayEntity(entities, pid, cardType) {
  if (pid == null) return null;
  for (const e of entities.values()) {
    if (e.controller === pid && e.cardType === cardType && e.zone === "PLAY") return { ...e };
  }
  return null;
}

function resolveHeroEntity(players, entities, pid) {
  if (pid == null) return null;
  const p = players.get(pid);
  if (p && p.heroEntityId) {
    const h = entities.get(p.heroEntityId);
    if (h) return { ...h };
  }
  return findPlayEntity(entities, pid, "HERO");
}

function isSpellPowerCarrier(e) {
  return Boolean(
    e && e.spellPower && (e.cardType === "MINION" || e.cardType === "HERO" || e.cardType === "WEAPON")
  );
}

function resolveAssembledInfo(e, entities) {
  if (!e || !e.assembledMinion) return null;
  const componentId = Number(e.assembledComponentId) || 0;
  const comp = componentId ? entities.get(componentId) : null;
  return {
    dbId: Number(e.craftableSecondHalfDbId) || 0,
    componentId,
    componentCardId: String((comp && comp.cardId) || "").trim(),
  };
}

function applyDormantOverlay(target, entity, dormantTurnsByTarget) {
  const dt = Math.max(Number(entity.dormantTurns) || 0, dormantTurnsByTarget.get(entity.id) || 0);
  if (dt > 0) {
    target.dormant = true;
    target.dormantTurns = dt;
  }
}

function filterHeraldEnchantments(enchants) {
  if (!enchants) return null;
  const list = enchants.filter((x) => normalizeCardId(x.cardId).toUpperCase() === "CATA_153E");
  return list.length > 0 ? list.map((x) => ({ ...x })) : null;
}

function projectHandCard(e, entities, { enchantsByTarget, lockedEntityIds, allowedHandCardTypes }) {
  const card = { ...e };
  if (lockedEntityIds.has(e.id) || (allowedHandCardTypes.size > 0 && e.cardType && !allowedHandCardTypes.has(e.cardType))) {
    card.cantPlay = true;
  }
  if (e.hasDarkGift) card.hasDarkGift = true;
  if (Number(e.extraBattlecries) > 0) card.extraBattlecries = Number(e.extraBattlecries);
  const ench = enchantsByTarget.get(e.id);
  if (ench) card.enchantments = ench.map((x) => ({ ...x }));
  if (e.hasDarkGift && !(card.enchantments && card.enchantments.some((x) => x.isDarkGift)) && e.darkGiftEntityId) {
    const dg = entities.get(e.darkGiftEntityId);
    if (dg && dg.cardId) {
      const fb = { cardId: String(dg.cardId).trim(), name: String(dg.entityName || "").trim(), isDarkGift: true };
      card.enchantments = [fb, ...(card.enchantments || [])].slice(0, 3);
    }
  }
  const asm = resolveAssembledInfo(e, entities);
  if (asm) card.assembled = asm;
  return card;
}

module.exports = {
  byZonePos,
  extractManaState,
  findPlayEntity,
  resolveHeroEntity,
  isSpellPowerCarrier,
  resolveAssembledInfo,
  applyDormantOverlay,
  filterHeraldEnchantments,
  projectHandCard,
};
