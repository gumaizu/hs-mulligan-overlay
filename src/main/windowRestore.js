"use strict";

/**
 * 窗口位置/尺寸的恢复与贴牌条同步（D49）。
 *
 * 边界说明：
 * - **主悬浮窗与双记牌窗**的 bounds 持久化与恢复在 `windowManager.js`（那里本来就管几何与 `BrowserWindow`）；
 *   本模块不重复一份，避免同一条规矩两处实现。
 * - 本模块只接管仍留在 `main.js` 的那一半：**贴牌条的落位与显隐**。它没有自己的持久化状态，
 *   每次同步都按「主屏 bounds × 实测比例 + `config.slotStripOffset` 校准」重算，
 *   所以「恢复」= 从配置读偏移 + 从屏幕读边界，改完下一局生效（D24）。
 *
 * 依赖全部由外层注入（本文件不 require electron），可在纯 Node 下用桩测几何。
 */

const { mergeAiMulligan } = require("../core/planCoach");
const { buildCounterStripData, computeCounterFrame } = require("../core/counterStrip");
const { isArenaMatch } = require("./dataSync");
const { mulliganKey } = require("./mulliganCoach");

/**
 * @param {object} ctx
 * @param {object} ctx.state                    主进程共享状态（读 parser / configStore / dataClient / selectedDeckFull，写 slotStripKey）
 * @param {object} ctx.screen                   Electron `screen`（或同形桩，只需 `getPrimaryDisplay()`）
 * @param {Function} ctx.buildStripData         核心：算出「该贴什么」（内容）
 * @param {Function} [ctx.getTrackerSnapshot]   记牌器快照（D75：发现打分要血线/场面/法力）
 * @param {Function} ctx.layoutFor              核心：按张数给槽位比例
 * @param {Function} ctx.computeStripFrame      核心：按 gameRect × layout + 偏移算窗口矩形
 * @param {Function} ctx.clampFrameToBounds     核心：把矩形夹回屏幕内
 * @param {number} ctx.COMPACT_STRIP_HEIGHT     紧凑档阈值（可用高度不够放放大后的两行就降级）
 */
function createWindowRestore(ctx) {
  const {
    state,
    screen,
    buildStripData,
    getTrackerSnapshot = null,
    layoutFor,
    computeStripFrame,
    clampFrameToBounds,
    COMPACT_STRIP_HEIGHT,
  } = ctx;

  let coachWaitKey = null;
  let coachWaitStartedAt = 0;

  function resolveCoachWaitStart(coach, waitKey) {
    if (coach && Number.isFinite(coach.startedAt) && coach.startedAt > 0) {
      coachWaitKey = waitKey;
      coachWaitStartedAt = coach.startedAt;
      return coach.startedAt;
    }
    if (coachWaitKey !== waitKey || !coachWaitStartedAt) {
      coachWaitKey = waitKey;
      coachWaitStartedAt = Date.now();
    }
    return coachWaitStartedAt;
  }

  function clearCoachWait() {
    coachWaitKey = null;
    coachWaitStartedAt = 0;
  }

  function safeSnapshot() {
    if (typeof getTrackerSnapshot !== "function") return null;
    try {
      return getTrackerSnapshot();
    } catch {
      return null;
    }
  }

  function resolveCoachSnapshot(snap) {
    if (snap && snap.coach && typeof snap.coach === "object") return snap.coach;
    const ctrl = state && state.coachController;
    if (ctrl && typeof ctrl.getState === "function") {
      try {
        return ctrl.getState();
      } catch {
        return null;
      }
    }
    return null;
  }

  /**
   * 当前该贴什么：发现 > 起手 > 我方回合云端步骤条 > 极简置顶计数器（对局中无弹窗时）。
   * 返回 null 表示「不该贴」。
   */
  function resolveSlotStripData(precomputedSnap = null) {
    if (state.arenaDraftStrip) return state.arenaDraftStrip;
    const game = state.parser.getState();
    if (game.discoverCards && game.discoverCards.length) {
      const isArena = isArenaMatch(state);
      // D75：发现推荐要看局势（血线/场面/法力），快照取不到就退化成「只贴牌不推荐」。
      const snap = precomputedSnap || safeSnapshot();
      const oppBest = isArena ? null : snap?.opponent?.prediction?.best;
      return buildStripData({
        kind: "discover",
        isArena,
        discoverCards: game.discoverCards,
        cardIdIndex: state.dataClient ? state.dataClient.cardIdIndex : null,
        focusCards: state.configStore ? state.configStore.get("focusCards") : [],
        // 只有构筑模式使用卡组发现胜率和原型，竞技场保留通用局面打分。
        deck: isArena ? null : state.selectedDeckFull,
        cardTextIndex: state.cardTextIndex || null,
        boardSnapshot: snap ? snap.boardSnapshot : null,
        deckProfile: isArena ? null : state.deckProfile || null,
        oppArchetype: (oppBest && oppBest.archetype) || "",
        entities: state.parser.entities || null,
        // D76：读牌要看对手手牌留存（`opponent.hand[*].turnsInHand`），整份快照一起给。
        trackerSnapshot: snap,
      });
    }
    if (game.phase === "MULLIGAN" && state.mulliganAdvice) {
      // 已落地后场景仍可能变化，禁止把上一次选择的建议带进当前贴牌条。
      const isArena = isArenaMatch(state) === true;
      const ai = state.mulliganAi;
      const current = ai?.requestKey && ai.requestKey === mulliganKey(state, game, isArena)
        && state.configStore?.get("aiCoachEnabled") !== false;
      return buildStripData({
        kind: "mulligan",
        mulliganAdvice: current ? mergeAiMulligan(state.mulliganAdvice, ai) : state.mulliganAdvice,
        isArena,
      });
    }
    const snap = precomputedSnap || safeSnapshot();
    const board = snap && snap.boardSnapshot ? snap.boardSnapshot : snap;
    if (
      game.phase !== "MULLIGAN" &&
      board &&
      board.active === true &&
      board.isMyTurn === true
    ) {
      const coach = resolveCoachSnapshot(snap);
      const steps = coach && Array.isArray(coach.steps) ? coach.steps.filter(Boolean) : [];
      if (coach && coach.enabled !== false && coach.mode !== "discover") {
        if (coach.status === "loading") {
          const freePlan = Boolean(coach.freePlan);
          const etaText = freePlan ? "约 10~14s" : "约 4~6s";
          const waitKey = `loading|${coach.signature || ""}|${freePlan ? 1 : 0}`;
          const startedAt = resolveCoachWaitStart(coach, waitKey);
          return {
            kind: "coach",
            loading: true,
            freePlan,
            etaText,
            startedAt,
          };
        }
        if (coach.status === "ready" && steps.length > 0) {
          if (coach.refreshing === true) {
            const freePlan = Boolean(coach.freePlan);
            const etaText = freePlan ? "约 10~14s" : "约 4~6s";
            const waitKey = `refreshing|${coach.signature || ""}|${freePlan ? 1 : 0}`;
            const startedAt = resolveCoachWaitStart(coach, waitKey);
            return {
              kind: "coach",
              verdict: String(coach.verdict || ""),
              steps,
              refreshing: true,
              freePlan,
              etaText,
              startedAt,
            };
          }
          clearCoachWait();
          return {
            kind: "coach",
            verdict: String(coach.verdict || ""),
            steps,
          };
        }
      }
      clearCoachWait();
    } else {
      clearCoachWait();
    }
    if (!state.configStore || state.configStore.get("counterStripEnabled") !== false) {
      const counter = snap ? buildCounterStripData(snap) : null;
      if (counter) return counter;
    }
    return null;
  }

  /**
   * 贴牌条的唯一同步点。幂等：位置与内容都没变就直接返回，不重复 `showSlotStrip`。
   */
  function syncSlotStrip(precomputedSnap = null) {
    const wm = state.windowManager;
    if (!wm) return;

    const sendClearFrame = () => {
      if (typeof wm.sendSlotStrip === "function") wm.sendSlotStrip("slotstrip:data", { kind: "" });
    };
    const hide = () => {
      if (state.slotStripKey === null && state.slotStripKind === null) return;
      state.slotStripKey = null;
      state.slotStripKind = null;
      wm.hideSlotStrip();
      sendClearFrame();
    };
    // 跨类别换位置前先藏窗并发清空帧（IPC 有序），避免 setBounds 移动旧 DOM 闪旧胶囊。
    const clearBeforeKindSwitch = (nextKind) => {
      if (!state.slotStripKind || state.slotStripKind === nextKind) return;
      wm.hideSlotStrip();
      sendClearFrame();
    };

    if (!state.configStore || !state.configStore.get("slotStripEnabled")) {
      hide();
      return;
    }

    const data = resolveSlotStripData(precomputedSnap);
    if (!data) {
      hide();
      return;
    }

    const display = screen.getPrimaryDisplay();
    const offset = state.configStore.get("slotStripOffset") || {};

    if (data.kind === "arenaCut") {
      const b = display.bounds;
      const frame = clampFrameToBounds(
        {
          x: Math.round(b.x + b.width * 0.08),
          width: Math.round(b.width * 0.62),
          bottom: Math.round(b.y + b.height * 0.215),
          maxHeight: 74,
        },
        b
      );
      const key = [
        "arenaCut",
        frame.x,
        frame.bottom,
        frame.width,
        data.totalCards,
        JSON.stringify(data.cuts),
      ].join("|");
      if (key === state.slotStripKey) return;
      clearBeforeKindSwitch("arenaCut");
      state.slotStripKey = key;
      state.slotStripKind = "arenaCut";
      wm.showSlotStrip(frame, { ...data, compact: false });
      return;
    }

    if (data.kind === "coach") {
      if (data.loading) {
        const frame = computeCounterFrame({
          gameRect: display.bounds,
          itemCount: 4,
          height: 34,
        });
        if (!frame) {
          hide();
          return;
        }
        const clamped = clampFrameToBounds(frame, display.bounds);
        const key = [
          "coach-loading",
          clamped.x,
          clamped.bottom,
          clamped.width,
          clamped.maxHeight,
          data.freePlan ? 1 : 0,
          data.etaText,
          data.startedAt,
        ].join("|");
        if (key === state.slotStripKey) return;
        clearBeforeKindSwitch("coach");
        state.slotStripKey = key;
        state.slotStripKind = "coach";
        wm.showSlotStrip(clamped, {
          kind: "coach",
          loading: true,
          freePlan: data.freePlan,
          etaText: data.etaText,
          startedAt: data.startedAt,
          compact: false,
        });
        return;
      }
      const isRefreshing = data.refreshing === true;
      const frame = computeCounterFrame({
        gameRect: display.bounds,
        itemCount: Math.max(isRefreshing ? 5 : 4, Math.ceil(data.steps.length * 1.5) + (isRefreshing ? 2 : 1)),
        height: 34,
      });
      if (!frame) {
        hide();
        return;
      }
      const clamped = clampFrameToBounds(frame, display.bounds);
      const key = [
        "coach",
        clamped.x,
        clamped.bottom,
        clamped.width,
        clamped.maxHeight,
        data.verdict,
        isRefreshing ? `r:${data.etaText}:${data.startedAt}` : "",
        JSON.stringify(data.steps),
      ].join("|");
      if (key === state.slotStripKey) return;
      clearBeforeKindSwitch("coach");
      state.slotStripKey = key;
      state.slotStripKind = "coach";
      const payload = {
        kind: "coach",
        verdict: data.verdict,
        steps: data.steps,
        compact: false,
      };
      if (isRefreshing) {
        payload.refreshing = true;
        payload.freePlan = data.freePlan;
        payload.etaText = data.etaText;
        payload.startedAt = data.startedAt;
      }
      wm.showSlotStrip(clamped, payload);
      return;
    }

    if (data.kind === "counter") {
      const frame = computeCounterFrame({
        gameRect: display.bounds,
        itemCount: data.items.length,
      });
      if (!frame) {
        hide();
        return;
      }
      const clamped = clampFrameToBounds(frame, display.bounds);
      const key = [
        "counter",
        clamped.x,
        clamped.bottom,
        clamped.width,
        clamped.maxHeight,
        JSON.stringify(data.items),
      ].join("|");
      if (key === state.slotStripKey) return;
      clearBeforeKindSwitch("counter");
      state.slotStripKey = key;
      state.slotStripKind = "counter";
      wm.showSlotStrip(clamped, { kind: "counter", items: data.items, compact: false });
      return;
    }

    const layout = layoutFor(data.kind, data.slots.length);
    if (!layout) {
      hide();
      return;
    }

    const frame = computeStripFrame({
      gameRect: display.bounds,
      layout,
      offsetX: Number(offset.dx) || 0,
      offsetY: Number(offset.dy) || 0,
    });
    if (!frame) {
      hide();
      return;
    }

    // 槽位是窗口内局部坐标，窗口整体被夹回屏幕内时它们会跟着走，不需要重算。
    const clamped = clampFrameToBounds(frame, display.bounds);
    // 两份数据要合起来：frame.slots 只有几何（left/width），data.slots 只有内容。
    const slots = data.slots.map((slot, i) => ({
      ...slot,
      left: frame.slots[i] ? frame.slots[i].left : 0,
      width: frame.slots[i] ? frame.slots[i].width : 0,
    }));

    const key = [
      data.kind,
      clamped.x,
      clamped.bottom,
      clamped.width,
      clamped.maxHeight,
      JSON.stringify(slots),
    ].join("|");
    if (key === state.slotStripKey) return;
    clearBeforeKindSwitch(data.kind);
    state.slotStripKey = key;
    state.slotStripKind = data.kind;
    // 可用高度不够放放大后的两行时降回紧凑字号（见 COMPACT_STRIP_HEIGHT 注释）。
    wm.showSlotStrip(clamped, {
      kind: data.kind,
      slots,
      compact: clamped.maxHeight < COMPACT_STRIP_HEIGHT,
    });
  }

  // 供 trackerPush 在 100ms 刷新时直推计数器快照，无需改动受保护的 main.js。
  if (state && typeof state === "object") {
    state._syncSlotStrip = syncSlotStrip;
  }

  return { resolveSlotStripData, syncSlotStrip };
}

module.exports = { createWindowRestore };
