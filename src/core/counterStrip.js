"use strict";

// 极简置顶计数器（复用 slotStrip 窗口）：从盘面/情报快照提取高信号数字，纯 Node 无 Electron 依赖。
const { computeBoardAttackSummary } = require("./hudMetrics");

const COUNTER_STRIP_HEIGHT = 30;
const COUNTER_TOP_GAP = 6;
const HAND_WARN_THRESHOLD = 8;

function intOrNull(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : null;
}

function buildCounterStripData(trackerSnapshot, boardSnapshot = null) {
  const snap = trackerSnapshot && typeof trackerSnapshot === "object" ? trackerSnapshot : null;
  const board = boardSnapshot || (snap && snap.boardSnapshot) || snap;
  if (!board || board.active !== true) return null;

  const summary = computeBoardAttackSummary(board);
  if (!summary.valid) return null;

  const items = [];
  items.push({
    id: "my-atk",
    label: "我攻",
    value: summary.myLethal
      ? `${summary.myAttack}/${summary.oppEffectiveHp} 斩`
      : `${summary.myAttack}/${summary.oppEffectiveHp}`,
    tone: summary.myLethal ? "good" : "neutral",
  });
  items.push({
    id: "opp-atk",
    label: "敌攻",
    value: summary.oppLethal
      ? `${summary.oppAttack}/${summary.myEffectiveHp} 危`
      : `${summary.oppAttack}/${summary.myEffectiveHp}`,
    tone: summary.oppLethal ? "danger" : "neutral",
  });

  const intel = (snap && snap.overlayIntel) || null;
  const oppHand = (intel && intel.oppHand) || null;
  const oppHandCount = oppHand
    ? intOrNull(oppHand.handCount)
    : intOrNull(board.opp && (board.opp.handCount != null ? board.opp.handCount : Array.isArray(board.opp.hand) ? board.opp.hand.length : null));
  if (oppHandCount !== null) {
    const hasCoin = Boolean(oppHand && oppHand.hasCoin);
    const stale = oppHand ? intOrNull(oppHand.staleHoldCount) || 0 : 0;
    items.push({
      id: "opp-hand",
      label: "敌手",
      value: `${oppHandCount}${hasCoin ? "·币" : ""}${stale > 0 ? `·滞${stale}` : ""}`,
      tone: stale > 0 ? "warn" : "neutral",
    });
  }

  const me = board.me && typeof board.me === "object" ? board.me : null;
  const myHandCount = me
    ? intOrNull(me.handCount != null ? me.handCount : Array.isArray(me.hand) ? me.hand.length : null)
    : null;
  if (myHandCount !== null && myHandCount >= HAND_WARN_THRESHOLD) {
    items.push({
      id: "my-hand",
      label: "爆牌",
      value: `${myHandCount}/10`,
      tone: myHandCount >= 9 ? "danger" : "warn",
    });
  }

  const oppSecrets = intel && Array.isArray(intel.oppSecrets) ? intel.oppSecrets.filter(Boolean) : [];
  if (oppSecrets.length > 0) {
    items.push({ id: "secret", label: "奥秘", value: String(oppSecrets.length), tone: "info" });
  }

  const oppGyCount = intel && intel.graveyard && intel.graveyard.opp
    ? intOrNull(intel.graveyard.opp.minionCount) || 0
    : 0;
  if (oppGyCount > 0) {
    items.push({ id: "gy", label: "敌坟", value: String(oppGyCount), tone: "neutral" });
  }

  const quests = me && Array.isArray(me.activeQuestDetails) ? me.activeQuestDetails : [];
  const q = quests.find((x) => x && Number(x.total) > 0);
  if (q) {
    const prog = Math.max(0, Math.round(Number(q.progress) || 0));
    const total = Math.max(1, Math.round(Number(q.total) || 1));
    items.push({
      id: "quest",
      label: q.isSideQuest ? "支线" : "任务",
      value: `${prog}/${total}`,
      tone: prog >= total ? "good" : "info",
    });
  }

  return { kind: "counter", items, turn: summary.turn, isMyTurn: summary.isMyTurn };
}

function computeCounterFrame({
  gameRect,
  itemCount = 2,
  offsetX = 0,
  offsetY = 0,
  topGap = COUNTER_TOP_GAP,
  height = COUNTER_STRIP_HEIGHT,
} = {}) {
  if (!gameRect) return null;
  const w = Number(gameRect.width) || 0;
  const h = Number(gameRect.height) || 0;
  if (w <= 0 || h <= 0) return null;

  const count = Math.max(1, Math.round(Number(itemCount) || 1));
  const width = Math.min(Math.round(w * 0.92), Math.max(240, count * 116 + 24));
  const maxHeight = Math.max(24, Math.round(Number(height) || COUNTER_STRIP_HEIGHT));
  const x = Math.round(gameRect.x + (w - width) / 2 + (Number(offsetX) || 0));
  const bottom = Math.round(gameRect.y + (Number(topGap) || 0) + maxHeight + (Number(offsetY) || 0));
  return { x, width: Math.max(1, width), bottom, maxHeight, slots: [] };
}

module.exports = {
  COUNTER_STRIP_HEIGHT,
  COUNTER_TOP_GAP,
  buildCounterStripData,
  computeCounterFrame,
};
