"use strict";

/**
 * 线上 / 本地留牌数据同步、卡表基础属性补齐与留牌建议重算（从 `main.js` 拆出，零行为变更）。
 */

const LOCAL_DATA_POLL_MS = 5000;

// 留牌重算和贴牌条共用同一判定，场景信号可能先于对局标记到达。
function isArenaMatch(state) {
  return Boolean(
    state.isArenaMatch ||
      (typeof state.sceneSync?.isArenaMatch === "function" && state.sceneSync.isArenaMatch())
  );
}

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
  diag = null,
}) {
  // P1：数据加载诊断日志。运行时把 stdout/stderr 重定向到文件（防 EPIPE），
  // 这里只打印状态/错误码/卡组名，绝不碰 `.env.local` 或密钥。
  const log =
    typeof diag === "function"
      ? (reason, detail) => {
          try {
            diag(reason, detail);
          } catch {
            // 诊断日志绝不阻塞主流程
          }
        }
      : (reason, detail) => {
          try {
            console.log(`[data-diag] ${reason}${detail ? ` ${detail}` : ""}`);
          } catch {
            // 忽略 stdout 异常
          }
        };

  function recomputeMulliganAdvice() {
    const game = state.parser.getState();
    const isArena = isArenaMatch(state);
    const deck = isArena ? null : state.selectedDeckFull;
    if (game.phase === "MULLIGAN" && game.mulliganCards.length > 0) {
      state.mulliganAdvice = evaluateMulligan({
        deck,
        opponentClassZh: game.opponentClassZh,
        isCoin: Boolean(game.isCoin),
        handCards: game.mulliganCards,
        cardIdIndex: state.dataClient ? state.dataClient.cardIdIndex : null,
      });
    } else {
      state.mulliganAdvice = null;
    }
    if (isArena) {
      state.deckOverview = null;
      state.deckProfile = null;
      return;
    }
    state.deckOverview = getDeckOverviewTips(deck);
    // D75：卡组画像（速度标签 / 核心牌）随卡组一起重算；playbooks 只是可选覆盖层。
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
    if (!dbfIndex) return;
    const baseStats = state.cardBaseStats;
    if (baseStats && baseStats.size > 0) {
      for (const [cardId, stat] of baseStats) {
        const meta = dbfIndex.get(cardId);
        if (!meta) continue;
        if (meta.atk == null && stat.atk != null) meta.atk = stat.atk;
        if (meta.hp == null && stat.hp != null) meta.hp = stat.hp;
      }
    }
    const extraNames = state.cardExtraNames;
    if (extraNames && extraNames.size > 0) {
      for (const [cardId, name] of extraNames) {
        if (!dbfIndex.has(cardId)) {
          dbfIndex.set(cardId, { cardId, name, cost: "-", type: "" });
        }
      }
    }
  }

  async function loadCardTextAsync({ dirs = null, cacheDir = "" } = {}) {
    if (typeof loadCardTextIndexAsync !== "function" || !dirs || !dirs.length) return null;
    try {
      const cardText = await loadCardTextIndexAsync({ dirs, cacheDir });
      if (!cardText) return null;
      state.cardTextIndex = cardText.map || new Map();
      state.cardBaseStats = cardText.baseStats || new Map();
      state.cardExtraNames = cardText.extraNames || new Map();
      applyCardBaseStats();
      if (isArenaMatch(state) || state.selectedDeckFull) {
        recomputeMulliganAdvice();
        pushPanelState();
      }
      return cardText;
    } catch {
      return null;
    }
  }

  /**
   * P1：同步完成后统一「重算留牌 + 刷新贴牌条」。
   *
   * 后台线上同步（或缓存回填）落库后，只要当前处于换牌/对局，就必须把新的
   * `decks`/`selectedDeckFull` 反映到 `mulliganAdvice` 与贴牌条上，否则起手条
   * 会一直停在「无数据」。`recomputeMulliganAdvice` 内部已按 phase 判定，
   * 这里只负责触发 + 诊断一行。
   */
  function refreshAdvice(reason) {
    recomputeMulliganAdvice();
    pushPanelState();
    const phase = state.parser && state.parser.getState ? state.parser.getState().phase : "-";
    const deckName = isArenaMatch(state) ? "-" : state.selectedDeckFull?.["卡组原型"] ?? "-";
    const adviceCount = state.mulliganAdvice && state.mulliganAdvice.cards
      ? state.mulliganAdvice.cards.length
      : 0;
    log("refresh", `reason=${reason} phase=${phase} deck=${deckName} advice=${adviceCount}`);
  }

  /** 有 Decks.log 待匹配就精确匹配，匹配失败则回退普通重算并打印「卡组未匹配」。 */
  async function applyPendingMatchOrRefresh(reason) {
    let matched = false;
    if (state.pendingDecksLogPayload && !state.manualDeckOverrideInGame) {
      try {
        matched = Boolean(await applyDecksLogMatch(state.pendingDecksLogPayload));
      } catch {
        matched = false;
      }
      if (!matched) {
        log("deck-not-matched", `pending=${state.pendingDecksLogPayload.code || "-"} reason=${reason}`);
      }
    }
    if (!matched) refreshAdvice(reason);
    return matched;
  }

  async function hydrateInitialData() {
    if (!state.dataClient || typeof state.dataClient.hydrateFromLocalOrCache !== "function") {
      log("hydrate-skip", "dataClient unavailable");
      return false;
    }
    try {
      const res = await state.dataClient.hydrateFromLocalOrCache();
      if (!res || !res.hasIndex) {
        // 缓存未命中：本地 mulligan_data.js 与磁盘缓存都没拿到，交给后续线上同步。
        log(
          "cache-miss",
          `localFile=${(res && res.localFile) || "-"} dbf=${res ? Boolean(res.hasDbf) : false}`
        );
        return false;
      }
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
      await applyPendingMatchOrRefresh("hydrate");
      flushTrackerPush();
      return true;
    } catch (err) {
      log("hydrate-error", (err && err.message) || String(err));
      return false;
    }
  }

  /** 超时快速回退：线上慢/挂起时不能把 UI 长期钉在 loading。 */
  async function withDeadline(promise, ms) {
    let timer = null;
    try {
      return await Promise.race([
        promise,
        new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error("data sync deadline")), ms); }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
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
      const [idxRes, dbfRes] = await withDeadline(Promise.all([
        state.dataClient.loadIndex({ force }),
        state.dataClient.loadDbfMap({ force }).catch((err) => ({
          size: state.dataClient.cardIdIndex.size,
          error: err.message,
        })),
      ]), 6000);
      applyCardBaseStats();
      // P1 诊断：把「网络错误码 / 缓存命中 / 卡组未匹配」明确打进日志，别让「无数据」沉默。
      if (idxRes && idxRes.remoteError) {
        log("index-remote-error", `err=${idxRes.remoteError}`);
      }
      if (idxRes && idxRes.localError) {
        log("index-local-error", `err=${idxRes.localError}`);
      }
      if (dbfRes && dbfRes.error) {
        log("dbf-error", `err=${dbfRes.error}`);
      }
      log(
        "index-loaded",
        `source=${(idxRes && idxRes.source) || "-"} decks=${idxRes && idxRes.decks ? idxRes.decks.length : 0} fromCache=${Boolean(idxRes && idxRes.fromCache)}`
      );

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
      } else {
        log("deck-not-matched", "no deck code available in index");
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
      await applyPendingMatchOrRefresh("online");
      flushTrackerPush();
    } catch (err) {
      if (silent && state.dataClient && state.dataClient.decks && state.dataClient.decks.length > 0) {
        log("online-sync-error", `silent-keep-cache err=${(err && err.message) || String(err)}`);
        // 有本地/缓存卡组就立刻解除 loading，绝不把 UI 留在「加载卡组...」。
        state.dataStatus = { ...state.dataStatus, loading: false, error: null };
        pushPanelState();
        flushTrackerPush();
        return;
      }
      log("online-sync-error", `err=${(err && err.message) || String(err)}`);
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
  createDataSync,
  isArenaMatch,
};
