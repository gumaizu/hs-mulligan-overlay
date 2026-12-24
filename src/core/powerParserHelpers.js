"use strict";

// Power.log 纯函数与结构工厂辅助模块（从 powerParser.js 拆出，行为零变化、零 Electron 依赖）：
//   · 原型方法装配器 installMethods
//   · 玩家 / 实体默认记录工厂 createPlayerRecord / createEntityRecord
//   · GameState / DebugPrintGame / DebugPrintPower 行级正则解析纯函数
//   · 实体 token 解析与玩家 ID 映射查找纯函数

const { isCoinCardId } = require("./constants");

const RE_GAMESTATE = /^D\s+([\d:.]+)\s+GameState\.(\w+)\(\)\s*-\s*(.*)$/;
const RE_PLAYER_NAME = /PlayerID=(\d+),\s*PlayerName=(.+)$/;
const RE_CREATE_GAME = /^\s*CREATE_GAME\b/;
const RE_BLOCK_START = /^BLOCK_START\b/;
const RE_GAME_ENTITY = /^\s*GameEntity\s+EntityID=(\d+)\b/;
const RE_PLAYER_BLOCK = /^\s*Player\s+EntityID=(\d+)\s+PlayerID=(\d+)\b/;
const RE_FULL_ENTITY = /^\s*FULL_ENTITY\s+-\s+Creating\s+ID=(\d+)\s+CardID=(\S*)/;
// 回溯（Rewind）会复用实体 ID 并用 `FULL_ENTITY - Updating [entityName=... id=121 ...] CardID=NEW_ID`
// 覆写牌面；不含 id 的玩家快照行（`FULL_ENTITY - Updating <玩家名> CardID=`）故意不匹配。
const RE_FULL_ENTITY_UPDATE =
  /^\s*FULL_ENTITY\s+-\s+Updating\s+(?:\[.*?id=(\d+).*?\]|(\d+))\s+CardID=(\S*)/;
const RE_SHOW_ENTITY =
  /^\s*SHOW_ENTITY\s+-\s+Updating\s+Entity=(?:\[.*?id=(\d+).*?\]|(\d+))\s+CardID=(\S*)/;
const RE_CHANGE_ENTITY =
  /^\s*CHANGE_ENTITY\s+-\s+Updating\s+Entity=(?:\[.*?id=(\d+).*?\]|(\d+))\s+CardID=(\S*)/;
const RE_HIDE_ENTITY =
  /^\s*HIDE_ENTITY\s+-\s+Entity=(?:\[.*?id=(\d+).*?\]|(\d+))\s+tag=(\w+)\s+value=(.+)$/;
const RE_BRACKET_ENTITY =
  /^\[entityName=(.*?)\s+id=(\d+)(?:\s+zone=(\w+))?(?:\s+zonePos=(\d+))?(?:\s+cardId=([A-Za-z0-9_]*))?(?:\s+player=(\d+))?\]$/;
const RE_TAG_LINE = /^\s*tag=(\w+)\s+value=(.+)$/;
const RE_TAG_CHANGE = /^\s*TAG_CHANGE\s+Entity=(.+?)\s+tag=(\w+)\s+value=(.+)$/;

/**
 * 把拆出去的方法装回原型。
 * 同名方法已存在时直接抛错——防止静默覆盖导致规矩散落。
 */
function installMethods(target, methods) {
  for (const [name, fn] of Object.entries(methods)) {
    if (Object.prototype.hasOwnProperty.call(target, name)) {
      throw new Error(`powerParser: 方法 ${name} 重复定义`);
    }
    Object.defineProperty(target, name, {
      value: fn,
      writable: true,
      configurable: true,
      enumerable: false,
    });
  }
}

function createPlayerRecord(id) {
  return {
    playerId: id,
    entityId: null,
    name: null,
    heroEntityId: null,
    isFirstPlayer: false,
    playState: null,
    resources: 0,
    resourcesUsed: 0,
    tempResources: 0,
    overloadLocked: 0,
    overloadOwed: 0,
    isCurrentPlayer: false,
  };
}

function createEntityRecord(id) {
  return {
    id,
    cardId: "",
    controller: null,
    initialController: null,
    cardType: null,
    classEnum: null,
    zone: null,
    zonePos: 0,
    entityName: "",
    isCoinCard: false,
    creator: 0,
    creatorDbId: 0,
    isCreated: false,
    drawnTurn: 0,
    drawnInMulligan: false,
    _createdByFullEntity: false,
    atk: 0,
    health: 0,
    damage: 0,
    armor: 0,
    cost: null,
    spellPower: 0,
    isQuest: false,
    isSideQuest: false,
    // 奥秘（D20）：tag=SECRET 是区分「真奥秘」与「任务/支线」的唯一可靠标签，
    // 两者都占 SECRET 区域，但任务的该标签为 0。
    isSecret: false,
    // 日志给的原始手牌费用：不受减费影响，比 COST 更适合当候选池的筛选键。
    lastKnownCost: null,
    // 触发时 SHOW_ENTITY 会把真名吐出来（实测：对手挂的时候 cardId 是空的）。
    secretRevealed: false,
    taunt: false,
    divineShield: false,
    windfury: 0,
    megaWindfury: false,
    frozen: false,
    exhausted: false,
    justPlayed: false,
    charge: false,
    rush: false,
    cantAttack: false,
    cantAttackHeroes: false,
    numAttacksThisTurn: 0,
    stealth: false,
    immune: false,
    dormant: false,
    durability: 0,
    lifesteal: false,
    poisonous: false,
    reborn: false,
    elusive: false,
    silenced: false,
    locationCooldown: 0,
    attachedTo: 0,
    darkGiftEntityId: 0,
    hasDarkGift: false,
    extraBattlecries: 0,
    isNightmareBonus: false,
    enchantmentInvisible: false,
    cantPlay: false,
    isPassive: false,
    questProgress: 0,
    questProgressTotal: 0,
    numTurnsInPlay: null,
    scriptDataEnt1: 0,
    dormantTurns: 0,
  };
}

function parseGameStateLine(rawLine) {
  const m = rawLine.match(RE_GAMESTATE);
  return m ? { logTime: m[1], method: m[2], body: m[3] } : null;
}

function parsePlayerNameLine(body) {
  const m = body.match(RE_PLAYER_NAME);
  return m ? { pid: Number(m[1]), name: m[2].trim() } : null;
}

const isCreateGameLine = (body) => RE_CREATE_GAME.test(body);
const isBlockStartLine = (body) => RE_BLOCK_START.test(body);

function parsePowerBlockHeader(body) {
  let m = body.match(RE_GAME_ENTITY);
  if (m) return { kind: "GAME_ENTITY", entityId: Number(m[1]) };

  m = body.match(RE_PLAYER_BLOCK);
  if (m) return { kind: "PLAYER_BLOCK", entityId: Number(m[1]), playerId: Number(m[2]) };

  m = body.match(RE_FULL_ENTITY);
  if (m) return { kind: "FULL_ENTITY", entityId: Number(m[1]), cardId: (m[2] || "").trim() };

  m = body.match(RE_FULL_ENTITY_UPDATE);
  if (m) return { kind: "FULL_ENTITY_UPDATE", entityId: Number(m[1] || m[2]), cardId: (m[3] || "").trim() };

  m = body.match(RE_SHOW_ENTITY);
  if (m) return { kind: "SHOW_ENTITY", entityId: Number(m[1] || m[2]), cardId: (m[3] || "").trim() };

  m = body.match(RE_CHANGE_ENTITY);
  if (m) return { kind: "CHANGE_ENTITY", entityId: Number(m[1] || m[2]), cardId: (m[3] || "").trim() };

  return null;
}

function parseTagLine(body) {
  const m = body.match(RE_TAG_LINE);
  return m ? { tag: m[1], value: m[2].trim() } : null;
}

function parseHideEntityLine(body) {
  const m = body.match(RE_HIDE_ENTITY);
  return m ? { entityId: Number(m[1] || m[2]), tag: m[3].trim(), value: m[4].trim() } : null;
}

function parseTagChangeLine(body) {
  const m = body.match(RE_TAG_CHANGE);
  return m ? { entityToken: m[1].trim(), tag: m[2].trim(), value: m[3].trim() } : null;
}

function parseEntityToken(entityToken) {
  const raw = String(entityToken || "").trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    return { kind: "id", entityId: Number(raw) };
  }
  const m = raw.match(RE_BRACKET_ENTITY);
  if (m) {
    return {
      kind: "bracket",
      entityName: (m[1] || "").trim(),
      entityId: Number(m[2]),
      cardId: (m[5] || "").trim(),
      playerId: m[6] ? Number(m[6]) : null,
    };
  }
  const idFallback = raw.match(/\bid=(\d+)\b/);
  if (idFallback) {
    return { kind: "id", entityId: Number(idFallback[1]) };
  }
  return null;
}

function applyBracketEntityFields(entity, parsed) {
  if (!entity) return;
  const { entityName, cardId, playerId } = parsed;
  if (cardId && !entity.cardId) {
    entity.cardId = cardId;
    if (isCoinCardId(cardId)) entity.isCoinCard = true;
  }
  if (
    entityName &&
    !entityName.startsWith("UNKNOWN ENTITY") &&
    !entity.entityName &&
    (!cardId || !entity.cardId || cardId === entity.cardId)
  ) {
    entity.entityName = entityName;
  }
  if (playerId && entity.controller === null) {
    entity.controller = playerId;
    if (entity.initialController === null) entity.initialController = playerId;
  }
}

function resolvePlayerIdFromMaps(token, entityIdToPlayerId, players, playerNameToId) {
  const raw = String(token || "").trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    const eid = Number(raw);
    if (entityIdToPlayerId.has(eid)) {
      return entityIdToPlayerId.get(eid);
    }
    if (players.has(eid)) return eid;
    return null;
  }
  if (playerNameToId.has(raw)) {
    return playerNameToId.get(raw);
  }
  for (const p of players.values()) {
    if (p.name && p.name === raw) return p.playerId;
  }
  return null;
}

module.exports = {
  installMethods,
  createPlayerRecord,
  createEntityRecord,
  parseGameStateLine,
  parsePlayerNameLine,
  isCreateGameLine,
  isBlockStartLine,
  parsePowerBlockHeader,
  parseTagLine,
  parseHideEntityLine,
  parseTagChangeLine,
  parseEntityToken,
  applyBracketEntityFields,
  resolvePlayerIdFromMaps,
};
