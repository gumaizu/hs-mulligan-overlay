"use strict";

/**
 * 卡组选择（D51）。
 *
 * 三条入口，优先级从高到低：
 * 1. `selectDeckByCode` — 用户手动点选（最高优先，局内点了就锁 `manualDeckOverrideInGame`）
 * 2. `applyDecksLogMatch` — Decks.log 的「选卡组」行精确匹配
 * 3. `maybeApplyPowerFallback` — 只凭职业 + 起手牌猜（最弱，且要给 90 秒窗口让位）
 *
 * 选组、起始牌库和详情提交共用当前业务上下文。
 */

const { resolveCurrentContext, isEffectiveArenaMatch } = require("../core/matchMode");

/** Decks.log 的匹配结果在本局内有效的窗口（CREATE_GAME 可能比选卡组行晚一点）。 */
const DECKS_MATCH_TTL_MS = 90000;

function blocksDeckSelection(state) {
  return resolveCurrentContext(state).blockDeckSelection;
}

function initPendingDeck(state) {
  const payload = state.pendingDecksLogPayload;
  const dbfIdIndex = state.dataClient?.dbfIdIndex;
  if (payload && dbfIdIndex?.size && !blocksDeckSelection(state)) {
    state.trackerEngine.setInitialDeckFromCode(payload.code, { dbfIdIndex, deckName: payload.name });
  }
}

function inGame(state) {
  const lifecycle = state.matchIdentity?.getState?.().lifecycle;
  if (lifecycle === "settled" || lifecycle === "leaving_pending_complete") return false;
  const phase = state.parser?.phase ?? state.parser?.getState?.().phase;
  return phase === "GAME_CREATED" || phase === "MULLIGAN" || phase === "IN_GAME";
}

function advanceSelection(state) {
  state.deckSelectionVersion = (state.deckSelectionVersion ?? 0) + 1;
}

// 发布时只重绑已选代码，不能让上一版对象留在状态中。
function rebindSelection(state) {
  const code = state.selectedDeckFull?.["卡组代码"];
  if (!code) return;
  state.selectedDeckFull = state.dataClient.decksByCode.get(code) || null;
  if (!state.selectedDeckFull) advanceSelection(state);
}

// 同步在加载索引前留快照，具体选卡在请求详情前再绑定目标对象。
function selectionWindow(state, manual = false) {
  const { gameSeq, deckSelectionVersion, dataClient } = state;
  const allowed = () => !blocksDeckSelection(state) && (manual || !state.manualDeckOverrideInGame);
  const started = allowed(), activeGame = inGame(state);
  return () => started && allowed() && state.gameSeq === gameSeq &&
    (!activeGame || inGame(state)) &&
    state.deckSelectionVersion === deckSelectionVersion && state.dataClient === dataClient;
}

function deckRequest(state, code, manual = false) {
  const valid = selectionWindow(state, manual);
  const client = state.dataClient;
  const index = client.decks.length ? client.decksByCode : null;
  const target = index?.get(code);
  const current = () => valid() && (!index ||
    (client.decksByCode === index && index.get(code) === target));

  function commit(full) {
    if (!full || !current()) return null;
    const selectedDeckCode = full["卡组代码"];
    const deck = client.decksByCode.get(selectedDeckCode);
    if (!deck || (target && target !== deck)) return null;
    advanceSelection(state);
    state.selectedDeckFull = deck;
    state.configStore.set({ selectedDeckCode });
    return deck;
  }
  return { current, commit };
}

function bindDecksLogSelection({ state, applyDecksLogMatch, flushTrackerPush }) {
  state.decksParser.on("deck:selected", (payload) => {
    if (blocksDeckSelection(state)) return;
    if (state.matchIdentity.getState().lifecycle !== "active") state.manualDeckOverrideInGame = false;
    state.pendingDecksLogPayload = payload;
    initPendingDeck(state);
    applyDecksLogMatch(payload).catch(() => {});
    flushTrackerPush();
  });
}

function loadMissingMulliganShard({ state, recomputeMulliganAdvice, pushPanelState }) {
  const missingShardDeck = blocksDeckSelection(state) ? null : state.selectedDeckFull;
  if (missingShardDeck && !missingShardDeck["先后手留牌"] && missingShardDeck["卡组原型英文"] && state.dataClient) {
    const request = deckRequest(state, missingShardDeck["卡组代码"], true);
    const isCurrent = () => request.current() && state.selectedDeckFull === missingShardDeck;
    state.dataClient.loadArchShard(missingShardDeck["卡组原型英文"], { isCurrent }).then(() => {
      if (isCurrent()) {
        recomputeMulliganAdvice();
        pushPanelState();
      }
    }).catch(() => {});
  }
}

function createSelectionSceneWatcher({ state, recomputeMulliganAdvice, pushPanelState }) {
  let loadingWatcher = null;
  let lastScene;
  let deferredRebind = false;

  // logWatchers 的首个 line 监听器已更新 sceneSync。大厅之间切换不会触发离场回调。
  function onSceneLine() {
    const scene = state.sceneSync.getScene();
    if (scene === lastScene) return;
    const handledLeave = lastScene === "GAMEPLAY" && !loadingWatcher.isCatchup && !deferredRebind;
    lastScene = scene;
    if (blocksDeckSelection(state)) {
      // 即使下一行就回到标准大厅，旧请求的选组版本也已失效。
      advanceSelection(state);
    } else if (deferredRebind) {
      rebindSelection(state);
      deferredRebind = false;
    }
    if (!handledLeave) {
      recomputeMulliganAdvice();
      pushPanelState();
    }
  }

  function start() {
    if (loadingWatcher || !state.loadingWatcher) return;
    loadingWatcher = state.loadingWatcher;
    lastScene = state.sceneSync.getScene();
    loadingWatcher.on("line", onSceneLine);
  }

  function stop() {
    loadingWatcher?.off("line", onSceneLine);
  }

  function onIndexPublished() {
    deferredRebind = blocksDeckSelection(state);
    if (!deferredRebind) rebindSelection(state);
  }

  return { start, stop, onIndexPublished };
}

function createDeckSelection(ctx) {
  const {
    state,
    matchDeckByCode,
    matchDeckByClassAndHand,
    recomputeMulliganAdvice,
    pushPanelState,
  } = ctx;

  let pending = null;

  async function selectDeckByCode(
    deckCode,
    { force = false, isManual = false, autoMatch = undefined, signal } = {}
  ) {
    signal?.throwIfAborted();
    if (!state.dataClient || blocksDeckSelection(state)) return null;
    if (!isManual && (state.manualDeckOverrideInGame || (pending?.manual && pending.current()))) {
      return null;
    }
    advanceSelection(state);
    if (isManual) {
      // 只有「已经开局」时手动切才算覆盖；选牌前切卡组是正常流程，不该锁死自动匹配。
      if (inGame(state)) {
        state.manualDeckOverrideInGame = true;
      }
      state.autoMatch = null;
    }

    const code = String(deckCode || "");
    const request = deckRequest(state, code, isManual);
    pending = { manual: isManual, current: request.current };
    let full;
    try {
      full = await state.dataClient.getDeckFull(code, { force, signal, isCurrent: request.current });
    } catch (err) {
      signal?.throwIfAborted();
      if (!request.current()) return null;
      // 详情失败时沿用本轮列表，过期错误不得覆盖当前状态。
      full = state.dataClient.decksByCode.get(code);
      if (state.dataStatus) {
        state.dataStatus = { ...state.dataStatus, error: err?.message || String(err) };
      }
    } finally {
      if (pending?.current === request.current) pending = null;
    }
    signal?.throwIfAborted();
    const deck = request.commit(full);
    if (!deck) return null;
    if (autoMatch !== undefined) state.autoMatch = autoMatch;
    if (autoMatch?.source === "decks_log" || autoMatch?.source === "memory") {
      state.recentDecksLogMatch = { deckCode: code, classZh: autoMatch.classZh, matchedAt: Date.now() };
    }
    recomputeMulliganAdvice();
    pushPanelState();
    return deck;
  }

  async function applyDecksLogMatch(payload, signal) {
    signal?.throwIfAborted();
    if (blocksDeckSelection(state)) return false;
    if (!payload || !payload.code || !state.dataClient || !state.dataClient.decks.length) {
      return false;
    }
    if (state.manualDeckOverrideInGame) return false;

    const matched = matchDeckByCode(payload.code, state.dataClient.decks);
    if (!matched || !matched.deck) return false;

    const deck = matched.deck;
    const code = deck["卡组代码"] || "";

    const autoMatch = {
      source: "decks_log",
      archetype: deck["卡组原型"] || "",
      classZh: deck["职业"] || "",
      overlap: matched.overlap,
      total: matched.total,
      userDeckName: payload.name || "",
      label: `自动匹配：${deck["卡组原型"]} (${matched.overlap}/${matched.total})`,
    };
    return Boolean(await selectDeckByCode(code, { autoMatch, signal }));
  }

  async function maybeApplyPowerFallback(expectedGameSeq) {
    if (blocksDeckSelection(state)) return false;
    if (state.manualDeckOverrideInGame) return false;
    if (!state.dataClient || !state.dataClient.decks.length) return false;

    const game = state.parser.getState();
    const friendlyClassZh = game.friendlyClassZh;
    if (!friendlyClassZh) return false;

    // Decks.log 刚匹配过就别再猜：精确匹配永远优于职业 + 起手牌。
    const hasFreshDecksMatch =
      state.recentDecksLogMatch &&
      Date.now() - state.recentDecksLogMatch.matchedAt <= DECKS_MATCH_TTL_MS;
    if (hasFreshDecksMatch || pending?.current() || expectedGameSeq !== state.gameSeq) return false;

    // 只在「没选卡组」或「选的卡组职业与英雄不符」时才兜底。
    if (state.selectedDeckFull && state.selectedDeckFull["职业"] === friendlyClassZh) {
      return false;
    }

    const handIds = (game.mulliganCards || []).map((c) => c.cardId).filter(Boolean);
    const matched = matchDeckByClassAndHand(
      friendlyClassZh,
      handIds,
      state.dataClient.decks,
      state.dataClient.cardIdIndex
    );
    if (!matched || !matched.deck) return false;

    const code = matched.deck["卡组代码"] || "";
    const request = deckRequest(state, code);
    const full = await state.dataClient.getDeckFull(code, { isCurrent: request.current });
    if (!request.commit(full)) return false;
    state.autoMatch = {
      source: "power_fallback",
      archetype: full["卡组原型"] || "",
      classZh: full["职业"] || "",
      handHits: matched.handHits,
      handTotal: matched.handTotal,
      label:
        matched.handTotal > 0
          ? `兜底匹配：${full["卡组原型"]} (起手命中 ${matched.handHits}/${matched.handTotal})`
          : `兜底匹配：${full["卡组原型"]} (同职业最热)`,
    };
    recomputeMulliganAdvice();
    pushPanelState();
    return true;
  }

  async function applyMemoryDeckMatch(memDeck) {
    if (blocksDeckSelection(state)) return false;
    if (!memDeck || !Array.isArray(memDeck.cardIds) || !memDeck.cardIds.length) return false;
    if (!state.dataClient || !state.dataClient.decks.length) return false;
    if (state.manualDeckOverrideInGame) return false;
    const matchByIds = ctx.matchDeckByCardIds;
    if (typeof matchByIds !== "function") return false;

    const matched = matchByIds(memDeck.cardIds, state.dataClient.decks);
    if (!matched || !matched.deck) return false;

    const deck = matched.deck;
    const code = deck["卡组代码"] || "";
    const autoMatch = {
      source: "memory",
      archetype: deck["卡组原型"] || "",
      classZh: deck["职业"] || "",
      overlap: matched.overlap,
      total: matched.total,
      userDeckName: memDeck.name || "",
      sideboardCardIds: Array.isArray(memDeck.sideboardCardIds) ? memDeck.sideboardCardIds : [],
      label: `内存直读：${deck["卡组原型"]} (${matched.overlap}/${matched.total})`,
    };
    return Boolean(await selectDeckByCode(code, { autoMatch }));
  }

  return { selectDeckByCode, applyDecksLogMatch, applyMemoryDeckMatch, maybeApplyPowerFallback };
}

module.exports = {
  bindDecksLogSelection, loadMissingMulliganShard, createSelectionSceneWatcher,
  createDeckSelection, DECKS_MATCH_TTL_MS, selectionWindow, deckRequest,
  rebindSelection, advanceSelection, resolveCurrentContext, blocksDeckSelection, initPendingDeck, isEffectiveArenaMatch,
};
