"use strict";

/**
 * 线上 / 本地留牌数据同步、卡表基础属性补齐与留牌建议重算（从 `main.js` 拆出，零行为变更）。
 */

const LOCAL_DATA_POLL_MS = 5000;

function createDataSync({
  state,
  evaluateMulligan,
  getDeckOverviewTips,
  buildDeckProfile,
  findPlaybook,
  loadCardTextIndexAsync = null,
  pushPanelState,
  flushTrackerPush,
  applyDecksLogMatch,
}) {
  function recomputeMulliganAdvice() {
    const game = state.parser.getState();
    if (game.phase === "MULLIGAN" && game.mulliganCards.length > 0) {
      state.mulliganAdvice = evaluateMulligan({
        deck: state.selectedDeckFull,
        opponentClassZh: game.opponentClassZh,
        isCoin: Boolean(game.isCoin),
        handCards: game.mulliganCards,
        cardIdIndex: state.dataClient ? state.dataClient.cardIdIndex : null,
      });
    } else {
      state.mulliganAdvice = null;
    }
    state.deckOverview = getDeckOverviewTips(state.selectedDeckFull);
    // D75：卡组画像（速度标签 / 核心牌）随卡组一起重算；playbooks 只是可选覆盖层。
    const deck = state.selectedDeckFull;
    state.deckProfile = buildDeckProfile({
      deck,
      cardIdIndex: state.dataClient ? state.dataClient.cardIdIndex : null,
      dbfIdIndex: state.dataClient ? state.dataClient.dbfIdIndex : null,
      cardTextIndex: state.cardTextIndex || null,
      playbook: findPlaybook(state.playbooks, {
        deckName: deck ? deck["卡组原型"] : "",
        deckArchetype: deck ? deck["卡组原型"] : "",
        deckClass: deck ? deck["职业"] : "",
      }),
    });
  }

  /**
   * 把印刷攻击力/生命值补进 dbf-map 索引（D38）。
   *
   * 站点 dbf-map 每行只有 `[cardId, name, cost, type, ...]`，没有身材；
   * 而手牌差量提示「5/6(原3/4)」必须知道印刷值。只补缺字段，
   * 绝不覆盖 dbf-map 已有的 name/cost/type，对其他模块行为零变化。
   */
  function applyCardBaseStats() {
    const dbfIndex = state.dataClient && state.dataClient.cardIdIndex;
    const baseStats = state.cardBaseStats;
    if (!dbfIndex || !baseStats || baseStats.size === 0) return;
    for (const [cardId, stat] of baseStats) {
      const meta = dbfIndex.get(cardId);
      if (!meta) continue;
      if (meta.atk == null && stat.atk != null) meta.atk = stat.atk;
      if (meta.hp == null && stat.hp != null) meta.hp = stat.hp;
    }
  }

  async function loadCardTextAsync({ dirs = null, cacheDir = "" } = {}) {
    if (typeof loadCardTextIndexAsync !== "function" || !dirs || !dirs.length) return null;
    try {
      const cardText = await loadCardTextIndexAsync({ dirs, cacheDir });
      if (!cardText) return null;
      state.cardTextIndex = cardText.map || new Map();
      state.cardBaseStats = cardText.baseStats || new Map();
      applyCardBaseStats();
      if (state.selectedDeckFull) {
        recomputeMulliganAdvice();
        pushPanelState();
      }
      return cardText;
    } catch {
      return null;
    }
  }

  async function hydrateInitialData() {
    if (!state.dataClient || typeof state.dataClient.hydrateFromLocalOrCache !== "function") {
      return false;
    }
    try {
      const res = await state.dataClient.hydrateFromLocalOrCache();
      if (!res || !res.hasIndex) return false;
      applyCardBaseStats();
      const savedCode = state.configStore.get("selectedDeckCode");
      const targetCode =
        savedCode && state.dataClient.decksByCode.has(savedCode)
          ? savedCode
          : state.dataClient.decks[0]
            ? state.dataClient.decks[0]["卡组代码"]
            : "";
      if (targetCode) {
        state.selectedDeckFull = state.dataClient.decksByCode.get(targetCode) || null;
        state.configStore.set({ selectedDeckCode: targetCode });
      }
      state.dataStatus = {
        loading: false,
        error: null,
        syncedAt: res.syncedAt,
        dataUpdatedAt: res.dataUpdatedAt,
        deckCount: res.deckCount,
        cardIndexSize: res.cardIndexSize,
        fromCache: res.source === "cache",
        source: res.source || null,
        localFile: res.localFile || null,
      };
      if (state.pendingDecksLogPayload && state.dataClient.dbfIdIndex.size > 0) {
        state.trackerEngine.setInitialDeckFromCode(state.pendingDecksLogPayload.code, {
          dbfIdIndex: state.dataClient.dbfIdIndex,
          deckName: state.pendingDecksLogPayload.name,
        });
      }
      if (state.pendingDecksLogPayload && !state.manualDeckOverrideInGame) {
        await applyDecksLogMatch(state.pendingDecksLogPayload);
      } else {
        recomputeMulliganAdvice();
        pushPanelState();
      }
      flushTrackerPush();
      return true;
    } catch {
      return false;
    }
  }

  async function loadOnlineData({ force = false, silent = false } = {}) {
    if (!silent) {
      state.dataStatus = {
        ...state.dataStatus,
        loading: true,
        error: null,
      };
      pushPanelState();
    }

    try {
      const [idxRes, dbfRes] = await Promise.all([
        state.dataClient.loadIndex({ force }),
        state.dataClient.loadDbfMap({ force }).catch((err) => ({
          size: state.dataClient.cardIdIndex.size,
          error: err.message,
        })),
      ]);
      applyCardBaseStats();

      const savedCode = state.configStore.get("selectedDeckCode");
      const targetCode =
        savedCode && state.dataClient.decksByCode.has(savedCode)
          ? savedCode
          : idxRes.decks[0]
            ? idxRes.decks[0]["卡组代码"]
            : "";

      if (targetCode) {
        state.selectedDeckFull = await state.dataClient.getDeckFull(targetCode, { force });
        state.configStore.set({ selectedDeckCode: targetCode });
      }

      state.dataStatus = {
        loading: false,
        error: null,
        syncedAt: idxRes.syncedAt,
        dataUpdatedAt: idxRes.dataUpdatedAt,
        deckCount: idxRes.decks.length,
        cardIndexSize: dbfRes.size || state.dataClient.cardIdIndex.size,
        fromCache: Boolean(idxRes.fromCache),
        source: idxRes.source || null,
        localFile: idxRes.localFile || null,
      };
      if (state.pendingDecksLogPayload) {
        state.trackerEngine.setInitialDeckFromCode(state.pendingDecksLogPayload.code, {
          dbfIdIndex: state.dataClient.dbfIdIndex,
          deckName: state.pendingDecksLogPayload.name,
        });
      }
      if (state.pendingDecksLogPayload && !state.manualDeckOverrideInGame) {
        await applyDecksLogMatch(state.pendingDecksLogPayload);
      } else {
        recomputeMulliganAdvice();
        pushPanelState();
      }
      flushTrackerPush();
    } catch (err) {
      if (silent && state.dataClient && state.dataClient.decks && state.dataClient.decks.length > 0) {
        return;
      }
      state.dataStatus = {
        ...state.dataStatus,
        loading: false,
        error: err ? err.message : String(err),
      };
      pushPanelState();
    }
  }

  /**
   * Auto-refresh after a local scrape.
   *
   * Polls the local payload's mtime+size every few seconds — a stat call, never a
   * network request, so the "zero extra network" rule in AGENTS.md still holds.
   */
  function setupLocalDataWatcher() {
    if (!state.dataClient || !state.dataClient.localSourceDirs) return;
    if (state.localDataTimer) return;

    let lastSignature = state.dataClient.peekLocalSignature();
    state.localDataTimer = setInterval(async () => {
      if (state.localDataRefreshing) return;
      let signature = null;
      try {
        signature = state.dataClient.peekLocalSignature();
      } catch {
        return;
      }
      if (!signature || signature === lastSignature) return;
      lastSignature = signature;
      state.localDataRefreshing = true;
      try {
        // force:false keeps the conditional GET, so an unchanged remote costs a 304.
        await loadOnlineData({ force: false });
      } catch {
        // A failed refresh must never disturb the overlay
      } finally {
        state.localDataRefreshing = false;
      }
    }, LOCAL_DATA_POLL_MS);
    if (state.localDataTimer.unref) state.localDataTimer.unref();
  }

  return {
    recomputeMulliganAdvice,
    applyCardBaseStats,
    loadCardTextAsync,
    hydrateInitialData,
    loadOnlineData,
    setupLocalDataWatcher,
  };
}

module.exports = {
  LOCAL_DATA_POLL_MS,
  createDataSync,
};
