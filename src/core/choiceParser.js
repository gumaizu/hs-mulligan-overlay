"use strict";

// 选牌状态机（起手 + 发现）：DebugPrintEntityChoices / SendChoices / DebugPrintEntitiesChosen。
//
// 从 `powerParser.js` 拆出（2026-12-10 纯结构重构，行为零变化）。方法通过原型装配回到
// PowerLogParser，`this` 仍是解析器实例，函数体逐字保留。
//
// 两条定稿规矩只写在本文件：
//   · 起手按 CountMax 收满即定稿；
//   · 发现必须靠「非 GameState 行」或 SendChoices / EntitiesChosen 定稿，绝不在 flush 里无条件收尾。

const { CLASS_ENUM_TO_ZH } = require("./constants");
const {
  DISCOVER_OPTION_COUNT,
  parseChoiceHeaderLine,
  parseChoiceSourceLine,
  isChoicesHideLine,
  parseChoiceEntityLine,
  parseSendChoicesLine,
  parseEntitiesChosenLine,
  normalizeChoiceCandidate,
  buildDiscoverSourcePayload,
} = require("./choiceParserHelpers");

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
    const hdr = parseChoiceHeaderLine(body);
    if (hdr) {
      if (this._pendingChoice) {
        this._finalizePendingChoice();
      }
      if (this._pendingDiscover) {
        this._finalizePendingDiscover();
      }
      const { choiceId, playerName, choiceType, countMin, countMax } = hdr;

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

    const src = parseChoiceSourceLine(body);
    if (src) {
      if (src.playerId != null) {
        const pid = src.playerId;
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
      if (src.sourceEntityId != null) {
        const tracked = this.entities.get(src.sourceEntityId);
        pending.sourceEntityId = src.sourceEntityId;
        pending.sourceCardId = src.inlineCardId || (tracked && tracked.cardId) || "";
        if (src.sourceEntityName != null) pending.sourceEntityName = src.sourceEntityName;
      }
      return;
    }

    if (isChoicesHideLine(body)) {
      return;
    }

    const parsed = parseChoiceEntityLine(body);
    if (parsed) {
      pending.seenEntities += 1;
      if (pending === this._pendingDiscover && parsed.playerId > 0) {
        if (pending.choicePlayerId == null) pending.choicePlayerId = parsed.playerId;
        if (this._isForeignChoice(pending.playerName, parsed.playerId)) {
          this._pendingDiscover = null;
          return;
        }
      }

      const tracked = this.entities.get(parsed.entityId);
      const cand = normalizeChoiceCandidate(parsed, tracked, pending.seenEntities);
      if (pending === this._pendingDiscover) {
        if (cand.isInlineVisible) pending.visibleInlineCount = (pending.visibleInlineCount || 0) + 1;
        if (cand.invalidDiscoverLayout) pending.discoverLayout = false;
      }

      if (cand.isCoinEntity) {
        pending.hadCoinEntity = true;
      } else if (cand.card) {
        if (parsed.playerId > 0) {
          if (pending === this._pendingChoice) pending.localPlayerId = parsed.playerId;
          const p = this._ensurePlayer(parsed.playerId);
          if (
            p &&
            pending.playerName &&
            !p.name &&
            (pending === this._pendingChoice || this.localPlayerId == null || parsed.playerId === this.localPlayerId)
          ) {
            p.name = pending.playerName;
            this.playerNameToId.set(pending.playerName, parsed.playerId);
          }
        }
        pending.cards.push(cand.card);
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
    const source = buildDiscoverSourcePayload(pending);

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
    if (typeof this._syncLiveIntelPlayers === "function") {
      this._syncLiveIntelPlayers();
    }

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
    const m = parseSendChoicesLine(body);
    if (!m) return;
    const { choiceId, choiceType } = m;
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
    const m = parseEntitiesChosenLine(body);
    if (!m) return;
    const { choiceId, playerName } = m;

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
