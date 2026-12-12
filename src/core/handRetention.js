"use strict";

/**
 * 对手手牌留存元数据（D76）。
 *
 * 只做三件事，全部纯函数：
 *   1. 从 parser 实体读出 `enteredTurn` / `fromMulligan` / `isCreated` / `createdBy`；
 *   2. 每帧按「当前还在 HAND 的实体」重建留存表 —— 打出 / 弃掉 / 洗回牌库的实体
 *      自然不在表里，等价于同步清理，不需要事件订阅；
 *   3. 给快照一份摘要（张数 / 起手牌数 / 衍生牌数 / 长捏张数 / 最长留存）。
 *
 * 回合口径统一用 `displayTurn`（parser 的 `drawnTurn` 也是按它写的）。
 * 起手牌 `drawnTurn` 为 0，`enteredTurn` 记 0；`turnsInHand = 当前回合 - enteredTurn`。
 */

const LONG_HELD_TURNS = 4;

function toTurn(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * 单张实体的留存元信息。
 * 缺 `drawnTurn` 且不是起手牌时按「当前回合进入」处理 —— 宁可少报长捏，也不误报。
 */
function readEntityRetention(entity, currentTurn = 0) {
  const e = entity || {};
  const turn = Math.max(0, toTurn(currentTurn));
  const drawnTurn = toTurn(e.drawnTurn);
  const fromMulligan = Boolean(e.drawnInMulligan);
  const enteredTurn = drawnTurn > 0 ? drawnTurn : fromMulligan ? 0 : turn;
  return {
    entityId: e.id,
    cardId: String(e.cardId || ""),
    enteredTurn,
    fromMulligan,
    isCreated: Boolean(e.isCreated),
    createdBy: Number(e.creator) || 0,
  };
}

/** 留存元信息 + 实时留存回合数。 */
function retentionOf(map, entityId, entity, currentTurn = 0) {
  const turn = Math.max(0, toTurn(currentTurn));
  const stored = map && typeof map.get === "function" ? map.get(entityId) : null;
  const meta = stored || readEntityRetention(entity, turn);
  return {
    ...meta,
    turnsInHand: Math.max(0, turn - toTurn(meta.enteredTurn)),
  };
}

/**
 * 重建留存表：只保留当前 HAND 里的实体。
 * 旧表里已有的条目沿用原 `enteredTurn`，避免重进 HAND（回手/回溯）被重置成 0 回合。
 */
function syncHandRetention({ previous = null, handEntities = [], currentTurn = 0 } = {}) {
  const prev = previous instanceof Map ? previous : new Map();
  const next = new Map();
  for (const entity of Array.isArray(handEntities) ? handEntities : []) {
    if (!entity || entity.id == null) continue;
    const old = prev.get(entity.id);
    if (old) {
      next.set(entity.id, {
        ...old,
        cardId: String(entity.cardId || old.cardId || ""),
        isCreated: Boolean(entity.isCreated),
      });
    } else {
      next.set(entity.id, readEntityRetention(entity, currentTurn));
    }
  }
  return next;
}

/** 快照摘要：只给数字，渲染层不用改结构。 */
function summarizeHandRetention(retention, currentTurn = 0) {
  const list = retention instanceof Map ? [...retention.values()] : [];
  let fromMulligan = 0;
  let created = 0;
  let longHeld = 0;
  let maxTurns = 0;
  for (const item of list) {
    const turns = Math.max(0, toTurn(currentTurn) - toTurn(item.enteredTurn));
    if (item.fromMulligan) fromMulligan += 1;
    if (item.isCreated) created += 1;
    if (turns >= LONG_HELD_TURNS) longHeld += 1;
    if (turns > maxTurns) maxTurns = turns;
  }
  return {
    tracked: list.length,
    fromMulligan,
    created,
    longHeld,
    maxTurns,
  };
}

module.exports = {
  LONG_HELD_TURNS,
  readEntityRetention,
  retentionOf,
  syncHandRetention,
  summarizeHandRetention,
};
