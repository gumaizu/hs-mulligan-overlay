"use strict";

// 竞技场选牌/弃牌控制器：内存优先 + Windows 原生 OCR 兜底，严格清理选牌→弃牌与退场残留。
const {
  buildArenaDraftStrip,
  buildArenaDraftStripByIds,
  buildArenaCutStrip,
  matchArenaDeckListByOcrLines,
} = require("../core/arenaDraftAdvisor");
const { readArenaMemory } = require("./hsMemoryBridge");
const {
  DRAFT_NAME_REGIONS,
  parseArenaLogDraft,
  readArenaLogDraft,
  readArenaLogSize,
  captureDraftCardNames,
  captureDraftDeckSidebar,
  computeScaledBounds,
} = require("./arenaDraftCapture");

function resolveDraftContext(state, override) {
  if (override && (Array.isArray(override.draftedCardIds) || override.heroClass)) {
    return {
      heroClass: override.heroClass || null,
      draftedCardIds: Array.isArray(override.draftedCardIds) ? override.draftedCardIds : [],
    };
  }
  const logsDir =
    (state && (state.logsDir || (state.bootLogs && state.bootLogs.logsDir))) || null;
  const fromLog = readArenaLogDraft(logsDir);
  if (fromLog.draftedCardIds.length || fromLog.heroClass) return fromLog;
  return {
    heroClass: (state && state.arenaDraftClass) || null,
    draftedCardIds: Array.isArray(state && state.arenaDraftDeck) ? state.arenaDraftDeck : [],
  };
}

function stripSignature(strip) {
  if (!strip) return "";
  if (strip.kind === "arenaCut" && Array.isArray(strip.cuts)) {
    return `arenaCut|${strip.totalCards || 0}|${strip.cuts.map((c) => `${c.cardId}:${c.keepScore}`).join("|")}`;
  }
  if (!Array.isArray(strip.slots)) return "";
  return `${strip.kind || "arenaDraft"}|${strip.slots
    .map((s) => `${s.cardId || ""}:${s.score || 0}:${s.synergyBonus || 0}`)
    .join("|")}`;
}

function stopArenaDraftWatch(state) {
  if (!state) return;
  if (state._arenaDraftWatchTimer) {
    clearInterval(state._arenaDraftWatchTimer);
    state._arenaDraftWatchTimer = null;
  }
  if (state._arenaDraftLogDelay) {
    clearTimeout(state._arenaDraftLogDelay);
    state._arenaDraftLogDelay = null;
  }
}

/** 清空选牌/弃牌残留、推进令牌作废在途扫描并同步收起贴牌条。 */
function clearArenaDraftState(state, syncSlotStrip = null) {
  if (!state) return;
  const hadStrip = Boolean(state.arenaDraftStrip);
  stopArenaDraftWatch(state);
  state._arenaDraftSeq = (state._arenaDraftSeq || 0) + 1;
  state._arenaDraftScanning = false;
  state._arenaDraftEmptyTicks = 0;
  state._arenaCutCardSet = null;
  if (state.arenaDraftStrip !== undefined) state.arenaDraftStrip = null;
  if (hadStrip && typeof syncSlotStrip === "function") syncSlotStrip();
}

async function tryBuildCutStrip({ state, bounds, ctx, runDeckOcr, hasOverride = false }) {
  const logIds = Array.isArray(ctx && ctx.draftedCardIds) ? ctx.draftedCardIds : [];
  let ocrIds = [];
  if (typeof runDeckOcr === "function") {
    try {
      const rawSidebar = await runDeckOcr(bounds);
      ocrIds = matchArenaDeckListByOcrLines(rawSidebar);
    } catch {
      ocrIds = [];
    }
    // 右侧套牌栏扫不到卡表（<3 张）且无测试覆盖时禁止凭旧 Arena.log 误弹弃牌条
    if (ocrIds.length < 3 && !hasOverride) return null;
  }
  const prevSet = state && state._arenaCutCardSet instanceof Set ? state._arenaCutCardSet : new Set();
  const base = logIds.length >= 25 ? logIds : logIds.concat(ocrIds);
  for (const id of base) prevSet.add(id);
  if (state) state._arenaCutCardSet = prevSet;
  const merged = logIds.length >= 25 ? logIds.slice() : Array.from(prevSet);
  if (merged.length < 5) return null;
  const source = logIds.length >= 25 ? "log" : logIds.length ? "mixed" : "ocr";
  return buildArenaCutStrip(merged, {
    heroClass: ctx && ctx.heroClass,
    cutCount: 5,
    source,
  });
}

async function runDraftScanOnce({
  state,
  screen,
  syncSlotStrip,
  runOcr = captureDraftCardNames,
  runDeckOcr = captureDraftDeckSidebar,
  readMemory = readArenaMemory,
  draftContext = null,
  isForeground = null,
  autoRefresh = true,
  pollMs = 1600,
  isAuto = false,
}) {
  if (!state || state._arenaDraftScanning) return null;
  if (isAuto && !state.arenaDraftStrip) return null;
  const seq = state._arenaDraftSeq || 0;
  const scanId = (state._arenaDraftScanId || 0) + 1;
  state._arenaDraftScanId = scanId;
  state._arenaDraftScanning = true;
  const isStale = () => (state._arenaDraftSeq || 0) !== seq || Boolean(state.windowManager && state.windowManager._overlayInMatch);
  try {
    const mem = typeof readMemory === "function" ? await readMemory().catch(() => null) : null;
    if (isStale() || (isAuto && !state.arenaDraftStrip)) return null;
    const hasOverride = Boolean(
      draftContext && Array.isArray(draftContext.draftedCardIds) && draftContext.draftedCardIds.length >= 25
    );
    const ctx = resolveDraftContext(state, draftContext);

    if (mem && mem.ok) {
      const effDeck = mem.deckCardIds.length ? mem.deckCardIds : ctx.draftedCardIds;
      const effClass = mem.heroClass || ctx.heroClass;
      const redraftIds = Array.isArray(mem.redraftCardIds) ? mem.redraftCardIds : [];
      // 先判 inCut 再判 mem.choices，防弃牌阶段残留 m_choices 继续贴选牌条
      const inCut = redraftIds.length > 0 || effDeck.length > 30;
      const cutDeck = redraftIds.length >= 25 && redraftIds.length > effDeck.length ? redraftIds : effDeck;
      if (inCut && cutDeck.length >= 25) {
        const wasAutoDraft = isAuto && state.arenaDraftStrip && state.arenaDraftStrip.kind === "arenaDraft";
        const cutStrip = buildArenaCutStrip(cutDeck, { heroClass: effClass, cutCount: 5, source: "memory" });
        stopArenaDraftWatch(state);
        state._arenaDraftEmptyTicks = 0;
        state._arenaCutCardSet = null;
        state.arenaDraftStrip = cutStrip;
        if (typeof syncSlotStrip === "function") syncSlotStrip();
        if (wasAutoDraft && autoRefresh) {
          startArenaCutWatch({
            state,
            screen,
            syncSlotStrip,
            runDeckOcr,
            readMemory,
            draftContext,
            isForeground,
            pollMs: Math.min(Number(pollMs) || 1200, 1200),
          });
        }
        return cutStrip;
      }
      if (mem.choices.length >= 1) {
        const mStrip = buildArenaDraftStripByIds(mem.choices, {
          heroClass: effClass,
          draftedCardIds: effDeck,
          source: "memory",
        });
        state._arenaDraftEmptyTicks = 0;
        state._arenaCutCardSet = null;
        if (!isAuto || stripSignature(mStrip) !== stripSignature(state.arenaDraftStrip)) {
          state.arenaDraftStrip = mStrip;
          if (typeof syncSlotStrip === "function") syncSlotStrip();
        }
        return mStrip;
      }
      if (isAuto) {
        state._arenaDraftEmptyTicks = (state._arenaDraftEmptyTicks || 0) + 1;
        if (state._arenaDraftEmptyTicks >= 2) {
          clearArenaDraftState(state, syncSlotStrip);
        }
      } else {
        clearArenaDraftState(state, syncSlotStrip);
      }
      return null;
    }

    // 内存自动轮询下 DraftDisplay 失活即计数收起，不回退桌面 OCR
    if (isAuto && state.arenaDraftStrip && state.arenaDraftStrip.source === "memory") {
      state._arenaDraftEmptyTicks = (state._arenaDraftEmptyTicks || 0) + 1;
      if (state._arenaDraftEmptyTicks >= 2) {
        clearArenaDraftState(state, syncSlotStrip);
      }
      return null;
    }

    const bounds = computeScaledBounds(screen);
    const texts =
      typeof runOcr === "function"
        ? await Promise.resolve(runOcr(bounds)).catch(() => ["", "", ""])
        : ["", "", ""];
    if (isStale() || (isAuto && !state.arenaDraftStrip)) return null;
    const strip = buildArenaDraftStrip(texts, ctx);
    if (isAuto) {
      if (strip.matchedCount === 0) {
        state._arenaDraftEmptyTicks = (state._arenaDraftEmptyTicks || 0) + 1;
        if (state._arenaDraftEmptyTicks >= 2 && state.arenaDraftStrip.kind === "arenaDraft") {
          state._arenaCutCardSet = new Set();
          const cutStrip = await tryBuildCutStrip({ state, bounds, ctx, runDeckOcr, hasOverride });
          if (isStale() || !state.arenaDraftStrip) return null;
          if (cutStrip) {
            stopArenaDraftWatch(state);
            state._arenaDraftEmptyTicks = 0;
            state.arenaDraftStrip = cutStrip;
            if (typeof syncSlotStrip === "function") syncSlotStrip();
            if (autoRefresh) {
              startArenaCutWatch({
                state,
                screen,
                syncSlotStrip,
                runDeckOcr,
                readMemory,
                draftContext,
                isForeground,
                pollMs: Math.min(Number(pollMs) || 1200, 1200),
              });
            }
            return cutStrip;
          }
        }
        if (state._arenaDraftEmptyTicks >= 4) {
          clearArenaDraftState(state, syncSlotStrip);
        }
        return null;
      }
      state._arenaDraftEmptyTicks = 0;
      state._arenaCutCardSet = null;
      if (stripSignature(strip) !== stripSignature(state.arenaDraftStrip)) {
        state.arenaDraftStrip = strip;
        if (typeof syncSlotStrip === "function") syncSlotStrip();
      }
      return strip;
    }

    state._arenaDraftEmptyTicks = 0;
    if (strip.matchedCount === 0) {
      state._arenaCutCardSet = new Set();
      const cutStrip = await tryBuildCutStrip({ state, bounds, ctx, runDeckOcr, hasOverride });
      if (isStale()) return null;
      if (cutStrip) {
        state.arenaDraftStrip = cutStrip;
        if (typeof syncSlotStrip === "function") syncSlotStrip();
        return cutStrip;
      }
      // OCR 空结果且不在弃牌界面：清空旧条与残留状态
      clearArenaDraftState(state, syncSlotStrip);
      return null;
    }
    state._arenaCutCardSet = null;
    state.arenaDraftStrip = strip;
    if (typeof syncSlotStrip === "function") syncSlotStrip();
    return strip;
  } finally {
    if (state._arenaDraftScanId === scanId) state._arenaDraftScanning = false;
  }
}

function startArenaDraftWatch({
  state,
  screen,
  syncSlotStrip,
  runOcr = captureDraftCardNames,
  runDeckOcr = captureDraftDeckSidebar,
  readMemory = readArenaMemory,
  draftContext = null,
  isForeground = null,
  pollMs = 1600,
  logCheckMs = 400,
  logDelayMs = 650,
}) {
  stopArenaDraftWatch(state);
  let lastLogSize = readArenaLogSize(state);
  let lastPollAt = Date.now();
  const scanAuto = () =>
    runDraftScanOnce({
      state,
      screen,
      syncSlotStrip,
      runOcr,
      runDeckOcr,
      readMemory,
      draftContext,
      isForeground,
      autoRefresh: true,
      pollMs,
      isAuto: true,
    }).catch(() => {});

  const timer = setInterval(() => {
    if (!state.arenaDraftStrip || state.arenaDraftStrip.kind !== "arenaDraft") {
      stopArenaDraftWatch(state);
      return;
    }
    if (typeof isForeground === "function" && !isForeground()) return;

    const curLogSize = readArenaLogSize(state);
    if (curLogSize >= 0 && lastLogSize >= 0 && curLogSize !== lastLogSize) {
      lastLogSize = curLogSize;
      lastPollAt = Date.now();
      if (state._arenaDraftLogDelay) clearTimeout(state._arenaDraftLogDelay);
      const delay = setTimeout(() => {
        state._arenaDraftLogDelay = null;
        scanAuto();
      }, logDelayMs);
      if (typeof delay.unref === "function") delay.unref();
      state._arenaDraftLogDelay = delay;
      return;
    }

    const now = Date.now();
    if (now - lastPollAt >= pollMs) {
      lastPollAt = now;
      scanAuto();
    }
  }, logCheckMs);
  if (typeof timer.unref === "function") timer.unref();
  state._arenaDraftWatchTimer = timer;
}

function startArenaCutWatch({
  state,
  screen,
  syncSlotStrip,
  runDeckOcr = captureDraftDeckSidebar,
  readMemory = readArenaMemory,
  draftContext = null,
  isForeground = null,
  pollMs = 1200,
}) {
  stopArenaDraftWatch(state);
  const watchSeq = state._arenaDraftSeq || 0;
  let emptyTicks = 0;
  const hide = () => clearArenaDraftState(state, syncSlotStrip);
  const timer = setInterval(async () => {
    if ((state._arenaDraftSeq || 0) !== watchSeq || !state.arenaDraftStrip || state.arenaDraftStrip.kind !== "arenaCut") {
      stopArenaDraftWatch(state);
      return;
    }
    if (state._arenaDraftScanning) return;
    if (typeof isForeground === "function" && !isForeground()) return;
    const scanId = (state._arenaDraftScanId || 0) + 1;
    state._arenaDraftScanId = scanId;
    state._arenaDraftScanning = true;
    try {
      if (state.arenaDraftStrip.source === "memory" && typeof readMemory === "function") {
        const mem = await readMemory().catch(() => null);
        if ((state._arenaDraftSeq || 0) !== watchSeq || !state.arenaDraftStrip || state.arenaDraftStrip.kind !== "arenaCut") return;
        const doneCut =
          !mem ||
          !mem.ok ||
          ((!Array.isArray(mem.redraftCardIds) || mem.redraftCardIds.length === 0) &&
            mem.deckCardIds.length <= 30);
        if (doneCut) {
          emptyTicks += 1;
          if (emptyTicks >= 2) hide();
          return;
        }
        emptyTicks = 0;
        return;
      }
      const prevSize = state._arenaCutCardSet instanceof Set ? state._arenaCutCardSet.size : 0;
      const bounds = computeScaledBounds(screen);
      const rawSidebar = typeof runDeckOcr === "function" ? await runDeckOcr(bounds).catch(() => "") : "";
      if ((state._arenaDraftSeq || 0) !== watchSeq || !state.arenaDraftStrip || state.arenaDraftStrip.kind !== "arenaCut") return;
      const ocrIds = matchArenaDeckListByOcrLines(rawSidebar);
      if (ocrIds.length < 3) {
        emptyTicks += 1;
        if (emptyTicks >= 2) hide();
        return;
      }
      emptyTicks = 0;
      const ctx = resolveDraftContext(state, draftContext);
      const prevSet = state._arenaCutCardSet instanceof Set ? state._arenaCutCardSet : new Set();
      for (const id of ocrIds) prevSet.add(id);
      state._arenaCutCardSet = prevSet;
      if (prevSet.size > prevSize) {
        state.arenaDraftStrip = buildArenaCutStrip(Array.from(prevSet), {
          heroClass: ctx && ctx.heroClass,
          cutCount: 5,
          source: "ocr",
        });
        if (typeof syncSlotStrip === "function") syncSlotStrip();
      }
    } finally {
      if (state._arenaDraftScanId === scanId) state._arenaDraftScanning = false;
    }
  }, Math.max(30, Number(pollMs) || 1200));
  if (typeof timer.unref === "function") timer.unref();
  state._arenaDraftWatchTimer = timer;
}

async function toggleArenaDraftScan({
  state,
  screen,
  syncSlotStrip,
  runOcr = captureDraftCardNames,
  runDeckOcr = captureDraftDeckSidebar,
  readMemory = readArenaMemory,
  draftContext = null,
  isForeground = null,
  autoRefresh = true,
  pollMs = 1600,
  logCheckMs = 400,
}) {
  if (!state) return null;
  if (state.arenaDraftStrip) {
    clearArenaDraftState(state, syncSlotStrip);
    return null;
  }
  const seqBefore = state._arenaDraftSeq || 0;
  const strip = await runDraftScanOnce({
    state,
    screen,
    syncSlotStrip,
    runOcr,
    runDeckOcr,
    readMemory,
    draftContext,
    isForeground,
    autoRefresh,
    pollMs,
    isAuto: false,
  });
  if ((state._arenaDraftSeq || 0) !== seqBefore) return null;
  if (strip && strip.kind === "arenaDraft" && autoRefresh) {
    startArenaDraftWatch({
      state,
      screen,
      syncSlotStrip,
      runOcr,
      runDeckOcr,
      readMemory,
      draftContext,
      isForeground,
      pollMs,
      logCheckMs,
    });
  } else if (strip && strip.kind === "arenaCut" && autoRefresh) {
    startArenaCutWatch({
      state,
      screen,
      syncSlotStrip,
      runDeckOcr,
      readMemory,
      draftContext,
      isForeground,
      pollMs: Math.min(pollMs, 1200),
    });
  }
  return strip;
}

module.exports = {
  DRAFT_NAME_REGIONS,
  parseArenaLogDraft,
  readArenaLogDraft,
  captureDraftCardNames,
  stopArenaDraftWatch,
  clearArenaDraftState,
  runDraftScanOnce,
  toggleArenaDraftScan,
};
