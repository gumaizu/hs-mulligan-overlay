"use strict";

/**
 * 回合内实时重算的纯计算（D61）。
 *
 * `coachController` 原本用 `_lastTurnKey` 整回合锁：一个回合只算一次，
 * 玩家打牌 / 偏离计划 / 随从交换都不再重算，教练卡停在过时的建议上。
 * 这里提供两样东西，让 controller 改成「局面签名 + 防抖」驱动：
 *   - `buildMidturnSignature`：只描述**当前可行动局面**（不含 turn），
 *     签名变了就说明这一回合确实有新动作可做，值得重算一次。
 *   - `hasPlayableAction`：无可用操作守门 —— 剩余费用打不起任何手牌、技能也用不了、
 *     又没有可攻击随从时，别白刷本地模型。
 *
 * 纯 Node/JS，零 Electron 依赖（AGENTS.md §2）。
 */

/** 手牌顺序在炉石里无语义（换位置不算新动作），稳定排序避免误触发。 */
function handKey(hand) {
  return (hand || [])
    .map((c) => {
      if (!c) return "";
      const id = c.cardId || c.name || "?";
      const cost = c.cost == null ? "?" : c.cost;
      return `${id}:${cost}`;
    })
    .filter(Boolean)
    .sort()
    .join(",");
}

/** 随从摘要：血攻 + 剩余攻击 + 嘲讽，覆盖「交换/死亡/召唤」三类场面变化。 */
function minionKey(minions) {
  return (minions || [])
    .map((m) => {
      if (!m) return "";
      const id = m.id == null ? (m.name || "?") : m.id;
      const atk = m.atk == null ? "?" : m.atk;
      const hp = m.hp == null ? (m.health == null ? "?" : m.health) : m.hp;
      return `${id}:${atk}/${hp}:${m.rem || 0}${m.taunt ? "T" : ""}`;
    })
    .filter(Boolean)
    .sort()
    .join(",");
}

/**
 * 回合内局面签名。刻意**不含 turn**：跨回合的「换回合初算一次」交给 controller
 * 的 reset/skip 分支；这里只回答「同一回合内，可行动局面是否变了」。
 */
function buildMidturnSignature(boardSnapshot) {
  const snap = boardSnapshot || {};
  if (!snap.active || !snap.isMyTurn) return "";
  const me = snap.me || {};
  const opp = snap.opp || {};
  const mana = Number(snap.mana && snap.mana.avail) || 0;
  const hp = me.heroPower || null;
  return [
    `M${mana}`,
    `H[${handKey(me.hand)}]`,
    `FM[${minionKey(me.minions)}]`,
    `OM[${minionKey(opp.minions)}]`,
    `HP${hp && hp.ready ? 1 : 0}:${hp && hp.cost != null ? hp.cost : "?"}`,
  ].join("|");
}

/**
 * 无可用操作守门：没有任何能打的手牌、英雄技能不可用、也没有可攻击随从 → 跳过 AI。
 * 注意 0 费牌在 0 费时仍算可打（免费动作），术士 1 费技能同理。
 */
function hasPlayableAction(boardSnapshot) {
  const snap = boardSnapshot || {};
  if (!snap.active || !snap.isMyTurn) return false;
  const me = snap.me || {};
  const mana = Number(snap.mana && snap.mana.avail) || 0;
  for (const c of me.hand || []) {
    if (!c) continue;
    const cost = c.cost == null ? null : Number(c.cost);
    if (cost != null && Number.isFinite(cost) && cost <= mana) return true;
  }
  const hp = me.heroPower;
  if (hp && hp.ready !== false) {
    const cost = hp.cost == null ? 2 : Number(hp.cost);
    if (Number.isFinite(cost) && cost <= mana) return true;
  }
  for (const m of me.minions || []) {
    if (m && (Number(m.rem) || 0) > 0) return true;
  }
  return false;
}

module.exports = {
  buildMidturnSignature,
  hasPlayableAction,
};
