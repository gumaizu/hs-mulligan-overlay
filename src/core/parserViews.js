"use strict";

// 对外只读投影：把解析器内部的 players / entities 表整理成上层要用的结构。
//
// 从 `powerParser.js` 拆出（2026-12-10 纯结构重构，行为零变化）。方法通过原型装配回到
// PowerLogParser，`this` 仍是解析器实例，函数体逐字保留。
//
// 本文件所有方法都是纯读取：不修改任何状态、不发事件，返回的是浅拷贝。

const {
  CLASS_ENUM_TO_ZH,
  CLASS_ENUM_TO_EN,
  classifyQuestCard,
  resolveClassEnumFromCardId,
  normalizeCardId,
} = require("./constants");
const {
  ARRIVAL_LOCKS,
  HAND_LOCK_ENCHANTMENTS,
  DORMANT_ENCHANTMENT_IDS,
  exportDebugOptionsSnapshot,
} = require("./debugOptionsParser");
const {
  byZonePos,
  extractManaState,
  findPlayEntity,
  resolveHeroEntity,
  isSpellPowerCarrier,
  resolveAssembledInfo,
  applyDormantOverlay,
  filterHeraldEnchantments,
  projectHandCard,
} = require("./parserViewsHelpers");

const parserViewMethods = {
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
  },

  getBoardState() {
    const active = (this.phase === "IN_GAME" || (this.mainGameStarted && this.phase !== "IDLE")) && !this.ignoredMode;
    let localId = this.localPlayerId;
    if (localId == null) {
      for (const e of this.entities.values()) {
        if (e.cardId && !e.isCoinCard && e.cardType !== "ENCHANTMENT" && e.zone === "HAND" && e.controller && this.players.has(e.controller)) {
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
    const oppPlayer = oppId != null ? this.players.get(oppId) || null : null;
    const myMana = extractManaState(localPlayer);
    const oppMana = extractManaState(oppPlayer);
    const isMyTurn = Boolean(active && localPlayer && localPlayer.isCurrentPlayer);

    const friendlyMinions = [];
    const opponentMinions = [];
    const friendlyLocations = [];
    const opponentLocations = [];
    const friendlyHand = [];
    let spellPower = 0;
    // D46：对手法强原先完全没汇总，教练 Prompt 里看不到对面头像上的法强徽章
    let opponentSpellPower = 0;
    let hasActiveQuest = false;
    const activeQuestCardIdSet = new Set();
    const activeQuestDetails = [];

    // 手牌/场上附魔索引（D38）：过滤不可见与已离场附魔；黑暗之赐置顶，最多留 3 条。
    // 同时追踪萨满兆示计数（CATA_565t）与相邻加攻附魔值（CATA_153e.scriptDataNum1）。
    const enchantsByTarget = new Map();
    const lockedEntityIds = new Set();
    const allowedHandCardTypes = new Set();
    const dormantTurnsByTarget = new Map();
    let heraldCount = 0;
    let heraldAtkBonus = 0;
    for (const e of this.entities.values()) {
      const nid = normalizeCardId(e.cardId).toUpperCase();
      const isMine = e.controller === localId || (e.controller == null && e.initialController === localId);
      if (isMine && nid === "CATA_565T" && (e.zone === "PLAY" || e.zone === "GRAVEYARD")) {
        heraldCount += 1;
        heraldAtkBonus = Math.max(heraldAtkBonus, Number(e.scriptDataNum1) || 0);
      }
      if (e.cardType !== "ENCHANTMENT" || !e.attachedTo || e.zone === "GRAVEYARD" || e.zone === "REMOVEDFROMGAME") {
        continue;
      }
      if (localPlayer && localPlayer.entityId && e.attachedTo === localPlayer.entityId && ARRIVAL_LOCKS[nid]) {
        allowedHandCardTypes.add(ARRIVAL_LOCKS[nid]);
      }
      if (HAND_LOCK_ENCHANTMENTS.has(nid)) lockedEntityIds.add(e.attachedTo);
      if (DORMANT_ENCHANTMENT_IDS.has(nid) || e.dormant || Number(e.dormantTurns) > 0) {
        const dt = Math.max(Number(e.scriptDataNum1) || 0, Number(e.dormantTurns) || 0, e.dormant ? 1 : 0);
        if (dt > 0) dormantTurnsByTarget.set(e.attachedTo, Math.max(dormantTurnsByTarget.get(e.attachedTo) || 0, dt));
      }
      if (e.enchantmentInvisible) continue;
      const sNum1 = Number(e.scriptDataNum1) || 0;
      if (isMine && nid === "CATA_153E" && sNum1 > 0) heraldAtkBonus = Math.max(heraldAtkBonus, sNum1);
      const list = enchantsByTarget.get(e.attachedTo) || [];
      const item = {
        cardId: String(e.cardId || "").trim(),
        name: String(e.entityName || "").trim(),
        isDarkGift: Boolean(e.isNightmareBonus),
      };
      if (sNum1 > 0) item.scriptDataNum1 = sNum1;
      list.push(item);
      enchantsByTarget.set(e.attachedTo, list);
    }
    for (const [tid, list] of enchantsByTarget.entries()) {
      list.sort((a, b) => Number(b.isDarkGift) - Number(a.isDarkGift));
      if (list.length > 3) enchantsByTarget.set(tid, list.slice(0, 3));
    }
    const enchCtx = { enchantsByTarget, lockedEntityIds, allowedHandCardTypes };

    for (const e of this.entities.values()) {
      if (e.controller === localId && e.zone === "PLAY") {
        if (e.cardType === "MINION") {
          const minion = { ...e };
          applyDormantOverlay(minion, e, dormantTurnsByTarget);
          const asm = resolveAssembledInfo(e, this.entities);
          if (asm) minion.assembled = asm;
          const heraldEnch = filterHeraldEnchantments(enchantsByTarget.get(e.id));
          if (heraldEnch) minion.enchantments = heraldEnch;
          friendlyMinions.push(minion);
        } else if (e.cardType === "LOCATION") {
          friendlyLocations.push({ ...e });
        }
        if (isSpellPowerCarrier(e)) spellPower += e.spellPower;
      } else if (e.controller === localId && e.zone === "SECRET") {
        const { isMainQuest, isSideQuest, isQuestLike } = classifyQuestCard(e);
        if (isMainQuest) {
          hasActiveQuest = true;
        }
        if (isQuestLike && e.cardId) {
          const cid = String(e.cardId).trim();
          activeQuestCardIdSet.add(cid);
          activeQuestDetails.push({
            id: e.id,
            cardId: cid,
            name: String(e.entityName || "").trim(),
            progress: Number(e.questProgress) || 0,
            total: Number(e.questProgressTotal) || 0,
            isSideQuest: Boolean(isSideQuest),
          });
        }
      } else if (e.controller === oppId && e.zone === "PLAY") {
        if (e.cardType === "MINION") {
          const oppMinion = { ...e };
          applyDormantOverlay(oppMinion, e, dormantTurnsByTarget);
          opponentMinions.push(oppMinion);
        } else if (e.cardType === "LOCATION") {
          opponentLocations.push({ ...e });
        }
        // 与我方法强同口径：随从 / 英雄 / 武器上的 SPELLPOWER 都算
        if (isSpellPowerCarrier(e)) opponentSpellPower += e.spellPower;
      } else if (e.controller === localId && e.zone === "HAND") {
        // 附魔不是手牌：跟着被附魔的牌一起躺在 HAND 区，混进来会凭空多出手牌数
        if (e.cardType === "ENCHANTMENT") continue;
        friendlyHand.push(projectHandCard(e, this.entities, enchCtx));
      }
    }

    friendlyMinions.sort(byZonePos);
    opponentMinions.sort(byZonePos);
    friendlyLocations.sort(byZonePos);
    opponentLocations.sort(byZonePos);
    friendlyHand.sort(byZonePos);
    activeQuestDetails.sort((a, b) => Number(a.isSideQuest) - Number(b.isSideQuest) || a.id - b.id);

    return {
      active,
      phase: this.phase,
      turn: this.turn,
      displayTurn: this.displayTurn,
      isMyTurn,
      availableMana: myMana.availableMana,
      resources: myMana.resources,
      resourcesUsed: myMana.resourcesUsed,
      tempResources: myMana.tempResources,
      overloadLocked: myMana.overloadLocked,
      overloadOwed: myMana.overloadOwed,
      opponentAvailableMana: oppMana.availableMana,
      opponentResources: oppMana.resources,
      opponentResourcesUsed: oppMana.resourcesUsed,
      opponentTempResources: oppMana.tempResources,
      opponentOverloadLocked: oppMana.overloadLocked,
      opponentOverloadOwed: oppMana.overloadOwed,
      spellPower,
      opponentSpellPower,
      friendlyHero: resolveHeroEntity(this.players, this.entities, localId),
      opponentHero: resolveHeroEntity(this.players, this.entities, oppId),
      friendlyWeapon: findPlayEntity(this.entities, localId, "WEAPON"),
      opponentWeapon: findPlayEntity(this.entities, oppId, "WEAPON"),
      friendlyHeroPower: findPlayEntity(this.entities, localId, "HERO_POWER"),
      opponentHeroPower: findPlayEntity(this.entities, oppId, "HERO_POWER"),
      friendlyMinions,
      opponentMinions,
      friendlyLocations,
      opponentLocations,
      friendlyHand,
      handCount: friendlyHand.length,
      hasActiveQuest,
      activeQuestCardIds: [...activeQuestCardIdSet],
      activeQuestDetails,
      debugOptions: exportDebugOptionsSnapshot(this._debugOptions),
      ...(heraldCount > 0 ? { heraldCount } : {}),
      ...(heraldAtkBonus > 0 ? { heraldAtkBonus } : {}),
    };
  },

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
  },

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
  },
};

module.exports = { parserViewMethods };
