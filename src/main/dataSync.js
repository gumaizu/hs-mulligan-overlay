"use strict";

/**
 * 线上 / 本地留牌数据同步、卡表基础属性补齐与留牌建议重算（从 `main.js` 拆出，零行为变更）。
 */

const {
  selectionWindow, deckRequest, initPendingDeck, resolveCurrentContext, createSelectionSceneWatcher,
} = require("./deckSelection");
const LOCAL_DATA_POLL_MS = 5000;

function isArenaMatch(state) {
  return resolveCurrentContext(state).isArena;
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
  let active = null;
  let stopped = false;
  const selectionScenes = createSelectionSceneWatcher({ state, recomputeMulliganAdvice, pushPanelState });

  function stopDataSync() {
    stopped = true;
    selectionScenes.stop();
    active?.abort();
    active = null;
  }

  function beginSync() {
    const previous = active;
    const task = new AbortController();
    active = task;
    previous?.abort();
    return task;
  }

  // 按需隔离旧索引的可变记录。只有加载器重新赋值的字段才参与发布。
  function stageIndexes(client, task) {
    // 原始牌库不受手动推荐锁限制，仍校验版本、对局、场景及客户端。
    const canInitDeck = selectionWindow(state, true);
    const writes = [];
    const draft = Object.create(client, {
      _writeDiskCache: { value: (...args) => writes.push(args) },
    });
    const copies = new Map();
    function copy(row) {
      if (!copies.has(row)) copies.set(row, { ...row });
      return copies.get(row);
    }
    function isolate(key, clone) {
      const source = client[key];
      let local;
      Object.defineProperty(draft, key, {
        configurable: true,
        get: () => local ??= source && clone(source),
        set(value) {
          Object.defineProperty(draft, key, { value, writable: true, enumerable: true });
        },
      });
    }
    isolate("decks", rows => rows.map(copy));
    for (const key of ["decksByCode", "cardIdIndex", "dbfIdIndex"]) {
      isolate(key, map => new Map(Array.from(map, ([k, v]) => [k, copy(v)])));
    }
    isolate("indexPayload", p => ({ ...p, 卡组列表: p.卡组列表?.map(copy) }));
    draft.loadedShards = new Set(client.loadedShards);
    return {
      draft,
      commit() {
        if (active !== task) throw new Error("stale data sync");
        task.signal.throwIfAborted();
        // 同步发布，缓存正文、元数据和内存索引之间没有 await。
        for (const args of writes) client._writeDiskCache(...args);
        Object.assign(client, draft);
        if (canInitDeck()) initPendingDeck(state);
        selectionScenes.onIndexPublished();
      },
    };
  }

  function log(reason, detail) {
    try {
      if (typeof diag === "function") diag(reason, detail);
      else console.log(`[data-diag] ${reason}${detail ? ` ${detail}` : ""}`);
    } catch {
      // 诊断失败不阻塞同步。
    }
  }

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

  // 仅补缺失的印刷值，不覆盖 dbf-map。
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

  // 同步完成后按当前对局重算留牌并刷新面板。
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

  function savedOrFirst() {
    const { decksByCode, decks } = state.dataClient;
    const saved = state.configStore.get("selectedDeckCode");
    return decksByCode.get(saved) || decks[0];
  }

  /** 有 Decks.log 待匹配就精确匹配，匹配失败则回退普通重算并打印「卡组未匹配」。 */
  async function applyPendingMatchOrRefresh(reason, signal, canMatch) {
    const payload = state.pendingDecksLogPayload;
    let matched = false;
    if (canMatch && payload && !state.manualDeckOverrideInGame) {
      try {
        matched = Boolean(await applyDecksLogMatch(payload, signal));
      } catch {
        matched = false;
      }
      signal.throwIfAborted();
      if (!matched) {
        log("deck-not-matched", `pending=${payload.code || "-"} reason=${reason}`);
      }
    }
    if (!matched) refreshAdvice(reason);
    return matched;
  }

  async function hydrateInitialData() {
    if (stopped) return false;
    if (!state.dataClient || typeof state.dataClient.hydrateFromLocalOrCache !== "function") {
      log("hydrate-skip", "dataClient unavailable");
      return false;
    }
    const task = beginSync();
    const current = selectionWindow(state);
    try {
      const { draft, commit } = stageIndexes(state.dataClient, task);
      const res = await draft.hydrateFromLocalOrCache();
      const canMatch = current();
      commit();
      if (!res || !res.hasIndex) {
        // 缓存未命中：本地 mulligan_data.js 与磁盘缓存都没拿到，交给后续线上同步。
        log(
          "cache-miss",
          `localFile=${(res && res.localFile) || "-"} dbf=${res ? Boolean(res.hasDbf) : false}`
        );
        return false;
      }
      applyCardBaseStats();
      const deck = savedOrFirst();
      if (canMatch && deck) deckRequest(state, deck["卡组代码"]).commit(deck);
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
      await applyPendingMatchOrRefresh("hydrate", task.signal, canMatch);
      task.signal.throwIfAborted();
      flushTrackerPush();
      return true;
    } catch (err) {
      // 被接管时跳过启动链后续的静默同步。
      task.signal.throwIfAborted();
      log("hydrate-error", (err && err.message) || String(err));
      return false;
    } finally {
      if (active === task) active = null;
    }
  }

  /** 超时快速回退：线上慢/挂起时不能把 UI 长期钉在 loading。 */
  async function withDeadline(promise, ms, task) {
    const { signal } = task;
    const timer = setTimeout(() => task.abort(new Error("data sync deadline")), ms);
    let onAbort;
    try {
      return await Promise.race([
        promise,
        new Promise((_resolve, reject) => {
          onAbort = () => reject(signal.reason);
          if (signal.aborted) onAbort();
          else signal.addEventListener("abort", onAbort, { once: true });
        }),
      ]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  }

  async function loadOnlineData({ force = false, silent = false } = {}) {
    if (stopped) return;
    const task = beginSync();
    const current = selectionWindow(state);
    const { signal } = task;
    if (!silent) {
      state.dataStatus = {
        ...state.dataStatus,
        loading: true,
        error: null,
      };
      pushPanelState();
    }

    try {
      const { draft, commit } = stageIndexes(state.dataClient, task);
      const [idxRes, dbfRes] = await withDeadline(Promise.all([
        draft.loadIndex({ force, signal }),
        draft.loadDbfMap({ force, signal }).catch((err) => ({
          size: state.dataClient.cardIdIndex.size,
          error: err.message,
        })),
      ]), 6000, task);
      let canMatch = current();
      commit();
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

      const code = savedOrFirst()?.["卡组代码"];
      if (!code) {
        log("deck-not-matched", "no deck code available in index");
      } else if (canMatch) {
        const request = deckRequest(state, code);
        let full;
        try {
          full = await state.dataClient.getDeckFull(code, { force, signal, isCurrent: request.current });
        } catch (err) {
          if (request.current()) throw err;
        }
        signal.throwIfAborted();
        canMatch = Boolean(request.commit(full));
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
      await applyPendingMatchOrRefresh("online", signal, canMatch);
      signal.throwIfAborted();
      flushTrackerPush();
    } catch (err) {
      if (active !== task) return;
      task.abort();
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
    } finally {
      if (active === task) active = null;
    }
  }

  /**
   * Auto-refresh after a local scrape.
   *
   * Polls the local payload's mtime+size every few seconds — a stat call, never a
   * network request, so the "zero extra network" rule in AGENTS.md still holds.
   */
  function setupLocalDataWatcher() {
    if (!stopped) selectionScenes.start();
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
    stopDataSync,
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
