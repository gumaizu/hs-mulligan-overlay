"use strict";

const EventEmitter = require("events");
const {
  CLASS_ENUM_TO_ZH,
  CLASS_ENUM_TO_EN,
  isCoinCardId,
  classifyQuestCard,
  resolveClassEnumFromCardId,
} = require("./constants");

const RE_GAMESTATE = /^D\s+([\d:.]+)\s+GameState\.(\w+)\(\)\s*-\s*(.*)$/;
const RE_PLAYER_NAME = /PlayerID=(\d+),\s*PlayerName=(.+)$/;
const RE_CREATE_GAME = /^\s*CREATE_GAME\b/;
const RE_GAME_ENTITY = /^\s*GameEntity\s+EntityID=(\d+)\b/;
const RE_PLAYER_BLOCK = /^\s*Player\s+EntityID=(\d+)\s+PlayerID=(\d+)\b/;
const RE_FULL_ENTITY = /^\s*FULL_ENTITY\s+-\s+Creating\s+ID=(\d+)\s+CardID=(\S*)/;
const RE_SHOW_ENTITY =
  /^\s*SHOW_ENTITY\s+-\s+Updating\s+Entity=(?:\[.*?id=(\d+).*?\]|(\d+))\s+CardID=(\S*)/;
const RE_HIDE_ENTITY =
  /^\s*HIDE_ENTITY\s+-\s+Entity=(?:\[.*?id=(\d+).*?\]|(\d+))\s+tag=(\w+)\s+value=(.+)$/;
const RE_BRACKET_ENTITY =
  /^\[entityName=(.*?)\s+id=(\d+)(?:\s+zone=(\w+))?(?:\s+zonePos=(\d+))?(?:\s+cardId=([A-Za-z0-9_]*))?(?:\s+player=(\d+))?\]$/;
const RE_TAG_LINE = /^\s*tag=(\w+)\s+value=(.+)$/;
const RE_TAG_CHANGE = /^\s*TAG_CHANGE\s+Entity=(.+?)\s+tag=(\w+)\s+value=(.+)$/;

const RE_CHOICES_HEADER =
  /^id=(\d+)\s+Player=(.+?)\s+TaskList=\S*\s+ChoiceType=(\w+)\s+CountMin=(\d+)\s+CountMax=(\d+)/;
const RE_CHOICES_SOURCE = /^\s*Source=(.*)$/;
const RE_CHOICES_HIDE = /^\s*HideChosen=/;
const RE_CHOICES_ENTITY =
  /^\s*Entities\[(\d+)\]=\[entityName=(.*?)\s+id=(\d+)\s+zone=(\w+)\s+zonePos=(\d+)\s+cardId=([A-Za-z0-9_]*)\s+player=(\d+)\]/;
const RE_SEND_CHOICES = /^id=(\d+)\s+ChoiceType=(\w+)\b/;
const RE_ENTITIES_CHOSEN = /^id=(\d+)\s+Player=(.+?)\s+EntitiesCount=(\d+)/;

/**
 * 「发现」一次给几个选项（D25）。
 *
 * 只有三选一能对上固定槽位，其它数量（二选一抉择 / 四选一）没有量过坐标，
 * 宁可不出条也不要贴错位。
 */
const DISCOVER_OPTION_COUNT = 3;

class PowerLogParser extends EventEmitter {
  constructor() {
    super();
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
  // ignored rather than guessed at, which keeps the deviation tracker honest.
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
        if (entityName && !entityName.startsWith("UNKNOWN ENTITY") && !e.entityName) {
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

  getTrackerInput() {
    const players = new Map();
    for (const [pid, p] of this.players.entries()) {
      players.set(pid, { ...p });
    }
    const entities = new Map();
    for (const [eid, e] of this.entities.entries()) {
      entities.set(eid, { ...e });
    }
    const localClassEnum =
      this.localPlayerId != null ? this._resolvePlayerClassEnum(this.localPlayerId) : null;
    const oppClassEnum =
      this.opponentPlayerId != null
        ? this._resolvePlayerClassEnum(this.opponentPlayerId)
        : null;
    return {
      phase: this.phase,
      turn: this.turn,
      displayTurn: this.displayTurn,
      localPlayerId: this.localPlayerId,
      opponentPlayerId: this.opponentPlayerId,
      friendlyClassZh: localClassEnum ? CLASS_ENUM_TO_ZH[localClassEnum] || null : null,
      opponentClassZh: oppClassEnum ? CLASS_ENUM_TO_ZH[oppClassEnum] || null : null,
      ignoredMode: this.ignoredMode,
      oppDiscardCount: this.oppDiscardCount,
      players,
      entities,
    };
  }

  getBoardState() {
    const active = this.phase === "IN_GAME" && !this.ignoredMode;
    let localId = this.localPlayerId;
    if (localId == null) {
      for (const e of this.entities.values()) {
        if (e.cardId && e.zone === "HAND" && this.players.has(e.controller)) {
          localId = e.controller;
          break;
        }
      }
    }
    const oppId =
      this.opponentPlayerId != null
        ? this.opponentPlayerId
        : localId === 1
          ? 2
          : localId === 2
            ? 1
            : null;
    const localPlayer = localId != null ? this.players.get(localId) || null : null;
    const resources = localPlayer ? localPlayer.resources : 0;
    const resourcesUsed = localPlayer ? localPlayer.resourcesUsed : 0;
    const tempResources = localPlayer ? localPlayer.tempResources : 0;
    const overloadLocked = localPlayer ? localPlayer.overloadLocked : 0;
    const availableMana = localPlayer
      ? Math.max(0, resources + tempResources - resourcesUsed - overloadLocked)
      : 0;
    const isMyTurn = Boolean(active && localPlayer && localPlayer.isCurrentPlayer);

    const resolveHero = (pid) => {
      if (pid == null) return null;
      const p = this.players.get(pid);
      if (p && p.heroEntityId) {
        const h = this.entities.get(p.heroEntityId);
        if (h) return { ...h };
      }
      for (const e of this.entities.values()) {
        if (e.controller === pid && e.cardType === "HERO" && e.zone === "PLAY") {
          return { ...e };
        }
      }
      return null;
    };

    const resolveHeroPower = (pid) => {
      if (pid == null) return null;
      for (const e of this.entities.values()) {
        if (e.controller === pid && e.cardType === "HERO_POWER" && e.zone === "PLAY") {
          return { ...e };
        }
      }
      return null;
    };

    const byPos = (a, b) => (a.zonePos || 0) - (b.zonePos || 0) || a.id - b.id;
    const friendlyMinions = [];
    const opponentMinions = [];
    const friendlyHand = [];
    let spellPower = 0;
    let hasActiveQuest = false;
    const activeQuestCardIdSet = new Set();

    for (const e of this.entities.values()) {
      if (e.controller === localId && e.zone === "PLAY") {
        if (e.cardType === "MINION") {
          friendlyMinions.push({ ...e });
        }
        if (
          e.spellPower &&
          (e.cardType === "MINION" || e.cardType === "HERO" || e.cardType === "WEAPON")
        ) {
          spellPower += e.spellPower;
        }
      } else if (e.controller === localId && e.zone === "SECRET") {
        const { isMainQuest, isQuestLike } = classifyQuestCard(e);
        if (isMainQuest) {
          hasActiveQuest = true;
        }
        if (isQuestLike && e.cardId) {
          activeQuestCardIdSet.add(String(e.cardId).trim());
        }
      } else if (e.controller === oppId && e.zone === "PLAY" && e.cardType === "MINION") {
        opponentMinions.push({ ...e });
      } else if (e.controller === localId && e.zone === "HAND") {
        friendlyHand.push({ ...e });
      }
    }

    friendlyMinions.sort(byPos);
    opponentMinions.sort(byPos);
    friendlyHand.sort(byPos);

    return {
      active,
      phase: this.phase,
      turn: this.turn,
      displayTurn: this.displayTurn,
      isMyTurn,
      availableMana,
      resources,
      resourcesUsed,
      tempResources,
      overloadLocked,
      spellPower,
      friendlyHero: resolveHero(localId),
      opponentHero: resolveHero(oppId),
      friendlyHeroPower: resolveHeroPower(localId),
      friendlyMinions,
      opponentMinions,
      friendlyHand,
      handCount: friendlyHand.length,
      hasActiveQuest,
      activeQuestCardIds: [...activeQuestCardIdSet],
    };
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

  _resolvePlayerClassEnum(playerId) {
    const p = this.players.get(playerId);
    if (p && p.heroEntityId) {
      const hero = this.entities.get(p.heroEntityId);
      if (hero) {
        if (hero.classEnum && CLASS_ENUM_TO_ZH[hero.classEnum]) {
          return hero.classEnum;
        }
        const fromCard = resolveClassEnumFromCardId(hero.cardId);
        if (fromCard) return fromCard;
        if (hero.classEnum) return hero.classEnum;
      }
    }

    // Fallback: look for a HERO entity currently in PLAY owned by this player
    for (const e of this.entities.values()) {
      if (e.controller === playerId && e.cardType === "HERO" && e.zone === "PLAY") {
        if (e.classEnum && CLASS_ENUM_TO_ZH[e.classEnum]) return e.classEnum;
        const fromCard = resolveClassEnumFromCardId(e.cardId);
        if (fromCard) return fromCard;
        if (e.classEnum) return e.classEnum;
      }
    }

    // Fallback 2: any HERO entity owned by this player with HERO_XX cardId
    for (const e of this.entities.values()) {
      if (e.controller === playerId && e.cardType === "HERO") {
        const fromCard = resolveClassEnumFromCardId(e.cardId);
        if (fromCard) return fromCard;
        if (e.classEnum) return e.classEnum;
      }
    }
    return null;
  }

  getState() {
    const localClassEnum =
      this.localPlayerId != null ? this._resolvePlayerClassEnum(this.localPlayerId) : null;
    const oppClassEnum =
      this.opponentPlayerId != null
        ? this._resolvePlayerClassEnum(this.opponentPlayerId)
        : null;

    return {
      phase: this.phase,
      localPlayerId: this.localPlayerId,
      opponentPlayerId: this.opponentPlayerId,
      firstPlayerId: this.firstPlayerId,
      isCoin: this.isCoin,
      sideLabel: this.isCoin === null ? null : this.isCoin ? "后手" : "先手",
      friendlyClassEnum: localClassEnum,
      friendlyClassZh: localClassEnum ? CLASS_ENUM_TO_ZH[localClassEnum] || null : null,
      friendlyClassEn: localClassEnum ? CLASS_ENUM_TO_EN[localClassEnum] || null : null,
      opponentClassEnum: oppClassEnum,
      opponentClassZh: oppClassEnum ? CLASS_ENUM_TO_ZH[oppClassEnum] || null : null,
      opponentClassEn: oppClassEnum ? CLASS_ENUM_TO_EN[oppClassEnum] || null : null,
      mulliganCards: this.mulliganCards.map((c) => ({ ...c })),
      discoverCards: this.discoverCards.map((c) => ({ ...c })),
      discoverChoiceId: this.discoverChoiceId,
      ignoredMode: this.ignoredMode,
    };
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

  flush() {
    if (this._pendingChoice) {
      this._finalizePendingChoice();
    }
    // 发现不在 flush 里无条件收尾：日志按块追加，可能正好断在 3 个选项中间。
    // 只有已经攒够 3 个选项才定稿，否则留着等下一批（下一条非选项行也会收尾）。
    if (this._pendingDiscover && this._pendingDiscover.cards.length >= DISCOVER_OPTION_COUNT) {
      this._finalizePendingDiscover();
    }
  }

  feedLine(rawLine) {
    if (!rawLine || typeof rawLine !== "string") return;
    const m = rawLine.match(RE_GAMESTATE);
    if (!m) {
      // 非 GameState 行（PowerTaskList / PowerProcessor / ChoiceCardMgr…）意味着选牌块已经打完。
      //
      // 发现必须靠这一条收尾：块后面跟的全是非 GameState 行，而下一条 GameState 行要等玩家
      // 点完才来——实测 00:19:37 的发现块之后，下一条 GameState 是 00:19:53 的 SendChoices，
      // 隔了 16 秒。只认 GameState 行的话，条要等选完才闪一下，等于永远看不见。
      if (this._pendingDiscover) this._finalizePendingDiscover();
      return;
    }

    const logTime = m[1];
    const method = m[2];
    const body = m[3];

    // If a choice block was open and another GameState method arrives, finalize it first
    if (method !== "DebugPrintEntityChoices") {
      if (this._pendingChoice) this._finalizePendingChoice();
      if (this._pendingDiscover) this._finalizePendingDiscover();
    }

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

    m = body.match(RE_SHOW_ENTITY);
    if (m) {
      const entityId = Number(m[1] || m[2]);
      const cardId = (m[3] || "").trim();
      const e = this._ensureEntity(entityId);
      if (e && cardId) {
        e.cardId = cardId;
        if (isCoinCardId(cardId)) e.isCoinCard = true;
        // 奥秘只在触发那一刻才被 SHOW_ENTITY 揭名（见 D20）。
        if (e.isSecret) e.secretRevealed = true;
      }
      this._currentBlock = { type: "ENTITY", entityId };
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

  _applyPlayerResourceTag(p, tag, value) {
    if (!p) return false;
    if (tag === "RESOURCES") {
      p.resources = Number(value) || 0;
      return true;
    }
    if (tag === "RESOURCES_USED") {
      p.resourcesUsed = Number(value) || 0;
      return true;
    }
    if (tag === "TEMP_RESOURCES") {
      p.tempResources = Number(value) || 0;
      return true;
    }
    if (tag === "OVERLOAD_LOCKED") {
      p.overloadLocked = Number(value) || 0;
      return true;
    }
    if (tag === "CURRENT_PLAYER") {
      p.isCurrentPlayer = value === "1";
      return true;
    }
    return false;
  }

  _applyEntityCombatTag(e, tag, value) {
    if (!e) return;
    const isOne = value === "1";
    switch (tag) {
      case "ATK":
        e.atk = Number(value) || 0;
        break;
      case "HEALTH":
        e.health = Number(value) || 0;
        break;
      case "DAMAGE":
        e.damage = Number(value) || 0;
        break;
      case "ARMOR":
        e.armor = Number(value) || 0;
        break;
      case "COST": {
        const c = Number(value);
        e.cost = Number.isFinite(c) ? c : null;
        break;
      }
      case "TAG_LAST_KNOWN_COST_IN_HAND": {
        const c = Number(value);
        e.lastKnownCost = Number.isFinite(c) ? c : null;
        break;
      }
      case "SECRET":
        e.isSecret = isOne;
        break;
      case "QUEST":
      case "QUESTLINE":
        e.isQuest = isOne;
        break;
      case "SIDEQUEST":
      case "SIDE_QUEST":
        e.isSideQuest = isOne;
        break;
      case "SPELLPOWER":
        e.spellPower = Number(value) || 0;
        break;
      case "WINDFURY":
        e.windfury = Number(value) || 0;
        break;
      case "NUM_ATTACKS_THIS_TURN":
        e.numAttacksThisTurn = Number(value) || 0;
        break;
      case "TAUNT":
        e.taunt = isOne;
        break;
      case "DIVINE_SHIELD":
        e.divineShield = isOne;
        break;
      case "MEGA_WINDFURY":
        e.megaWindfury = isOne;
        break;
      case "FROZEN":
        e.frozen = isOne;
        break;
      case "EXHAUSTED":
        if (isOne && !e.exhausted) this._trackHeroPowerUse(e);
        e.exhausted = isOne;
        break;
      case "JUST_PLAYED":
        e.justPlayed = isOne;
        break;
      case "CHARGE":
        e.charge = isOne;
        break;
      case "RUSH":
        e.rush = isOne;
        break;
      case "CANT_ATTACK":
        e.cantAttack = isOne;
        break;
      case "CANT_ATTACK_HEROES":
        e.cantAttackHeroes = isOne;
        break;
      case "STEALTH":
        e.stealth = isOne;
        break;
      case "IMMUNE":
        e.immune = isOne;
        break;
      case "DORMANT":
        e.dormant = isOne;
        break;
      default:
        break;
    }
  }

  _applyBlockTag(block, tag, value) {
    if (block.type === "GAME") {
      if (tag === "GAME_SEED") {
        this.gameSeed = String(value).trim();
      }
      return;
    }
    if (block.type === "PLAYER") {
      const p = this._ensurePlayer(block.playerId);
      if (!p) return;
      if (tag === "HERO_ENTITY") {
        p.heroEntityId = Number(value);
      } else if (tag === "FIRST_PLAYER" && value === "1") {
        p.isFirstPlayer = true;
        this.firstPlayerId = p.playerId;
      } else if (tag === "PLAYSTATE") {
        p.playState = value;
      } else {
        this._applyPlayerResourceTag(p, tag, value);
      }
    } else if (block.type === "ENTITY") {
      const e = this._ensureEntity(block.entityId);
      if (!e) return;
      if (tag === "CONTROLLER") {
        const ctrl = Number(value);
        e.controller = ctrl;
        if (e.initialController === null) e.initialController = ctrl;
      } else if (tag === "CARDTYPE") {
        e.cardType = value;
      } else if (tag === "CLASS") {
        e.classEnum = value;
      } else if (tag === "ZONE") {
        this._setEntityZone(e, value);
        if (
          block.isFullEntity &&
          !this._initialSetupDone &&
          value === "HAND" &&
          e.zonePos === 5 &&
          (this.firstPlayerId == null || e.controller !== this.firstPlayerId)
        ) {
          e.isCoinCard = true;
        }
      } else if (tag === "ZONE_POSITION") {
        e.zonePos = Number(value) || 0;
        if (
          block.isFullEntity &&
          !this._initialSetupDone &&
          e.zone === "HAND" &&
          e.zonePos === 5 &&
          (this.firstPlayerId == null || e.controller !== this.firstPlayerId)
        ) {
          e.isCoinCard = true;
        }
      } else if (tag === "COIN_CARD" && value === "1") {
        e.isCoinCard = true;
        e.isCreated = false;
      } else if (tag === "CREATOR") {
        const cid = Number(value) || 0;
        e.creator = cid;
        if (cid > 1 && !e.isCoinCard) e.isCreated = true;
      } else if (tag === "CREATOR_DBID") {
        const dbid = Number(value) || 0;
        e.creatorDbId = dbid;
        if (dbid > 0 && !e.isCoinCard) e.isCreated = true;
      } else {
        this._applyEntityCombatTag(e, tag, value);
      }
    }
  }

  _handleTagChange(entityToken, tag, value) {
    if (entityToken === "GameEntity" || entityToken === "1") {
      if (tag === "STEP") {
        if (value === "BEGIN_MULLIGAN") {
          this.inBeginMulliganStep = true;
          this._initialSetupDone = true;
        } else if (value === "MAIN_READY" || value === "MAIN_START" || value === "MAIN_ACTION") {
          this.inBeginMulliganStep = false;
          this.mainGameStarted = true;
          if (this.phase === "MULLIGAN") {
            this._exitMulligan(`STEP=${value}`);
          }
        }
      } else if (tag === "NEXT_STEP") {
        if (value === "BEGIN_MULLIGAN") {
          this._initialSetupDone = true;
        } else if (value === "MAIN_READY") {
          this.inBeginMulliganStep = false;
          if (this.phase === "MULLIGAN") {
            this._exitMulligan("NEXT_STEP=MAIN_READY");
          }
        }
      } else if (tag === "TURN") {
        const t = Number(value) || 0;
        this.turn = t;
        this.displayTurn = t > 0 ? Math.ceil(t / 2) : 0;
        if (t >= 2) this.mainGameStarted = true;
        this.emit("tracker:update");
      } else if (tag === "STATE" && value === "COMPLETE") {
        if (this._emittedGameEndForGame) return;
        this._emittedGameEndForGame = true;
        if (this.phase === "MULLIGAN") {
          this._exitMulligan("STATE=COMPLETE");
        }
        // 对局结束还没选完的发现（例如直接投了）要一起清掉，否则贴牌条会留在屏幕上。
        this._exitDiscover("STATE=COMPLETE");
        this._pendingDiscover = null;
        let localId = this.localPlayerId;
        if (localId == null) {
          for (const e of this.entities.values()) {
            if (e.cardId && e.zone === "HAND" && this.players.has(e.controller)) {
              localId = e.controller;
              break;
            }
          }
          if (localId != null) {
            this.localPlayerId = localId;
            this.opponentPlayerId = localId === 1 ? 2 : localId === 2 ? 1 : null;
          }
        }
        const oppId = this.opponentPlayerId != null ? this.opponentPlayerId : localId === 1 ? 2 : localId === 2 ? 1 : null;
        const result = this._resolveGameResult(localId, oppId);
        const gameEndTs = Date.now();
        const turns = this.displayTurn;
        const durationSec = this.gameStartTs
          ? Math.max(0, Math.round((gameEndTs - this.gameStartTs) / 1000))
          : 0;
        const stateBeforeIdle = this.getState();
        const fingerprint = this.gameSeed
          ? `seed:${this.gameSeed}`
          : `${this.gameStartLogTime || "no_ts"}|${stateBeforeIdle.friendlyClassZh || ""}|${stateBeforeIdle.opponentClassZh || ""}|${turns}|${result}`;
        this.phase = "IDLE";
        this.emit("game:end", {
          ...this.getState(),
          result,
          turns,
          isCoin: this.isCoin,
          friendlyClassZh: stateBeforeIdle.friendlyClassZh,
          oppClassZh: stateBeforeIdle.opponentClassZh,
          gameStartTs: this.gameStartTs,
          gameEndTs,
          durationSec,
          gameSeed: this.gameSeed,
          gameStartLogTime: this.gameStartLogTime,
          fingerprint,
        });
        this.emit("state", this.getState());
        this.emit("tracker:update");
      }
      return;
    }

    const pid = this._resolvePlayerIdFromEntityToken(entityToken);
    if (pid !== null) {
      const p = this._ensurePlayer(pid);
      if (tag === "FIRST_PLAYER" && value === "1") {
        p.isFirstPlayer = true;
        this.firstPlayerId = pid;
      } else if (tag === "HERO_ENTITY") {
        p.heroEntityId = Number(value);
      } else if (tag === "PLAYSTATE") {
        p.playState = value;
      } else if (this._applyPlayerResourceTag(p, tag, value)) {
        this.emit("tracker:update");
      } else if (tag === "MULLIGAN_STATE") {
        if (
          (value === "WAITING" || value === "DONE") &&
          this.phase === "MULLIGAN" &&
          (this.localPlayerId === null || pid === this.localPlayerId)
        ) {
          this._exitMulligan(`MULLIGAN_STATE=${value}`);
        }
      }
      return;
    }

    const e = this._resolveEntityFromToken(entityToken);
    if (e) {
      if (tag === "ZONE") this._setEntityZone(e, value);
      else if (tag === "ZONE_POSITION") e.zonePos = Number(value) || 0;
      else if (tag === "CLASS") e.classEnum = value;
      else if (tag === "CARDTYPE") e.cardType = value;
      else if (tag === "CONTROLLER") {
        const ctrl = Number(value);
        e.controller = ctrl;
        if (e.initialController === null) e.initialController = ctrl;
      } else if (tag === "COIN_CARD" && value === "1") e.isCoinCard = true;
      else if (tag === "CREATOR") {
        const cid = Number(value) || 0;
        e.creator = cid;
        if (cid > 1 && !e.isCoinCard) e.isCreated = true;
      } else if (tag === "CREATOR_DBID") {
        const dbid = Number(value) || 0;
        e.creatorDbId = dbid;
        if (dbid > 0 && !e.isCoinCard) e.isCreated = true;
      } else {
        this._applyEntityCombatTag(e, tag, value);
      }
      this.emit("tracker:update");
    }
  }

  _handleEntityChoices(body) {
    let m = body.match(RE_CHOICES_HEADER);
    if (m) {
      if (this._pendingChoice) {
        this._finalizePendingChoice();
      }
      if (this._pendingDiscover) {
        this._finalizePendingDiscover();
      }
      const choiceId = Number(m[1]);
      const playerName = m[2].trim();
      const choiceType = m[3].trim();
      const countMin = Number(m[4]);
      const countMax = Number(m[5]);

      if (choiceType === "MULLIGAN" && !this._emittedMulliganForGame) {
        this._pendingChoice = {
          choiceId,
          playerName,
          countMax,
          localPlayerId: this._resolvePlayerIdFromEntityToken(playerName),
          cards: [],
          seenEntities: 0,
          hadCoinEntity: false,
        };
        return;
      }

      // 发现选牌（D25）：只认 GENERAL + 必选 1 张。真实日志里 ChoiceType 只有 GENERAL 和
      // MULLIGAN 两种取值（「GENERIC」这个名字不存在，实测 36 次 GENERAL、0 次 GENERIC）。
      // 收尾时还要正好 3 个选项且都带 cardId，所以「二选一」抉择和对手选牌都不会误触发。
      if (choiceType === "GENERAL" && countMin === 1 && countMax === 1) {
        this._pendingDiscover = { choiceId, cards: [], seenEntities: 0 };
        return;
      }

      this._pendingChoice = null;
      return;
    }

    if (!this._pendingChoice && !this._pendingDiscover) return;

    // 起手和发现共用同一套 Entities[i]= 行格式，只有收尾条件不同，所以这里统一取 pending。
    const pending = this._pendingChoice || this._pendingDiscover;

    m = body.match(RE_CHOICES_SOURCE);
    if (m) {
      const srcVal = m[1].trim();
      const playerMatch = srcVal.match(/player=(\d+)/);
      if (playerMatch) {
        const pid = Number(playerMatch[1]);
        pending.localPlayerId = pid;
        const p = this._ensurePlayer(pid);
        if (p && pending.playerName && !p.name) {
          p.name = pending.playerName;
          this.playerNameToId.set(pending.playerName, pid);
        }
      }
      return;
    }

    if (RE_CHOICES_HIDE.test(body)) {
      return;
    }

    m = body.match(RE_CHOICES_ENTITY);
    if (m) {
      const choiceIndex = Number(m[1]);
      const entityName = (m[2] || "").trim();
      const entityId = Number(m[3]);
      const zone = m[4];
      const zonePos = Number(m[5]) || 0;
      const inlineCardId = (m[6] || "").trim();
      const playerId = Number(m[7]);

      pending.seenEntities += 1;

      const tracked = this.entities.get(entityId);
      const resolvedCardId = inlineCardId || (tracked && tracked.cardId) || "";
      const resolvedZonePos =
        zonePos > 0
          ? zonePos
          : tracked && tracked.zonePos > 0
            ? tracked.zonePos
            : choiceIndex + 1;
      const resolvedName =
        entityName && !entityName.startsWith("UNKNOWN ENTITY")
          ? entityName
          : (tracked && tracked.entityName) || "";
      const isCoinEntity = Boolean(
        (tracked && tracked.isCoinCard) || isCoinCardId(resolvedCardId)
      );

      if (isCoinEntity) {
        pending.hadCoinEntity = true;
      } else if (resolvedCardId) {
        if (playerId > 0) {
          pending.localPlayerId = playerId;
          const p = this._ensurePlayer(playerId);
          if (p && pending.playerName && !p.name) {
            p.name = pending.playerName;
            this.playerNameToId.set(pending.playerName, playerId);
          }
        }

        const { isMainQuest, isSideQuest } = classifyQuestCard(tracked, {
          cardId: resolvedCardId,
        });
        pending.cards.push({
          entityId,
          zonePos: resolvedZonePos,
          zone: (tracked && tracked.zone) || zone,
          cardId: resolvedCardId,
          entityName: resolvedName,
          isQuest: isMainQuest,
          isSideQuest,
        });
      }

      // 起手的选项数就是 CountMax，收满即可定稿；发现不是（CountMax=1 但有 3 个选项），
      // 所以只在起手这条路上按计数收尾，发现等块结束信号。
      if (pending === this._pendingChoice && pending.seenEntities >= pending.countMax) {
        this._finalizePendingChoice();
      }
      return;
    }

    // Any other DebugPrintEntityChoices line terminates the pending block
    if (this._pendingChoice) this._finalizePendingChoice();
    if (this._pendingDiscover) this._finalizePendingDiscover();
  }

  /**
   * 定稿一次「发现」。
   *
   * 必须正好 3 个带 cardId 的选项——少了说明日志被截断（读到一半），多了说明不是三选一，
   * 两种情况都不出条：贴错位比不贴更糟。
   */
  _finalizePendingDiscover() {
    const pending = this._pendingDiscover;
    this._pendingDiscover = null;
    if (!pending) return;

    const cards = pending.cards.filter((c) => c.cardId);
    if (cards.length !== DISCOVER_OPTION_COUNT) return;

    this.discoverCards = cards.slice(0, DISCOVER_OPTION_COUNT);
    this.discoverChoiceId = pending.choiceId;
    const state = this.getState();
    this.emit("discover:start", state);
    this.emit("state", state);
  }

  _exitDiscover(reason) {
    if (!this.discoverCards.length) return;
    this.discoverCards = [];
    this.discoverChoiceId = null;
    const state = this.getState();
    this.emit("discover:end", { ...state, reason });
    this.emit("state", state);
  }

  _finalizePendingChoice() {
    const pending = this._pendingChoice;
    this._pendingChoice = null;
    if (!pending || pending.cards.length === 0) return;

    const localId = pending.localPlayerId || 1;
    const oppId = localId === 1 ? 2 : 1;

    this.localPlayerId = localId;
    this.opponentPlayerId = oppId;
    this.mulliganChoiceId = pending.choiceId;

    if (pending.hadCoinEntity) {
      this.isCoin = true;
    } else if (this.firstPlayerId != null) {
      this.isCoin = this.firstPlayerId !== localId;
    } else if (pending.cards.length >= 4 || pending.countMax >= 4) {
      this.isCoin = true;
    } else {
      this.isCoin = false;
    }

    const oppClassEnum = this._resolvePlayerClassEnum(oppId);
    if (!oppClassEnum || !CLASS_ENUM_TO_ZH[oppClassEnum]) {
      // Non-standard mode (e.g. Battlegrounds NEUTRAL hero or Adventure boss): do not pop overlay
      this.ignoredMode = true;
      this.mulliganCards = [];
      return;
    }

    this.ignoredMode = false;
    this.mulliganCards = [...pending.cards].sort(
      (a, b) => a.zonePos - b.zonePos || a.entityId - b.entityId
    );
    this.phase = "MULLIGAN";
    this._emittedMulliganForGame = true;

    const state = this.getState();
    this.emit("mulligan:start", state);
    this.emit("state", state);
  }

  _handleSendChoices(body) {
    const m = body.match(RE_SEND_CHOICES);
    if (!m) return;
    const choiceId = Number(m[1]);
    const choiceType = m[2].trim();
    if (choiceType === "MULLIGAN" && this.phase === "MULLIGAN") {
      this._exitMulligan("SendChoices");
      return;
    }
    // 发现选牌：选完就会发一条 GENERAL 的 SendChoices，id 对得上才收（防串场）。
    if (
      choiceType === "GENERAL" &&
      this.discoverCards.length &&
      (this.discoverChoiceId == null || choiceId === this.discoverChoiceId)
    ) {
      this._exitDiscover("SendChoices");
    }
  }

  _handleEntitiesChosen(body) {
    const m = body.match(RE_ENTITIES_CHOSEN);
    if (!m) return;
    const choiceId = Number(m[1]);

    // 发现选牌的另一个收尾信号，和起手互不影响。
    if (
      this.discoverCards.length &&
      (this.discoverChoiceId == null || choiceId === this.discoverChoiceId)
    ) {
      this._exitDiscover("EntitiesChosen");
    }

    if (this.phase !== "MULLIGAN") return;
    const playerName = m[2].trim();
    const pid = this._resolvePlayerIdFromEntityToken(playerName);
    const isLocalChoice =
      (this.mulliganChoiceId != null && choiceId === this.mulliganChoiceId) ||
      (pid !== null && this.localPlayerId !== null && pid === this.localPlayerId);
    if (isLocalChoice) {
      this._exitMulligan("EntitiesChosen");
    }
  }

  _resolveGameResult(localId, oppId) {
    const localPlayer = localId != null ? this.players.get(localId) : null;
    const oppPlayer = oppId != null ? this.players.get(oppId) : null;
    const ps = localPlayer ? localPlayer.playState : null;
    if (ps === "WON") return "win";
    if (ps === "LOST" || ps === "CONCEDED") return "loss";
    if (ps === "TIED") return "tie";

    const ops = oppPlayer ? oppPlayer.playState : null;
    if (ops === "WON") return "loss";
    if (ops === "LOST" || ops === "CONCEDED") return "win";
    if (ops === "TIED") return "tie";
    return "unknown";
  }

  _exitMulligan(reason) {
    if (this.phase !== "MULLIGAN") return;
    this.phase = "IN_GAME";
    const state = this.getState();
    this.emit("mulligan:end", { ...state, reason });
    this.emit("state", state);
  }
}

module.exports = {
  PowerLogParser,
};
