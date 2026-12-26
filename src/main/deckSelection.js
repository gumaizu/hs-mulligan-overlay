"use strict";

/**
 * 卡组选择（D51）。
 *
 * 三条入口，优先级从高到低：
 * 1. `selectDeckByCode` — 用户手动点选（最高优先，局内点了就锁 `manualDeckOverrideInGame`）
 * 2. `applyDecksLogMatch` — Decks.log 的「选卡组」行精确匹配
 * 3. `maybeApplyPowerFallback` — 只凭职业 + 起手牌猜（最弱，且要给 90 秒窗口让位）
 *
 * 三者共用一个不变量：**手动覆盖之后，自动匹配一律让路**。这条不变量原来散在三个
 * 函数里各写一遍，抽到一块后仍然各写一遍，但至少现在它们挨着，改一处能看见另两处。
 *
 * 依赖全部由外层注入（本文件不 require electron，也不 require 任何 core 模块）。
 */

/** Decks.log 的匹配结果在本局内有效的窗口（CREATE_GAME 可能比选卡组行晚一点）。 */
const DECKS_MATCH_TTL_MS = 90000;

/**
 * @param {object} ctx
 * @param {object} ctx.state                  主进程共享状态
 * @param {Function} ctx.matchDeckByCode      按卡组代码精确匹配
 * @param {Function} ctx.matchDeckByClassAndHand 按职业 + 起手牌匹配
 * @param {Function} ctx.recomputeMulliganAdvice 卡组变了要重算留牌建议
 * @param {Function} ctx.pushPanelState       卡组变了要刷我方记牌窗面板
 */
function isArenaNow(state) {
  if (!state) return false;
  if (state.isArenaMatch) return true;
  const ss = state.sceneSync;
  if (!ss) return false;
  if (typeof ss.isArenaMatch === "function" && ss.isArenaMatch()) return true;
  if (typeof ss.getScene === "function" && ss.getScene() === "DRAFT") return true;
  return false;
}

function createDeckSelection(ctx) {
  const {
    state,
    matchDeckByCode,
    matchDeckByClassAndHand,
    recomputeMulliganAdvice,
    pushPanelState,
  } = ctx;

  async function selectDeckByCode(
    deckCode,
    { force = false, isManual = false, autoMatch = undefined } = {}
  ) {
    if (!state.dataClient) return null;
    if (isManual) {
      const phase = state.parser.getState().phase;
      // 只有「已经开局」时手动切才算覆盖；选牌前切卡组是正常流程，不该锁死自动匹配。
      if (phase === "GAME_CREATED" || phase === "MULLIGAN" || phase === "IN_GAME") {
        state.manualDeckOverrideInGame = true;
      }
      state.autoMatch = null;
    } else if (autoMatch !== undefined) {
      state.autoMatch = autoMatch;
    }

    let full = null;
    try {
      full = await state.dataClient.getDeckFull(deckCode, { force });
    } catch (err) {
      // 拉不到详情就退回列表里已有的那一份，同时把错误挂到 dataStatus 给 UI 看，
      // 但不抛——切卡组失败不该让整个悬浮窗报错。
      full = state.dataClient.decksByCode.get(String(deckCode || "")) || null;
      if (state.dataStatus) {
        state.dataStatus = {
          ...state.dataStatus,
          error: err ? err.message : String(err),
        };
      }
    }
    if (full) {
      state.selectedDeckFull = full;
      state.configStore.set({ selectedDeckCode: full["卡组代码"] || "" });
      recomputeMulliganAdvice();
      pushPanelState();
    }
    return full;
  }

  async function applyDecksLogMatch(payload) {
    if (isArenaNow(state)) return false;
    if (!payload || !payload.code || !state.dataClient || !state.dataClient.decks.length) {
      return false;
    }
    if (state.manualDeckOverrideInGame) return false;

    const matched = matchDeckByCode(payload.code, state.dataClient.decks);
    if (!matched || !matched.deck) return false;

    const deck = matched.deck;
    const code = deck["卡组代码"] || "";
    state.recentDecksLogMatch = {
      deckCode: code,
      classZh: deck["职业"] || "",
      matchedAt: Date.now(),
    };

    const autoMatch = {
      source: "decks_log",
      archetype: deck["卡组原型"] || "",
      classZh: deck["职业"] || "",
      overlap: matched.overlap,
      total: matched.total,
      userDeckName: payload.name || "",
      label: `自动匹配：${deck["卡组原型"]} (${matched.overlap}/${matched.total})`,
    };
    await selectDeckByCode(code, { autoMatch });
    return true;
  }

  async function maybeApplyPowerFallback(expectedGameSeq) {
    if (isArenaNow(state)) return false;
    if (state.manualDeckOverrideInGame) return false;
    if (!state.dataClient || !state.dataClient.decks.length) return false;

    const game = state.parser.getState();
    const friendlyClassZh = game.friendlyClassZh;
    if (!friendlyClassZh) return false;

    // Decks.log 刚匹配过就别再猜：精确匹配永远优于职业 + 起手牌。
    const hasFreshDecksMatch =
      state.recentDecksLogMatch &&
      Date.now() - state.recentDecksLogMatch.matchedAt <= DECKS_MATCH_TTL_MS;
    if (hasFreshDecksMatch) return false;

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
    const full = await state.dataClient.getDeckFull(code);
    if (!full) return false;

    // Guard against async race: user switched manually or a new game started meanwhile
    if (expectedGameSeq !== state.gameSeq || state.manualDeckOverrideInGame) {
      return false;
    }

    state.selectedDeckFull = full;
    state.configStore.set({ selectedDeckCode: code });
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
    if (isArenaNow(state)) return false;
    if (!memDeck || !Array.isArray(memDeck.cardIds) || !memDeck.cardIds.length) return false;
    if (!state.dataClient || !state.dataClient.decks.length) return false;
    if (state.manualDeckOverrideInGame) return false;
    const matchByIds = ctx.matchDeckByCardIds;
    if (typeof matchByIds !== "function") return false;

    const matched = matchByIds(memDeck.cardIds, state.dataClient.decks);
    if (!matched || !matched.deck) return false;

    const deck = matched.deck;
    const code = deck["卡组代码"] || "";
    state.recentDecksLogMatch = {
      deckCode: code,
      classZh: deck["职业"] || "",
      matchedAt: Date.now(),
    };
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
    await selectDeckByCode(code, { autoMatch });
    return true;
  }

  return { selectDeckByCode, applyDecksLogMatch, applyMemoryDeckMatch, maybeApplyPowerFallback };
}

module.exports = { createDeckSelection, DECKS_MATCH_TTL_MS };
