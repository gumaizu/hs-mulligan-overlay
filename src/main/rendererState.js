"use strict";

/**
 * 渲染态组装（D51，D73 收窄）。
 *
 * 把「我方记牌窗的面板看到什么」压成一份纯投影：`buildPanelState()` 给战绩 / 设置 / 卡组，
 * `buildTacticalState()` 给战术引擎，`withPosture()` 把本地四态挂到 tactical 上。
 *
 * 三个函数都**只读快照、不写状态**（`withPosture` 只改传进来的 tactical 对象），
 * 所以可以放心地在 100ms 推送里反复调用。
 *
 * 依赖大部分由外层注入；D62 读卡组统计只调用纯函数 `buildDeckCardStatsIndex`，仍不碰 electron。
 */

const { buildDeckCardStatsIndex } = require("../core/slotAdvisor");
const { toPostGameReviewView } = require("../core/postGameHindsightReview");

/**
 * @param {object} ctx
 * @param {object} ctx.state              主进程共享状态
 * @param {object} ctx.CLASS_COLORS       职业配色表（`core/constants`）
 * @param {Function} ctx.evaluateBoard    战术引擎评估
 * @param {Function} ctx.derivePosture    D45 四态判定
 * @param {Function} ctx.buildKeyTurnWarning D45 防关键回合
 * @param {Function} ctx.attachPosture    把姿态挂到 tactical（只留 code/label/reason）
 */
function createRendererState(ctx) {
  const {
    state,
    CLASS_COLORS,
    evaluateBoard,
    derivePosture,
    buildKeyTurnWarning,
    attachPosture,
  } = ctx;

  // D62：当前卡组来自 dataClient 内存（selectedDeckFull 是它的完整对象），按对象身份缓存，
  // 100ms 推送不会反复归一化整张统计表；选卡组换了对象自然重算，零请求、零读盘。
  let cachedCardStats = { deck: null, map: null };
  function currentCardStats() {
    const dc = state.dataClient || {};
    const decks = Array.isArray(dc.decks) ? dc.decks : [];
    const deck = state.selectedDeckFull || decks[0] || null;
    if (!deck) return null;
    if (cachedCardStats.deck === deck) return cachedCardStats.map;
    cachedCardStats = { deck, map: buildDeckCardStatsIndex(deck) };
    return cachedCardStats.map;
  }

  function summarizeDeckList() {
    return (state.dataClient ? state.dataClient.decks : []).map((d) => ({
      code: d["卡组代码"] || "",
      classZh: d["职业"] || "",
      classEn: d["职业英文"] || "",
      archetype: d["卡组原型"] || "",
      archetypeEn: d["卡组原型英文"] || "",
      partition: d["分区"] || "主流",
      games: Number(d["总场次"] || 0),
      winrate: d["总胜率(%)"] != null ? Number(d["总胜率(%)"]) : null,
    }));
  }

  function buildTacticalState() {
    const board = state.parser.getBoardState();
    return evaluateBoard(board, {
      cardIdIndex: state.dataClient ? state.dataClient.cardIdIndex : null,
      cardStats: currentCardStats(),
      cardTextIndex: state.cardTextIndex || null,
    });
  }

  /**
   * D45 战术定调：把本地四态挂到 tactical 上给教练与玩家记牌卡用，
   * 同时把「防关键回合」并进 warnings。异常一律吞掉，绝不阻塞 100ms 推送。
   */
  function withPosture(tactical, { boardSnapshot, deckName, oppArchetype, oppKeyCards }) {
    if (!tactical || !tactical.active || !tactical.isMyTurn || !boardSnapshot) return tactical;
    try {
      const posture = derivePosture({
        boardSnapshot,
        tactical,
        deckName,
        oppArchetype,
        cardTextIndex: state.cardTextIndex || null,
      });
      attachPosture(tactical, posture);
      const warn = buildKeyTurnWarning({ boardSnapshot, oppKeyCards });
      if (posture && warn) {
        tactical.warnings = [
          ...(tactical.warnings || []),
          { code: "key_turn", severity: "warn", label: warn },
        ];
      }
    } catch {
      // 姿态只是加分项，算不出来就当没有
    }
    return tactical;
  }

  /**
   * D73：主悬浮窗下线后，这份投影只服务我方记牌窗的「战绩 / 设置 / 卡组」三块。
   *
   * 只留这三块真正读的字段：窗口模式、置顶、站点链接、起手建议、贴牌条状态全部删掉——
   * 它们此前只喂主窗，留着就是没人消费的死负载（而且每帧都要算一次）。
   */
  function buildPanelState() {
    const cfg = state.configStore ? state.configStore.getAll() : {};
    const game = state.parser.getState();
    const deck = state.selectedDeckFull;

    return {
      classColors: CLASS_COLORS,
      selectedDeckCode: cfg.selectedDeckCode || (deck ? deck["卡组代码"] : ""),
      selectedDeckMeta: deck
        ? {
            code: deck["卡组代码"] || "",
            classZh: deck["职业"] || "",
            classEn: deck["职业英文"] || "",
            archetype: deck["卡组原型"] || "",
            archetypeEn: deck["卡组原型英文"] || "",
            games: Number(deck["总场次"] || 0),
            winrate: deck["总胜率(%)"] != null ? Number(deck["总胜率(%)"]) : null,
          }
        : null,
      decks: summarizeDeckList(),
      dataStatus: state.dataStatus,
      logConfig: state.logConfigStatus,
      watcherStatus: state.watcherStatus,
      decksWatcherStatus: state.decksWatcherStatus,
      autoMatch: state.autoMatch,
      manualLocked: state.manualDeckOverrideInGame,
      // 错配提示要判「对局我方职业 ≠ 已选卡组职业」，所以 game 必须留着。
      game,
      matchStats: state.matchHistory ? state.matchHistory.getStats() : null,
      aiCoach: state.coachController ? state.coachController.getState() : null,
      // 赛后上帝视角复盘：只透出脱敏后的轻量展示投影（原始 prompt / 路径绝不外传）
      postGameReview: toPostGameReviewView(state.lastPostGameReview),
    };
  }

  // main.js 已冻结（体积红线不可改）：把面板推送挂到 state 上，
  // 供 blunderWiring 在云端复盘异步返回（1–9s）后复用同一份投影补推 panel:state。
  state.pushPanelState = () => {
    if (state.windowManager) {
      state.windowManager.sendTrackerSide("player", "panel:state", buildPanelState());
    }
  };

  return { summarizeDeckList, buildTacticalState, withPosture, buildPanelState };
}

module.exports = { createRendererState };
