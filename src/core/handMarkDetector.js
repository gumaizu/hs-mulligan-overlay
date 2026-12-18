"use strict";

function checkHandBuff(e, tags, es, opp, em) {
  if (!e || e.cardType !== "ENCHANTMENT" || tags.ATTACHED == null) return;
  const tg = es.get(+tags.ATTACHED);
  if (tg && tg.controller === opp && tg.zone === "HAND") {
    em("HAND_TAG", { tag: "HAND_BUFFED", entityId: tg.id });
  }
}

function checkHandDiscount(e, prevCost, db, opp, em) {
  if (!e || e.controller !== opp || e.zone !== "HAND" || e.cost == null) return;
  const base =
    prevCost != null
      ? prevCost
      : e.cardId && db && db.cards && db.cards[e.cardId] && Number.isFinite(+db.cards[e.cardId].cost)
        ? +db.cards[e.cardId].cost
        : null;
  if (base != null && e.cost < base) em("HAND_TAG", { tag: "DISCOUNTED", entityId: e.id });
}

function handleCardMarkTag(e, tag, val, { local, opp, es, bs, em }) {
  if (tag === "CONTROLLER" && e.controller === local && +val === opp && e.zone === "HAND") {
    e.controller = opp;
    em(
      "ZONE_CHANGE",
      bs.meta(
        { entityId: e.id, controller: opp, fromController: local, stolen: true, fromZone: "HAND", toZone: "HAND", zonePosition: e.zonePos, cardId: e.cardId || "" },
        es,
        e.creator
      )
    );
    return true;
  }
  if (tag === "COST") {
    if (Number.isFinite(+val)) {
      if (e.controller === opp && e.zone === "HAND" && e.cost != null && +val < e.cost) {
        em("HAND_TAG", { tag: "DISCOUNTED", entityId: e.id });
      }
      e.cost = +val;
    }
    return true;
  }
  return false;
}

module.exports = { checkHandBuff, checkHandDiscount, handleCardMarkTag };
