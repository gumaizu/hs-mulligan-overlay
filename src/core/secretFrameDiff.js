"use strict";

/**
 * 奥秘实战状态差分（D99）：对比前后两帧规范化快照，自动识别
 *   - 敌方新挂奥秘（addEnemySecret）
 *   - 奥秘减少/触发（triggerEnemySecret）
 *   - 我方随从打脸 / 随从撞随从 / 打出随从 / 打出法术（recordPlayerAction）
 * 纯 Node、零依赖；trackerPush 只持有单局 host 并在每帧调用 syncSecretTracker。
 */

const { createSecretTracker, addEnemySecret, triggerEnemySecret, recordPlayerAction } = require("./secretTracker");

function buildSecretFrame(snapshot) {
  const bs = (snapshot && snapshot.boardSnapshot) || {};
  const me = bs.me || {}, opp = bs.opp || {};
  const secrets = new Map();
  const active =
    snapshot && snapshot.opponent && snapshot.opponent.secrets && Array.isArray(snapshot.opponent.secrets.active)
      ? snapshot.opponent.secrets.active
      : [];
  for (const s of active) {
    if (!s) continue;
    const id = String(s.entityId != null ? s.entityId : s.id != null ? s.id : "");
    if (!id) continue;
    secrets.set(id, {
      entityId: id,
      classEnum: s.classEnum || "",
      classZh: s.classZh || "",
      cost: s.cost != null ? s.cost : null,
    });
  }
  const hand = new Map();
  for (const c of Array.isArray(me.hand) ? me.hand : []) {
    if (c && c.id != null) hand.set(String(c.id), String(c.type || "").toUpperCase());
  }
  const myMinions = new Map();
  for (const m of Array.isArray(me.minions) ? me.minions : []) {
    if (m && m.id != null) {
      myMinions.set(String(m.id), { rem: m.rem != null ? Number(m.rem) : null, exhausted: Boolean(m.exhausted) });
    }
  }
  const oppMinions = new Map();
  for (const m of Array.isArray(opp.minions) ? opp.minions : []) {
    if (m && m.id != null) oppMinions.set(String(m.id), { hp: Number(m.hp) || 0 });
  }
  return {
    secrets,
    hand,
    myMinions,
    oppMinions,
    meRem: me.rem != null ? Number(me.rem) : null,
    oppHp: Math.max(0, Number(opp.hp) || 0) + (Number(opp.armor) || 0),
  };
}

function diffSecretFrames(prev, cur) {
  const added = [];
  const removed = [];
  for (const [id, s] of cur.secrets) if (!prev.secrets.has(id)) added.push(s);
  for (const id of prev.secrets.keys()) if (!cur.secrets.has(id)) removed.push(id);

  const actions = [];
  let attacked = false;
  for (const [id, m] of cur.myMinions) {
    const p = prev.myMinions.get(id);
    if (!p) continue;
    if (p.rem != null && m.rem != null && m.rem < p.rem) attacked = true;
    else if (!p.exhausted && m.exhausted) attacked = true;
  }
  if (prev.meRem != null && cur.meRem != null && cur.meRem < prev.meRem) attacked = true;
  const oppMinDmg =
    cur.oppMinions.size < prev.oppMinions.size ||
    [...prev.oppMinions].some(([id, m]) => cur.oppMinions.has(id) && cur.oppMinions.get(id).hp < m.hp);
  // 我方攻击随从在交换中阵亡（前后帧消失）且敌方随从掉血/阵亡 → 也算撞随从
  if (!attacked && oppMinDmg && [...prev.myMinions.keys()].some((id) => !cur.myMinions.has(id))) attacked = true;
  if (attacked) {
    if (oppMinDmg) actions.push("attack_minion");
    if (cur.oppHp < prev.oppHp && !oppMinDmg) actions.push("attack_hero");
  }
  for (const [id, type] of prev.hand) {
    if (cur.hand.has(id)) continue;
    if (/^(M|MINION)$/.test(type)) actions.push("play_minion");
    else if (/^(S|SPELL)$/.test(type)) actions.push("play_spell");
  }
  return { added, removed, actions };
}

function createSecretFrameTracker() {
  return { tracker: createSecretTracker(), frame: null, seq: undefined };
}

/** 单局推进：新局（gameSeq 变化）或非活跃帧重置；返回当前 secretTracker 状态。 */
function syncSecretTracker(host, snapshot, gameSeq) {
  if (!snapshot || !snapshot.active) {
    host.tracker = createSecretTracker();
    host.frame = null;
    host.seq = gameSeq;
    return host.tracker;
  }
  if (host.seq !== gameSeq) {
    host.seq = gameSeq;
    host.tracker = createSecretTracker();
    host.frame = null;
  }
  const cur = buildSecretFrame(snapshot);
  if (host.frame) {
    const d = diffSecretFrames(host.frame, cur);
    for (const s of d.added) addEnemySecret(host.tracker, s);
    for (const id of d.removed) triggerEnemySecret(host.tracker, id);
    // 新挂奥秘那一帧不做动作排除（批量合并时动作可能发生在挂奥秘之前）
    if (!d.added.length) for (const type of d.actions) recordPlayerAction(host.tracker, type);
  } else {
    for (const s of cur.secrets.values()) addEnemySecret(host.tracker, s);
  }
  host.frame = cur;
  return host.tracker;
}

module.exports = { buildSecretFrame, diffSecretFrames, createSecretFrameTracker, syncSecretTracker };
