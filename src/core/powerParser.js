"use strict";

// 炉石 Power.log 解析器：负责行级正则、实体/玩家表、区域迁移与块解析。
//
// 2026-12-10 纯结构重构（行为零变化），按职责拆成四块，方法在文件末尾装配回本类原型：
//   · choiceParser.js    选牌状态机（起手 / 发现 / SendChoices / EntitiesChosen）
//   · tagApplier.js      tag 落库（玩家资源、实体战斗属性、块内 tag、TAG_CHANGE 两路）
//   · gameLifecycle.js   对局阶段推进与结束（STEP / TURN / STATE=COMPLETE）
//   · parserViews.js     对外只读投影（getState / getTrackerInput / getBoardState）
// 本文件只留：正则与 feed 管线、实体表工厂、区域迁移、DebugPrintGame/Power 块解析、tag 三路分发。

const EventEmitter = require("events");
const { isCoinCardId } = require("./constants");
const { choiceMethods } = require("./choiceParser");
const { tagApplierMethods } = require("./tagApplier");
const { gameLifecycleMethods } = require("./gameLifecycle");
const { parserViewMethods } = require("./parserViews");
const { createDebugOptionsState, feedDebugOptionLine, invalidateDebugOptions } = require("./debugOptionsParser");
const { createLiveIntelAdapter } = require("./liveIntelAdapter");
const liveIntelAdapter = createLiveIntelAdapter();
let liveIntelOwner = null;

const RE_GAMESTATE = /^D\s+([\d:.]+)\s+GameState\.(\w+)\(\)\s*-\s*(.*)$/;
const RE_PLAYER_NAME = /PlayerID=(\d+),\s*PlayerName=(.+)$/;
const RE_CREATE_GAME = /^\s*CREATE_GAME\b/;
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
 *
 * 用装配而不是重写：函数体逐字保留、`this` 仍是解析器实例，所以行为与拆分前完全一致。
 * 同名方法已存在时直接抛错——静默覆盖会让「同一条规矩只留一处」失效，且极难排查。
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

class PowerLogParser extends EventEmitter {
  constructor() {
    super();
    // 首个实例沿用导出单例兼容 main.js，其余实例独立防串局。
    if (!liveIntelOwner) liveIntelOwner = this;
    this.liveIntelAdapter = liveIntelOwner === this ? liveIntelAdapter : createLiveIntelAdapter();
    this.reset();
  }

  reset() {
    this.phase = "IDLE"; // IDLE | GAME_CREATED | MULLIGAN | IN_GAME
    this.players = new Map(); // playerId -> { playerId, entityId, name, heroEntityId, isFirstPlayer }
    this.playerNameToId = new Map();
    this.entityIdToPlayerId = new Map();
    this.entities = new Map(); // entityId -> { id, cardId, controller, cardType, classEnum, zone, zonePos, entityName }

    this.localPlayerId = null;
    this.opponentPlayerId = null;
    this.firstPlayerId = null;
    this.isCoin = null;
    this.mulliganCards = [];
    this.mulliganChoiceId = null;
    // 发现选牌（D25）：只在 GENERAL + 三选一 + CountMax=1 时填，其余场景留空。
    this.discoverCards = [];
    this.discoverChoiceId = null;
    this.generalChoiceCards = [];
    this.generalChoiceId = null;
    this.ignoredMode = false;
    this.inBeginMulliganStep = false;
    this._initialSetupDone = false;
    this.mainGameStarted = false;
    this.turn = 0;
    this.displayTurn = 0;
    // 对手「身份未知的牌离开手牌/牌库进了墓地」的次数（弃牌 / 满手爆牌）。
    // 这类牌看不到 cardId，扣不掉，所以「按构筑推测的剩余」只能当上限用。
    this.oppDiscardCount = 0;
    this.gameSeed = null;
    this.gameStartTs = null;
    this.gameStartLogTime = null;
    this._emittedMulliganForGame = false;
    this._emittedGameEndForGame = false;
    this._currentBlock = null;
    this._pendingChoice = null;
    this._pendingDiscover = null;
    this._debugOptions = createDebugOptionsState();
    this._optionsDirty = false;
    if (this.liveIntelAdapter) this.liveIntelAdapter.reset();
  }

  _endPowerBlock() {
    const t = this._currentBlock && this._currentBlock.type;
    this._currentBlock = null;
    if (t === "ENTITY" || this._optionsDirty) {
      this._optionsDirty = false;
      this.emit("tracker:update");
    }
  }

  _ensurePlayer(playerId) {
    const id = Number(playerId);
    if (!Number.isFinite(id) || id <= 0) return null;
    let p = this.players.get(id);
    if (!p) {
      p = {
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
      this.players.set(id, p);
    }
    return p;
  }

  _ensureEntity(entityId) {
    const id = Number(entityId);
    if (!Number.isFinite(id) || id <= 0) return null;
    let e = this.entities.get(id);
    if (!e) {
      e = {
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
      this.entities.set(id, e);
    }
    return e;
  }

  _setEntityZone(entity, nextZone) {
    if (!entity || !nextZone) return;
    const prevZone = entity.zone;
    entity.zone = nextZone;
    // 弃牌 / 爆牌：HAND→GRAVE 与 DECK→GRAVE 都会让「构筑 30 张」多算一张。
    // 只在身份未知（cardId 为空）时计入——身份已知的牌会被当作已消耗精确扣掉，
    // 不需要因此把整张表降级成保守措辞。
    if (
      this.mainGameStarted &&
      this.opponentPlayerId != null &&
      entity.controller === this.opponentPlayerId &&
      !entity.cardId &&
      (prevZone === "HAND" || prevZone === "DECK") &&
      nextZone === "GRAVEYARD"
    ) {
      this.oppDiscardCount += 1;
    }
    if (nextZone === "HAND" && prevZone !== "HAND") {
      entity.drawnInMulligan = !this.mainGameStarted;
      entity.drawnTurn = this.mainGameStarted ? this.displayTurn : 0;
    } else if (nextZone === "DECK" && prevZone !== "DECK") {
      entity.zonePos = 0;
    }
    this._trackPlayFromZone(entity, prevZone, nextZone);
  }

  // Emits "card:played" for local-player hand -> board transitions only.
  // Deliberate: HAND -> GRAVE (discard / overdraw burn) is NOT a play, so it is
  // ignored rather than guessed at, which keeps the offline auditor honest.
  _trackPlayFromZone(entity, prevZone, nextZone) {
    if (!this.mainGameStarted || this.localPlayerId == null) return;
    if (entity.controller !== this.localPlayerId) return;
    if (prevZone !== "HAND") return;
    if (nextZone !== "PLAY" && nextZone !== "SECRET") return;
    const cardId = String(entity.cardId || "").trim();
    if (!cardId) return;
    const cost = Number(entity.cost);
    this.emit("card:played", {
      entityId: entity.id,
      cardId,
      name: entity.entityName || "",
      cost: Number.isFinite(cost) ? cost : null,
      isCoinCard: Boolean(entity.isCoinCard),
      turn: this.displayTurn,
      controller: entity.controller,
    });
  }

  // Hero power usage is an EXHAUSTED 0 -> 1 transition on the local hero power entity.
  _trackHeroPowerUse(entity) {
    if (!this.mainGameStarted || this.localPlayerId == null) return;
    if (entity.controller !== this.localPlayerId) return;
    if (entity.cardType !== "HERO_POWER") return;
    const cardId = String(entity.cardId || "").trim();
    if (!cardId) return;
    this.emit("hero:power-used", {
      entityId: entity.id,
      cardId,
      turn: this.displayTurn,
    });
  }

  _resolveEntityFromToken(entityToken) {
    const raw = String(entityToken || "").trim();
    if (!raw) return null;
    if (/^\d+$/.test(raw)) {
      return this.entities.get(Number(raw)) || null;
    }
    const m = raw.match(RE_BRACKET_ENTITY);
    if (m) {
      const entityName = (m[1] || "").trim();
      const entityId = Number(m[2]);
      const cardId = (m[5] || "").trim();
      const playerId = m[6] ? Number(m[6]) : null;
      const e = this._ensureEntity(entityId);
      if (e) {
        if (cardId && !e.cardId) {
          e.cardId = cardId;
          if (isCoinCardId(cardId)) e.isCoinCard = true;
        }
        if (
          entityName &&
          !entityName.startsWith("UNKNOWN ENTITY") &&
          !e.entityName &&
          (!cardId || !e.cardId || cardId === e.cardId)
        ) {
          e.entityName = entityName;
        }
        if (playerId && e.controller === null) {
          e.controller = playerId;
          if (e.initialController === null) e.initialController = playerId;
        }
      }
      return e;
    }
    const idFallback = raw.match(/\bid=(\d+)\b/);
    if (idFallback) {
      return this.entities.get(Number(idFallback[1])) || null;
    }
    return null;
  }

  _resolvePlayerIdFromEntityToken(token) {
    const raw = String(token || "").trim();
    if (!raw) return null;
    if (/^\d+$/.test(raw)) {
      const eid = Number(raw);
      if (this.entityIdToPlayerId.has(eid)) {
        return this.entityIdToPlayerId.get(eid);
      }
      if (this.players.has(eid)) return eid;
      return null;
    }
    if (this.playerNameToId.has(raw)) {
      return this.playerNameToId.get(raw);
    }
    for (const p of this.players.values()) {
      if (p.name && p.name === raw) return p.playerId;
    }
    return null;
  }

  feedText(text) {
    const lines = String(text || "").split(/\r?\n/);
    this.feedLines(lines);
    this.flush();
  }

  feedLines(lines) {
    for (const line of lines) {
      this.feedLine(line);
    }
  }

  feedLine(rawLine) {
    if (!rawLine || typeof rawLine !== "string") return;
    try { this.liveIntelAdapter.feedLine(rawLine); } catch (_) {}
    const m = rawLine.match(RE_GAMESTATE);
    if (!m) {
      // 非 GameState 行（PowerTaskList / PowerProcessor / ChoiceCardMgr…）意味着选牌块已经打完。
      // 发现条只靠这一条信号定稿，具体理由见 choiceParser 的 _finalizeDiscoverOnNonGameStateLine。
      this._endPowerBlock();
      this._finalizeDiscoverOnNonGameStateLine();
      return;
    }

    const logTime = m[1];
    const method = m[2];
    const body = m[3];

    // If a choice block was open and another GameState method arrives, finalize it first
    this._finalizeChoicesBeforeGameState(method);
    if (method !== "DebugPrintPower" || this._optionsDirty) this._endPowerBlock();

    if (method === "DebugPrintGame") {
      this._handleDebugPrintGame(body);
    } else if (method === "DebugPrintPower") {
      this._handleDebugPrintPower(body, logTime);
    } else if (method === "DebugPrintEntityChoices") {
      this._handleEntityChoices(body);
    } else if (method === "SendChoices") {
      this._handleSendChoices(body);
    } else if (method === "DebugPrintEntitiesChosen") {
      this._handleEntitiesChosen(body);
    } else if (method === "DebugPrintOptions") {
      feedDebugOptionLine(this._debugOptions, body);
      this._optionsDirty = true;
    } else if (method === "SendOption") {
      invalidateDebugOptions(this._debugOptions);
      this.emit("tracker:update");
    }
  }

  _handleDebugPrintGame(body) {
    const m = body.match(RE_PLAYER_NAME);
    if (m) {
      const pid = Number(m[1]);
      const name = m[2].trim();
      const p = this._ensurePlayer(pid);
      if (p && name && name !== "UNKNOWN HUMAN PLAYER") {
        p.name = name;
        this.playerNameToId.set(name, pid);
      }
    }
  }

  _handleDebugPrintPower(body, logTime) {
    if (RE_CREATE_GAME.test(body)) {
      this.reset();
      this.phase = "GAME_CREATED";
      this.gameStartTs = Date.now();
      this.gameStartLogTime = logTime || null;
      this.emit("game:create", this.getState());
      this.emit("state", this.getState());
      return;
    }

    if (/^BLOCK_START\b/.test(body) && this._debugOptions.valid) {
      invalidateDebugOptions(this._debugOptions);
      this.emit("tracker:update");
    }

    let m = body.match(RE_GAME_ENTITY);
    if (m) {
      this._currentBlock = { type: "GAME", entityId: Number(m[1]) };
      return;
    }

    m = body.match(RE_PLAYER_BLOCK);
    if (m) {
      const entityId = Number(m[1]);
      const playerId = Number(m[2]);
      const p = this._ensurePlayer(playerId);
      if (p) {
        p.entityId = entityId;
        this.entityIdToPlayerId.set(entityId, playerId);
      }
      this._currentBlock = { type: "PLAYER", playerId };
      return;
    }

    m = body.match(RE_FULL_ENTITY);
    if (m) {
      const entityId = Number(m[1]);
      const cardId = (m[2] || "").trim();
      const e = this._ensureEntity(entityId);
      if (e) {
        e._createdByFullEntity = true;
        if (cardId) {
          e.cardId = cardId;
          if (isCoinCardId(cardId)) e.isCoinCard = true;
        }
        if (this._initialSetupDone && !e.isCoinCard) {
          e.isCreated = true;
        }
      }
      this._currentBlock = { type: "ENTITY", entityId, isFullEntity: true };
      return;
    }

    m = body.match(RE_FULL_ENTITY_UPDATE);
    if (m) {
      const entityId = Number(m[1] || m[2]);
      const cardId = (m[3] || "").trim();
      const e = this._ensureEntity(entityId);
      if (e) {
        this._resetEntityOnFullUpdate(e);
        if (cardId) {
          if (e.cardId && e.cardId !== cardId) {
            e.entityName = "";
          }
          e.cardId = cardId;
          e.isCoinCard = isCoinCardId(cardId);
        }
      }
      this._currentBlock = { type: "ENTITY", entityId, isFullEntity: false };
      return;
    }

    m = body.match(RE_SHOW_ENTITY);
    if (m) {
      const entityId = Number(m[1] || m[2]);
      const cardId = (m[3] || "").trim();
      const e = this._ensureEntity(entityId);
      if (e && cardId) {
        if (e.cardId && e.cardId !== cardId) {
          e.scriptDataNum1 = 0;
          e.scriptDataEnt1 = 0;
        }
        e.cardId = cardId;
        if (isCoinCardId(cardId)) e.isCoinCard = true;
        // 奥秘只在触发那一刻才被 SHOW_ENTITY 揭名（见 D20）。
        if (e.isSecret) e.secretRevealed = true;
      }
      this._currentBlock = { type: "ENTITY", entityId };
      return;
    }

    m = body.match(RE_CHANGE_ENTITY);
    if (m) {
      this._handleChangeEntity(Number(m[1] || m[2]), (m[3] || "").trim());
      return;
    }

    m = body.match(RE_TAG_LINE);
    if (m && this._currentBlock) {
      const tag = m[1];
      const value = m[2].trim();
      this._applyBlockTag(this._currentBlock, tag, value);
      return;
    }

    // Any non-tag line ends the current block
    const endedBlock = this._currentBlock;
    this._currentBlock = null;
    if (endedBlock && endedBlock.type === "ENTITY") {
      this.emit("tracker:update");
    }

    m = body.match(RE_HIDE_ENTITY);
    if (m) {
      const entityId = Number(m[1] || m[2]);
      const tag = m[3].trim();
      const value = m[4].trim();
      const e = this.entities.get(entityId);
      if (e) {
        if (tag === "ZONE") this._setEntityZone(e, value);
        else if (tag === "ZONE_POSITION") e.zonePos = Number(value) || 0;
        this.emit("tracker:update");
      }
      return;
    }

    m = body.match(RE_TAG_CHANGE);
    if (m) {
      this._handleTagChange(m[1].trim(), m[2].trim(), m[3].trim());
    }
  }

  /**
   * TAG_CHANGE 的三路分发：GameEntity（阶段）/ 玩家 / 实体。
   *
   * 三个分支各自实现在 gameLifecycle / tagApplier 里，分发顺序与拆分前完全一致：
   * GameEntity 优先，其次玩家 token，最后才当实体处理。
   */
  _handleTagChange(entityToken, tag, value) {
    if (entityToken === "GameEntity" || entityToken === "1") {
      this._handleGameEntityTagChange(tag, value);
      return;
    }

    let pid = this._resolvePlayerIdFromEntityToken(entityToken);
    if (pid === null && typeof this._maybeBindUnknownPlayerName === "function") {
      pid = this._maybeBindUnknownPlayerName(entityToken, tag);
    }
    if (pid !== null) {
      this._applyPlayerTagChange(pid, tag, value);
      return;
    }

    const e = this._resolveEntityFromToken(entityToken);
    if (e) {
      this._applyEntityTagChange(e, tag, value);
    }
  }
}

installMethods(PowerLogParser.prototype, choiceMethods);
installMethods(PowerLogParser.prototype, tagApplierMethods);
installMethods(PowerLogParser.prototype, gameLifecycleMethods);
installMethods(PowerLogParser.prototype, parserViewMethods);

const baseParserFlush = PowerLogParser.prototype.flush;
PowerLogParser.prototype.flush = function () {
  baseParserFlush.call(this);
  this._endPowerBlock();
};

module.exports = {
  PowerLogParser,
  liveIntelAdapter,
};
