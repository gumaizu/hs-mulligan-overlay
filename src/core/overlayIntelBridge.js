"use strict";

// 悬浮窗对手情报桥：把标准化的对局事件路由到奥秘反向排除与手牌溯源两个状态机，
// 并输出渲染层可直接消费的紧凑快照。纯 Node，不依赖 Electron。
const { createSecretTracker } = require("./secretTracker");
const { createHandMetaTracker } = require("./handMetaTracker");
const { createGraveyardTracker } = require("./graveyardTracker");
const { buildOpponentHandSignals } = require("./handSignals");

function createOverlayIntelBridge({ db, standardSets, localPlayerId, oppPlayerId = 2, oppGoingSecond = false } = {}) {
  const secret = createSecretTracker({ db, standardSets });
  const hand = createHandMetaTracker({ oppPlayerId, oppGoingSecond });
  const gy = createGraveyardTracker({
    db,
    localPlayerId: localPlayerId != null ? localPlayerId : oppPlayerId === 1 ? 2 : 1,
    oppPlayerId,
  });
  let lastTurn = 0;

  function fieldsOf(evt) {
    const raw = evt && typeof evt === "object" && evt.payload && typeof evt.payload === "object"
      ? evt.payload
      : evt && typeof evt === "object" && evt.data && typeof evt.data === "object"
        ? evt.data
        : {};
    return { d: Object.assign({}, raw, evt), raw };
  }

  function feedEvent(evt) {
    if (!evt || typeof evt !== "object") return false;
    const type = String(evt.type || evt.eventType || "").trim().toUpperCase();
    if (!type) return false;
    const { d, raw } = fieldsOf(evt);

    switch (type) {
      case "STEP":
        hand.onStepChange(d.step != null ? d.step : d.value);
        return true;
      case "TURN": {
        const turn = d.turn != null ? d.turn : d.value;
        if (turn != null) {
          hand.setTurn(turn);
          const n = Number(turn);
          if (Number.isFinite(n)) lastTurn = n;
        }
        return true;
      }
      case "BLOCK_START": {
        const blockType = d.blockType || (raw && raw.type && raw.type !== "BLOCK_START" ? raw.type : null);
        hand.onBlockStart({ type: blockType, entityId: d.entityId, cardId: d.cardId });
        return true;
      }
      case "BLOCK_END":
        hand.onBlockEnd();
        return true;
      case "ZONE_CHANGE":
        hand.onEntityZoneChange({
          entityId: d.entityId,
          controller: d.controller,
          fromController: d.fromController,
          stolen: d.stolen,
          fromZone: d.fromZone,
          toZone: d.toZone,
          zonePosition: d.zonePosition,
          cardId: d.cardId,
          creatorEntityId: d.creatorEntityId,
          creatorCardId: d.creatorCardId,
          displayedCreatorCardId: d.displayedCreatorCardId,
          parentCardId: d.parentCardId,
          parentEntityId: d.parentEntityId,
          isCoin: d.isCoin,
        });
        return true;
      case "REVEAL":
        hand.onEntityRevealed({ entityId: d.entityId, cardId: d.cardId });
        return true;
      case "HIDE":
        hand.onEntityHidden({ entityId: d.entityId });
        return true;
      case "TAG_CHANGE":
        hand.onTagChange({ entityId: d.entityId, tag: d.tag, value: d.value });
        return true;
      case "HAND_TAG":
        hand.markHandTag(d.tag, d.entityIds != null ? d.entityIds : d.entityId);
        return true;
      case "SECRET_PLAYED":
        secret.onSecretPlayed({
          entityId: d.entityId,
          secretClass: d.secretClass,
          cost: d.cost,
          oppClass: d.oppClass,
          playedTurn: d.playedTurn != null ? d.playedTurn : lastTurn,
          format: d.format,
        });
        return true;
      case "SECRET_REVEALED":
        secret.onSecretRevealed({ entityId: d.entityId, cardId: d.cardId });
        return true;
      case "SECRET_REMOVED":
        secret.onSecretRemoved({ entityId: d.entityId });
        return true;
      case "GAME_EVENT": {
        const eventType = d.eventType || d.event || (raw && raw.eventType) || (raw && raw.event) || d.name || "";
        if (!eventType) return false;
        const ctx = d.ctx || d.context || (raw && (raw.ctx || raw.context)) || d;
        secret.onGameEvent(String(eventType), ctx);
        return true;
      }
      case "GRAVEYARD_ADD":
      case "MINION_DIED":
        return gy.onEnteredGraveyard({ entityId: d.entityId, controller: d.controller, cardId: d.cardId, cardType: d.cardType, fromZone: d.fromZone, turn: d.turn != null ? d.turn : lastTurn });
      default:
        return false;
    }
  }

  function getIntelSnapshot({ currentTurn } = {}) {
    const cur = currentTurn != null ? currentTurn : lastTurn;
    const oppSecrets = secret.getActiveSecrets().map((s) => {
      const candidates = (s.candidates || []).map((c) => ({ cardId: c.cardId, name: c.name }));
      return {
        entityId: s.entityId,
        secretClass: s.secretClass,
        candidateCount: candidates.length,
        candidates,
      };
    });
    const handList = hand.getOpponentHand();
    const signals = buildOpponentHandSignals(handList, { currentTurn: cur, db });
    const slots = handList.map((m, i) => ({
      entityId: m.entityId,
      zonePosition: m.zonePosition,
      badge: signals.slots[i],
      origin: m.origin,
      knownCardId: m.knownCardId || null,
      enteredTurn: m.enteredTurn != null ? m.enteredTurn : null,
    }));
    return {
      oppSecrets,
      oppHand: {
        handCount: signals.handCount,
        keptCount: signals.keptCount,
        returnedCount: signals.returnedCount,
        staleHoldCount: signals.staleHoldCount,
        hasCoin: signals.hasCoin,
        knownCards: signals.knownCards,
        slots,
        summaryText: signals.summaryText,
      },
      graveyard: gy.getSnapshot(),
    };
  }

  function reset() {
    secret.reset();
    hand.reset();
    gy.reset();
    lastTurn = 0;
  }

  return { feedEvent, getIntelSnapshot, reset };
}

module.exports = { createOverlayIntelBridge };
