"use strict";

// 选牌状态机（起手 + 发现）：DebugPrintEntityChoices / SendChoices / DebugPrintEntitiesChosen。
//
// 从 `powerParser.js` 拆出（2026-12-10 纯结构重构，行为零变化）。方法通过原型装配回到
// PowerLogParser，`this` 仍是解析器实例，函数体逐字保留。
//
// 两条定稿规矩只写在本文件：
//   · 起手按 CountMax 收满即定稿；
//   · 发现必须靠「非 GameState 行」或 SendChoices / EntitiesChosen 定稿，绝不在 flush 里无条件收尾。

const { CLASS_ENUM_TO_ZH, isCoinCardId, classifyQuestCard } = require("./constants");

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
const NON_DISCOVER_BUTTON_IDS = new Set(["TIME_000TA", "TIME_000TB"]);

const choiceMethods = {
  flush() {
    if (this._pendingChoice) {
      this._finalizePendingChoice();
    }
    // 发现不在 flush 里无条件收尾：日志按块追加，可能正好断在 3 个选项中间。
    // 只有已经攒够 3 个选项才定稿，否则留着等下一批（下一条非选项行也会收尾）。
    if (this._pendingDiscover && this._pendingDiscover.cards.length >= DISCOVER_OPTION_COUNT) {
      this._finalizePendingDiscover();
    }
  },

  /**
   * 非 GameState 行（PowerTaskList / PowerProcessor / ChoiceCardMgr…）意味着选牌块已经打完。
   *
   * 发现必须靠这一条收尾：块后面跟的全是非 GameState 行，而下一条 GameState 行要等玩家
   * 点完才来——实测 00:19:37 的发现块之后，下一条 GameState 是 00:19:53 的 SendChoices，
   * 隔了 16 秒。只认 GameState 行的话，条要等选完才闪一下，等于永远看不见。
   */
  _finalizeDiscoverOnNonGameStateLine() {
    if (this._pendingDiscover) this._finalizePendingDiscover();
  },

  /** 新一条 GameState 行到来前，先把上一块选牌收尾（发现块本身不认 GameState 定稿）。 */
  _finalizeChoicesBeforeGameState(method) {
    if (method === "DebugPrintEntityChoices") return;
    if (this._pendingChoice) this._finalizePendingChoice();
    if (this._pendingDiscover) this._finalizePendingDiscover();
  },

  /** 严格判定是否属于对手/他人的选牌，防对手发现弹出我方贴牌条或触发 AI 发现。 */
  _isForeignChoice(playerName, choicePlayerId) {
    if (this.localPlayerId == null) return false;
    if (choicePlayerId != null && choicePlayerId !== this.localPlayerId) return true;
    const localPlayer = this.players.get(this.localPlayerId);
    if (localPlayer && localPlayer.name && playerName && playerName !== localPlayer.name) {
      return true;
    }
    return false;
  },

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

      // 发现选牌（D25）：只认 GENERAL + 必选 1 张，且必须是我方本地玩家自己的选牌。
      if (choiceType === "GENERAL" && countMin === 1 && countMax === 1) {
        const choicePlayerId = this._resolvePlayerIdFromEntityToken(playerName);
        if (this._isForeignChoice(playerName, choicePlayerId)) {
          this._pendingDiscover = null;
          return;
        }
        this._pendingDiscover = {
          choiceId,
          playerName,
          choicePlayerId,
          cards: [],
          seenEntities: 0,
          visibleInlineCount: 0,
          discoverLayout: true,
        };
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
        if (pending === this._pendingDiscover) {
          pending.choicePlayerId = pid;
          if (this._isForeignChoice(pending.playerName, pid)) {
            this._pendingDiscover = null;
            return;
          }
        } else {
          pending.localPlayerId = pid;
        }
        const p = this._ensurePlayer(pid);
        if (
          p &&
          pending.playerName &&
          !p.name &&
          (pending === this._pendingChoice || this.localPlayerId == null || pid === this.localPlayerId)
        ) {
          p.name = pending.playerName;
          this.playerNameToId.set(pending.playerName, pid);
        }
      }
      // P2：透传「发现来源牌」。`Source=[entityName=淹没的地图 id=96 cardId=TLC_442 player=2]`
      // 里触发本次发现的实体 id / cardId 此前被整行丢弃，导致发现 Prompt 拿不到来源效果。
      // cardId 为空（如英雄 / GameEntity）时，用 id 回查实体表兜底。
      const idMatch = srcVal.match(/\bid=(\d+)/);
      const cardMatch = srcVal.match(/\bcardId=([A-Za-z0-9_]*)/);
      const nameMatch = srcVal.match(/entityName=([^\]]*?)\s+id=/);
      if (idMatch) {
        const sourceEntityId = Number(idMatch[1]);
        const tracked = this.entities.get(sourceEntityId);
        const inlineCardId = cardMatch ? String(cardMatch[1] || "").trim() : "";
        pending.sourceEntityId = sourceEntityId;
        pending.sourceCardId = inlineCardId || (tracked && tracked.cardId) || "";
        if (nameMatch) pending.sourceEntityName = nameMatch[1].trim();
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
      const isInlineVisible = Boolean(
        inlineCardId || (entityName && !entityName.startsWith("UNKNOWN ENTITY"))
      );
      if (pending === this._pendingDiscover) {
        if (playerId > 0) {
          if (pending.choicePlayerId == null) pending.choicePlayerId = playerId;
          if (this._isForeignChoice(pending.playerName, playerId)) {
            this._pendingDiscover = null;
            return;
          }
        }
        if (isInlineVisible) pending.visibleInlineCount = (pending.visibleInlineCount || 0) + 1;
      }

      const tracked = this.entities.get(entityId);
      const resolvedCardId = (tracked && tracked.cardId) || inlineCardId || "";
      if (pending === this._pendingDiscover) {
        const upCid = String(resolvedCardId || "").toUpperCase();
        if (
          NON_DISCOVER_BUTTON_IDS.has(upCid) ||
          zone === "PLAY" ||
          (tracked && tracked.zone === "PLAY") ||
          choiceIndex !== pending.seenEntities - 1
        ) {
          pending.discoverLayout = false;
        }
      }
      const resolvedZonePos =
        zonePos > 0
          ? zonePos
          : tracked && tracked.zonePos > 0
            ? tracked.zonePos
            : choiceIndex + 1;
      const inlineMatchesTracked =
        !inlineCardId || !tracked || !tracked.cardId || inlineCardId === tracked.cardId;
      const resolvedName =
        inlineMatchesTracked && entityName && !entityName.startsWith("UNKNOWN ENTITY")
          ? entityName
          : (tracked && tracked.entityName) || "";
      const isCoinEntity = Boolean(
        (tracked && tracked.isCoinCard) || isCoinCardId(resolvedCardId)
      );

      if (isCoinEntity) {
        pending.hadCoinEntity = true;
      } else if (resolvedCardId) {
        if (playerId > 0) {
          if (pending === this._pendingChoice) pending.localPlayerId = playerId;
          const p = this._ensurePlayer(playerId);
          if (
            p &&
            pending.playerName &&
            !p.name &&
            (pending === this._pendingChoice || this.localPlayerId == null || playerId === this.localPlayerId)
          ) {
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
  },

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
    if (this._isForeignChoice(pending.playerName, pending.choicePlayerId)) return;
    // 候选行全部为 UNKNOWN ENTITY 且行内无 cardId 时必为隐藏态对手发现，哪怕实体表曾被 REVEALED 也不出条。
    if ((pending.visibleInlineCount || 0) === 0) return;

    const cards = pending.cards.filter((c) => c.cardId);
    if (cards.length < 2 || cards.length > 4) return;

    const allowDiscoverStrip =
      pending.discoverLayout !== false && cards.length === DISCOVER_OPTION_COUNT;
    this.generalChoiceCards = cards.slice(0, 4);
    this.generalChoiceId = pending.choiceId;
    if (allowDiscoverStrip) {
      this.discoverCards = cards.slice(0, DISCOVER_OPTION_COUNT);
      this.discoverChoiceId = pending.choiceId;
    }

    // P2：来源牌（触发本次发现的牌）随 payload 一起透传，供发现 Prompt 注入效果文本。
    const source = pending.sourceCardId || pending.sourceEntityId != null
      ? {
          sourceEntityId: pending.sourceEntityId != null ? pending.sourceEntityId : null,
          sourceCardId: pending.sourceCardId || "",
          sourceEntityName: pending.sourceEntityName || "",
        }
      : null;

    const state = this.getState();
    this.emit("choice:start", {
      choiceId: pending.choiceId,
      cards: this.generalChoiceCards.map((c) => ({ ...c })),
      source,
      discoverLayout: pending.discoverLayout !== false,
      state,
    });
    if (allowDiscoverStrip) {
      this.emit("discover:start", state);
      this.emit("state", state);
    }
  },

  _exitDiscover(reason) {
    const hadDiscover = this.discoverCards.length > 0;
    const hadChoice = this.generalChoiceCards.length > 0;
    if (!hadDiscover && !hadChoice) return;
    this.discoverCards = [];
    this.discoverChoiceId = null;
    this.generalChoiceCards = [];
    this.generalChoiceId = null;
    if (hadChoice) {
      this.emit("choice:end", { reason });
    }
    if (hadDiscover) {
      const state = this.getState();
      this.emit("discover:end", { ...state, reason });
      this.emit("state", state);
    }
  },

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
  },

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
      (this.discoverCards.length || this.generalChoiceCards.length) &&
      ((this.discoverChoiceId == null && this.generalChoiceId == null) ||
        choiceId === this.discoverChoiceId ||
        choiceId === this.generalChoiceId)
    ) {
      this._exitDiscover("SendChoices");
    }
  },

  _handleEntitiesChosen(body) {
    const m = body.match(RE_ENTITIES_CHOSEN);
    if (!m) return;
    const choiceId = Number(m[1]);

    // 发现选牌的另一个收尾信号，和起手互不影响。
    if (
      (this.discoverCards.length || this.generalChoiceCards.length) &&
      ((this.discoverChoiceId == null && this.generalChoiceId == null) ||
        choiceId === this.discoverChoiceId ||
        choiceId === this.generalChoiceId)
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
  },
};

module.exports = { choiceMethods };
