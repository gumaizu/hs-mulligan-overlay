"use strict";

// tag 落库：把日志里的 tag=KEY value=X 写进玩家 / 实体字段。
//
// 从 `powerParser.js` 拆出（2026-12-10 纯结构重构，行为零变化）。方法通过原型装配回到
// PowerLogParser，`this` 仍是解析器实例，函数体逐字保留。
//
// 分工：`_handleTagChange` 的三路分发留在 powerParser，本文件只负责「玩家」和「实体」两路；
// 块内 tag（FULL_ENTITY 后的缩进 tag 行）走 `_applyBlockTag`，两条入口共用 `_applyEntityCombatTag`。

const { isCoinCardId } = require("./constants");
const { invalidateDebugOptions } = require("./debugOptionsParser");

const PLAYER_LEVEL_TAGS = new Set([
  "RESOURCES",
  "RESOURCES_USED",
  "TEMP_RESOURCES",
  "PLAYSTATE",
  "CURRENT_PLAYER",
  "FIRST_PLAYER",
  "NUM_TURNS_IN_PLAY",
  "MULLIGAN_STATE",
  "OVERLOAD_OWED",
  "OVERLOAD_LOCKED",
  "NUM_CARDS_PLAYED_THIS_TURN",
]);

const tagApplierMethods = {
  _maybeBindUnknownPlayerName(entityToken, tag) {
    if (!PLAYER_LEVEL_TAGS.has(tag)) return null;
    const raw = String(entityToken || "").trim();
    if (!raw || raw === "GameEntity" || raw === "UNKNOWN HUMAN PLAYER" || /^\d+$/.test(raw) || raw.startsWith("[")) {
      return null;
    }
    if (this.playerNameToId && this.playerNameToId.has(raw)) {
      return this.playerNameToId.get(raw);
    }
    if (!this.players || typeof this.players.values !== "function") return null;
    let unnamed = [...this.players.values()].filter(
      (p) => p && (!p.name || p.name === "UNKNOWN HUMAN PLAYER")
    );
    if (unnamed.length > 1 && this.localPlayerId != null) {
      const nonLocal = unnamed.filter((p) => p.playerId !== this.localPlayerId);
      if (nonLocal.length === 1) unnamed = nonLocal;
    }
    if (unnamed.length !== 1) return null;
    const target = unnamed[0];
    target.name = raw;
    if (this.playerNameToId) this.playerNameToId.set(raw, target.playerId);
    return target.playerId;
  },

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
    if (tag === "OVERLOAD_OWED") {
      p.overloadOwed = Number(value) || 0;
      return true;
    }
    if (tag === "CURRENT_PLAYER") {
      p.isCurrentPlayer = value === "1";
      invalidateDebugOptions(this._debugOptions);
      return true;
    }
    return false;
  },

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
      case "DORMANT": {
        const dv = Number(value) || 0;
        e.dormant = dv > 0;
        e.dormantTurns = dv;
        break;
      }
      case "DURABILITY":
        e.durability = Number(value) || 0;
        break;
      case "LIFESTEAL":
        e.lifesteal = isOne;
        break;
      case "POISONOUS":
        e.poisonous = isOne;
        break;
      case "REBORN":
        e.reborn = isOne;
        break;
      case "ELUSIVE":
      case "CANT_BE_TARGETED_BY_SPELLS":
      case "CANT_BE_TARGETED_BY_HERO_POWERS":
        e.elusive = isOne;
        break;
      case "SILENCED":
        e.silenced = isOne;
        break;
      case "CANT_PLAY":
      case "LITERALLY_UNPLAYABLE":
      case "HERO_POWER_DISABLED":
        e.cantPlay = isOne;
        break;
      case "PASSIVE":
        e.isPassive = isOne;
        break;
      case "NUM_TURNS_IN_PLAY":
        e.numTurnsInPlay = Number(value) || 0;
        break;
      case "TAG_SCRIPT_DATA_ENT_1":
        e.scriptDataEnt1 = Number(value) || 0;
        break;
      case "LOCATION_ACTION_COOLDOWN":
        e.locationCooldown = Number(value) || 0;
        break;
      // 附魔挂载点（D38）：CARDTYPE=ENCHANTMENT 的实体会带 ATTACHED=<被附魔实体ID>。
      // 手牌上的附魔（如「黑暗之赐」）只能靠这条链认出来，光看手牌实体本身看不出来。
      case "ATTACHED":
        e.attachedTo = Number(value) || 0;
        break;
      // 黑暗之赐（EDR_102t）：发现阶段挂在候选上的法术实体 ID；选入手牌后才落为 ENCHANTMENT。
      case "DARK_GIFT_ENTITY":
        e.darkGiftEntityId = Number(value) || 0;
        break;
      case "HAS_DARK_GIFT":
        e.hasDarkGift = isOne;
        break;
      case "EXTRA_MINION_BATTLECRIES_BASE":
        e.extraBattlecries = Number(value) || 0;
        break;
      case "IS_NIGHTMARE_BONUS":
        e.isNightmareBonus = isOne;
        break;
      case "ENCHANTMENT_INVISIBLE":
        e.enchantmentInvisible = isOne;
        break;
      case "QUEST_PROGRESS":
        e.questProgress = Number(value) || 0;
        break;
      case "QUEST_PROGRESS_TOTAL":
        e.questProgressTotal = Number(value) || 0;
        break;
      // 兹伊的力量：实战日志用该 tag 记随从计数（第5张双倍战吼，随后清零）。
      case "TAG_SCRIPT_DATA_NUM_1":
        e.scriptDataNum1 = Number(value) || 0;
        break;
      // 黑暗帝国「拼装」三兄弟（D39）。真实日志里三条一起出现，指向同一个组件：
      //   ASSEMBLED_MINION=1                  → 这个随从是拼装产物
      //   CRAFTABLE_SECOND_HALF_DBID=126892   → 组件的 dbfId（最可靠，实体离场也还在）
      //   4973=169                            → 组件的实体 ID（拿不到中文名时的兜底）
      // 注意 4973 没有名字，只能用数字当 case；它和「组件实体ID」的对应关系是实测出来的。
      case "ASSEMBLED_MINION":
        e.assembledMinion = isOne;
        break;
      case "CRAFTABLE_SECOND_HALF_DBID":
        e.craftableSecondHalfDbId = Number(value) || 0;
        break;
      case "4973":
        e.assembledComponentId = Number(value) || 0;
        break;
      default:
        break;
    }
  },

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
  },

  /** TAG_CHANGE 的「玩家」一路（token 先解析成 playerId）。 */
  _applyPlayerTagChange(pid, tag, value) {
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
  },

  /** TAG_CHANGE 的「实体」一路（token 已解析成实体）。 */
  _applyEntityTagChange(e, tag, value) {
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
  },

  /** 回溯（Rewind）复用实体 ID 前清空旧战斗/词条/黑暗之赐状态，并解绑旧附魔防残留。 */
  _resetEntityOnFullUpdate(e) {
    if (!e) return;
    Object.assign(e, {
      atk: 0,
      health: 0,
      damage: 0,
      armor: 0,
      cost: null,
      lastKnownCost: null,
      spellPower: 0,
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
      cantPlay: false,
      isPassive: false,
      locationCooldown: 0,
      attachedTo: 0,
      darkGiftEntityId: 0,
      hasDarkGift: false,
      extraBattlecries: 0,
      isNightmareBonus: false,
      enchantmentInvisible: false,
      assembledMinion: false,
      craftableSecondHalfDbId: 0,
      assembledComponentId: 0,
      questProgress: 0,
      questProgressTotal: 0,
      scriptDataNum1: 0,
      scriptDataEnt1: 0,
      dormantTurns: 0,
      numTurnsInPlay: null,
    });
    for (const other of this.entities.values()) {
      if (other && other.cardType === "ENCHANTMENT" && other.attachedTo === e.id) {
        other.attachedTo = 0;
      }
    }
  },

  /** CHANGE_ENTITY 变形/变身：保留位置/控制权，清理旧瞬态战斗属性后按新牌加载。 */
  _handleChangeEntity(entityId, cardId) {
    const e = this._ensureEntity(entityId);
    if (e) {
      this._resetEntityOnFullUpdate(e);
      if (e.zone === "PLAY" && (!e.cardType || e.cardType === "MINION")) {
        e.numTurnsInPlay = 0;
      }
      if (cardId) {
        if (e.cardId && e.cardId !== cardId) {
          e.entityName = "";
        }
        e.cardId = cardId;
        e.isCoinCard = isCoinCardId(cardId);
      }
    }
    this._currentBlock = { type: "ENTITY", entityId, isFullEntity: false };
  },
};

module.exports = { tagApplierMethods };
