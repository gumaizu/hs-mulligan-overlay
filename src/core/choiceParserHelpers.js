"use strict";

const { isCoinCardId, classifyQuestCard } = require("./constants");

const RE_CHOICES_HEADER =
  /^id=(\d+)\s+Player=(.+?)\s+TaskList=\S*\s+ChoiceType=(\w+)\s+CountMin=(\d+)\s+CountMax=(\d+)/;
const RE_CHOICES_SOURCE = /^\s*Source=(.*)$/;
const RE_CHOICES_HIDE = /^\s*HideChosen=/;
const RE_CHOICES_ENTITY =
  /^\s*Entities\[(\d+)\]=\[entityName=(.*?)\s+id=(\d+)\s+zone=(\w+)\s+zonePos=(\d+)\s+cardId=([A-Za-z0-9_]*)\s+player=(\d+)\]/;
const RE_SEND_CHOICES = /^id=(\d+)\s+ChoiceType=(\w+)\b/;
const RE_ENTITIES_CHOSEN = /^id=(\d+)\s+Player=(.+?)\s+EntitiesCount=(\d+)/;

const DISCOVER_OPTION_COUNT = 3;
const NON_DISCOVER_BUTTON_IDS = new Set(["TIME_000TA", "TIME_000TB"]);

function parseChoiceHeaderLine(body) {
  const m = body.match(RE_CHOICES_HEADER);
  return m ? { choiceId: +m[1], playerName: m[2].trim(), choiceType: m[3].trim(), countMin: +m[4], countMax: +m[5] } : null;
}

function parseChoiceSourceLine(body) {
  const m = body.match(RE_CHOICES_SOURCE);
  if (!m) return null;
  const s = m[1].trim();
  const pm = s.match(/player=(\d+)/), im = s.match(/\bid=(\d+)/);
  const cm = s.match(/\bcardId=([A-Za-z0-9_]*)/), nm = s.match(/entityName=([^\]]*?)\s+id=/);
  return {
    playerId: pm ? +pm[1] : null,
    sourceEntityId: im ? +im[1] : null,
    inlineCardId: cm ? String(cm[1] || "").trim() : "",
    sourceEntityName: nm ? nm[1].trim() : null,
  };
}

const isChoicesHideLine = (body) => RE_CHOICES_HIDE.test(body);

function parseChoiceEntityLine(body) {
  const m = body.match(RE_CHOICES_ENTITY);
  return m ? {
    choiceIndex: +m[1], entityName: (m[2] || "").trim(), entityId: +m[3],
    zone: m[4], zonePos: +m[5] || 0, inlineCardId: (m[6] || "").trim(), playerId: +m[7],
  } : null;
}

function parseSendChoicesLine(body) {
  const m = body.match(RE_SEND_CHOICES);
  return m ? { choiceId: +m[1], choiceType: m[2].trim() } : null;
}

function parseEntitiesChosenLine(body) {
  const m = body.match(RE_ENTITIES_CHOSEN);
  return m ? { choiceId: +m[1], playerName: m[2].trim(), entitiesCount: +m[3] } : null;
}

function normalizeChoiceCandidate(parsed, tracked, seenEntities) {
  const { choiceIndex, entityName, entityId, zone, zonePos, inlineCardId } = parsed;
  const isInlineVisible = Boolean(inlineCardId || (entityName && !entityName.startsWith("UNKNOWN ENTITY")));
  const resolvedCardId = (tracked && tracked.cardId) || inlineCardId || "";
  const invalidDiscoverLayout = Boolean(
    NON_DISCOVER_BUTTON_IDS.has(String(resolvedCardId).toUpperCase()) ||
    zone === "PLAY" || (tracked && tracked.zone === "PLAY") || choiceIndex !== seenEntities - 1
  );
  const resolvedZonePos = zonePos > 0 ? zonePos : tracked && tracked.zonePos > 0 ? tracked.zonePos : choiceIndex + 1;
  const inlineOk = !inlineCardId || !tracked || !tracked.cardId || inlineCardId === tracked.cardId;
  const resolvedName = inlineOk && entityName && !entityName.startsWith("UNKNOWN ENTITY")
    ? entityName : (tracked && tracked.entityName) || "";
  const isCoinEntity = Boolean((tracked && tracked.isCoinCard) || isCoinCardId(resolvedCardId));
  let card = null;
  if (!isCoinEntity && resolvedCardId) {
    const { isMainQuest, isSideQuest } = classifyQuestCard(tracked, { cardId: resolvedCardId });
    card = {
      entityId, zonePos: resolvedZonePos, zone: (tracked && tracked.zone) || zone,
      cardId: resolvedCardId, entityName: resolvedName, isQuest: isMainQuest, isSideQuest,
    };
  }
  return { isInlineVisible, resolvedCardId, invalidDiscoverLayout, isCoinEntity, card };
}

function buildDiscoverSourcePayload(pending) {
  if (!pending || (!pending.sourceCardId && pending.sourceEntityId == null)) return null;
  return {
    sourceEntityId: pending.sourceEntityId != null ? pending.sourceEntityId : null,
    sourceCardId: pending.sourceCardId || "",
    sourceEntityName: pending.sourceEntityName || "",
  };
}

module.exports = {
  RE_CHOICES_HEADER, RE_CHOICES_SOURCE, RE_CHOICES_HIDE, RE_CHOICES_ENTITY,
  RE_SEND_CHOICES, RE_ENTITIES_CHOSEN, DISCOVER_OPTION_COUNT, NON_DISCOVER_BUTTON_IDS,
  parseChoiceHeaderLine, parseChoiceSourceLine, isChoicesHideLine, parseChoiceEntityLine,
  parseSendChoicesLine, parseEntitiesChosenLine, normalizeChoiceCandidate, buildDiscoverSourcePayload,
};
