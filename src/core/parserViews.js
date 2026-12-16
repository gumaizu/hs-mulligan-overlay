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
    const oppPlayer = oppId != null ? this.players.get(oppId) || null : null;
    const resources = localPlayer ? localPlayer.resources : 0;
    const resourcesUsed = localPlayer ? localPlayer.resourcesUsed : 0;
    const tempResources = localPlayer ? localPlayer.tempResources : 0;
    const overloadLocked = localPlayer ? localPlayer.overloadLocked : 0;
    const overloadOwed = localPlayer ? localPlayer.overloadOwed || 0 : 0;
    const availableMana = localPlayer
      ? Math.max(0, resources + tempResources - resourcesUsed - overloadLocked)
      : 0;
    const opponentResources = oppPlayer ? oppPlayer.resources || 0 : 0;
    const opponentResourcesUsed = oppPlayer ? oppPlayer.resourcesUsed || 0 : 0;
    const opponentTempResources = oppPlayer ? oppPlayer.tempResources || 0 : 0;
    const opponentOverloadLocked = oppPlayer ? oppPlayer.overloadLocked || 0 : 0;
    const opponentOverloadOwed = oppPlayer ? oppPlayer.overloadOwed || 0 : 0;
    const opponentAvailableMana = oppPlayer
      ? Math.max(
          0,
          opponentResources +
            opponentTempResources -
            opponentResourcesUsed -
            opponentOverloadLocked
        )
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

    const resolveWeapon = (pid) => {
      if (pid == null) return null;
      for (const e of this.entities.values()) {
        if (e.controller === pid && e.cardType === "WEAPON" && e.zone === "PLAY") {
          return { ...e };
        }
      }
      return null;
    };

    const byPos = (a, b) => (a.zonePos || 0) - (b.zonePos || 0) || a.id - b.id;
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
      if (
        e.cardType !== "ENCHANTMENT" ||
        !e.attachedTo ||
        e.zone === "GRAVEYARD" ||
        e.zone === "REMOVEDFROMGAME"
      ) {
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
      if (isMine && nid === "CATA_153E" && sNum1 > 0) {
        heraldAtkBonus = Math.max(heraldAtkBonus, sNum1);
      }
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

    // 拼装产物（D39）：ASSEMBLED_MINION=1 的随从，组件靠 CRAFTABLE_SECOND_HALF_DBID（dbfId）
    // 或 4973（组件实体 ID）指认。dbfId 更可靠——组件实体打出后就离场了，tag 还留着。
    // 这里只搬原始事实（dbfId / 组件实体 ID / 组件 cardId），中文名与效果交给 boardSnapshot 解析。
    const resolveAssembled = (e) => {
      if (!e || !e.assembledMinion) return null;
      const componentId = Number(e.assembledComponentId) || 0;
      const comp = componentId ? this.entities.get(componentId) : null;
      return {
        dbId: Number(e.craftableSecondHalfDbId) || 0,
        componentId,
        componentCardId: String((comp && comp.cardId) || "").trim(),
      };
    };

    for (const e of this.entities.values()) {
      if (e.controller === localId && e.zone === "PLAY") {
        if (e.cardType === "MINION") {
          const minion = { ...e };
          const dt = Math.max(Number(e.dormantTurns) || 0, dormantTurnsByTarget.get(e.id) || 0);
          if (dt > 0) {
            minion.dormant = true;
            minion.dormantTurns = dt;
          }
          const asm = resolveAssembled(e);
          if (asm) minion.assembled = asm;
          const mEnch = enchantsByTarget.get(e.id);
          const heraldEnch = mEnch && mEnch.filter((x) => normalizeCardId(x.cardId).toUpperCase() === "CATA_153E");
          if (heraldEnch && heraldEnch.length > 0) minion.enchantments = heraldEnch.map((x) => ({ ...x }));
          friendlyMinions.push(minion);
        } else if (e.cardType === "LOCATION") {
          friendlyLocations.push({ ...e });
        }
        if (
          e.spellPower &&
          (e.cardType === "MINION" || e.cardType === "HERO" || e.cardType === "WEAPON")
        ) {
          spellPower += e.spellPower;
        }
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
          const dt = Math.max(Number(e.dormantTurns) || 0, dormantTurnsByTarget.get(e.id) || 0);
          if (dt > 0) {
            oppMinion.dormant = true;
            oppMinion.dormantTurns = dt;
          }
          opponentMinions.push(oppMinion);
        } else if (e.cardType === "LOCATION") {
          opponentLocations.push({ ...e });
        }
        // 与我方法强同口径：随从 / 英雄 / 武器上的 SPELLPOWER 都算
        if (
          e.spellPower &&
          (e.cardType === "MINION" || e.cardType === "HERO" || e.cardType === "WEAPON")
        ) {
          opponentSpellPower += e.spellPower;
        }
      } else if (e.controller === localId && e.zone === "HAND") {
        // 附魔不是手牌：跟着被附魔的牌一起躺在 HAND 区，混进来会凭空多出手牌数
        if (e.cardType === "ENCHANTMENT") continue;
        const card = { ...e };
        if (
          lockedEntityIds.has(e.id) ||
          (allowedHandCardTypes.size > 0 && e.cardType && !allowedHandCardTypes.has(e.cardType))
        ) {
          card.cantPlay = true;
        }
        if (e.hasDarkGift) card.hasDarkGift = true;
        if (Number(e.extraBattlecries) > 0) card.extraBattlecries = Number(e.extraBattlecries);
        const ench = enchantsByTarget.get(e.id);
        if (ench) card.enchantments = ench.map((x) => ({ ...x }));
        if (
          e.hasDarkGift &&
          !(card.enchantments && card.enchantments.some((x) => x.isDarkGift)) &&
          e.darkGiftEntityId
        ) {
          const dg = this.entities.get(e.darkGiftEntityId);
          if (dg && dg.cardId) {
            const fb = {
              cardId: String(dg.cardId).trim(),
              name: String(dg.entityName || "").trim(),
              isDarkGift: true,
            };
            card.enchantments = [fb, ...(card.enchantments || [])].slice(0, 3);
          }
        }
        const asm = resolveAssembled(e);
        if (asm) card.assembled = asm;
        friendlyHand.push(card);
      }
    }

    friendlyMinions.sort(byPos);
    opponentMinions.sort(byPos);
    friendlyLocations.sort(byPos);
    opponentLocations.sort(byPos);
    friendlyHand.sort(byPos);
    activeQuestDetails.sort((a, b) => Number(a.isSideQuest) - Number(b.isSideQuest) || a.id - b.id);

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
      overloadOwed,
      opponentAvailableMana,
      opponentResources,
      opponentResourcesUsed,
      opponentTempResources,
      opponentOverloadLocked,
      opponentOverloadOwed,
      spellPower,
      opponentSpellPower,
      friendlyHero: resolveHero(localId),
      opponentHero: resolveHero(oppId),
      friendlyWeapon: resolveWeapon(localId),
      opponentWeapon: resolveWeapon(oppId),
      friendlyHeroPower: resolveHeroPower(localId),
      opponentHeroPower: resolveHeroPower(oppId),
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
