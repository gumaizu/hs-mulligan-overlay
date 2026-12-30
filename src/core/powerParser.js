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
const {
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
} = require("./powerParserHelpers");
const liveIntelAdapter = createLiveIntelAdapter({ deferOnGame: true });
let liveIntelOwner = null;

class PowerLogParser extends EventEmitter {
  constructor() {
    super();
    // 首个实例沿用导出单例兼容 main.js，其余实例独立防串局。
    if (!liveIntelOwner) liveIntelOwner = this;
    this.liveIntelAdapter = liveIntelOwner === this ? liveIntelAdapter : createLiveIntelAdapter({ deferOnGame: true });
    this.reset();
  }

  reset(deferPlayers = false) {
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
    if (this.liveIntelAdapter) this.liveIntelAdapter.reset(deferPlayers);
  }

  _syncLiveIntelPlayers() {
    if (
      this.liveIntelAdapter &&
      typeof this.liveIntelAdapter.setPlayers === "function" &&
      this.localPlayerId != null &&
      this.opponentPlayerId != null
    ) {
      this.liveIntelAdapter.setPlayers(this.localPlayerId, this.opponentPlayerId);
    }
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
      p = createPlayerRecord(id);
      this.players.set(id, p);
    }
    return p;
  }

  _ensureEntity(entityId) {
    const id = Number(entityId);
    if (!Number.isFinite(id) || id <= 0) return null;
    let e = this.entities.get(id);
    if (!e) {
      e = createEntityRecord(id);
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
    const parsed = parseEntityToken(entityToken);
    if (!parsed) return null;
    if (parsed.kind === "id") {
      return this.entities.get(parsed.entityId) || null;
    }
    const e = this._ensureEntity(parsed.entityId);
    applyBracketEntityFields(e, parsed);
    return e;
  }

  _resolvePlayerIdFromEntityToken(token) {
    return resolvePlayerIdFromMaps(token, this.entityIdToPlayerId, this.players, this.playerNameToId);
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
    const gs = parseGameStateLine(rawLine);
    if (!gs) {
      // 非 GameState 行（PowerTaskList / PowerProcessor / ChoiceCardMgr…）意味着选牌块已经打完。
      // 发现条只靠这一条信号定稿，具体理由见 choiceParser 的 _finalizeDiscoverOnNonGameStateLine。
      this._endPowerBlock();
      this._finalizeDiscoverOnNonGameStateLine();
      return;
    }

    const { logTime, method, body } = gs;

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
    this._syncLiveIntelPlayers();
  }

  _handleDebugPrintGame(body) {
    const parsed = parsePlayerNameLine(body);
    if (parsed) {
      const { pid, name } = parsed;
      const p = this._ensurePlayer(pid);
      if (p && name && name !== "UNKNOWN HUMAN PLAYER") {
        p.name = name;
        this.playerNameToId.set(name, pid);
      }
    }
  }

  _handleDebugPrintPower(body, logTime) {
    if (isCreateGameLine(body)) {
      this.reset(true);
      this.phase = "GAME_CREATED";
      this.gameStartTs = Date.now();
      this.gameStartLogTime = logTime || null;
      this.emit("game:create", this.getState());
      this.emit("state", this.getState());
      return;
    }

    if (isBlockStartLine(body) && this._debugOptions.valid) {
      invalidateDebugOptions(this._debugOptions);
      this.emit("tracker:update");
    }

    const header = parsePowerBlockHeader(body);
    if (header) {
      if (header.kind === "GAME_ENTITY") {
        this._currentBlock = { type: "GAME", entityId: header.entityId };
      } else if (header.kind === "PLAYER_BLOCK") {
        const p = this._ensurePlayer(header.playerId);
        if (p) {
          p.entityId = header.entityId;
          this.entityIdToPlayerId.set(header.entityId, header.playerId);
        }
        this._currentBlock = { type: "PLAYER", playerId: header.playerId };
      } else if (header.kind === "FULL_ENTITY") {
        const { entityId, cardId } = header;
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
      } else if (header.kind === "FULL_ENTITY_UPDATE") {
        const { entityId, cardId } = header;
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
      } else if (header.kind === "SHOW_ENTITY") {
        const { entityId, cardId } = header;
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
      } else if (header.kind === "CHANGE_ENTITY") {
        this._handleChangeEntity(header.entityId, header.cardId);
      }
      return;
    }

    if (this._currentBlock) {
      const tagLine = parseTagLine(body);
      if (tagLine) {
        this._applyBlockTag(this._currentBlock, tagLine.tag, tagLine.value);
        return;
      }
    }

    // Any non-tag line ends the current block
    const endedBlock = this._currentBlock;
    this._currentBlock = null;
    if (endedBlock && endedBlock.type === "ENTITY") {
      this.emit("tracker:update");
    }

    const hide = parseHideEntityLine(body);
    if (hide) {
      const e = this.entities.get(hide.entityId);
      if (e) {
        if (hide.tag === "ZONE") this._setEntityZone(e, hide.value);
        else if (hide.tag === "ZONE_POSITION") e.zonePos = Number(hide.value) || 0;
        this.emit("tracker:update");
      }
      return;
    }

    const tc = parseTagChangeLine(body);
    if (tc) {
      this._handleTagChange(tc.entityToken, tc.tag, tc.value);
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
  this._syncLiveIntelPlayers();
};

module.exports = {
  PowerLogParser,
  liveIntelAdapter,
};
