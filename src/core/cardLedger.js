"use strict";

/**
 * D85：对局台账——「我方已打出的牌」状态机 + 「剩余牌库 / 双方已交牌」Prompt 摘要。
 *
 * 为什么只在我方这边做增量状态机：
 *   · 对手已出牌已有权威口径 `buildOpponentPlayedCards`（全表扫描、天然幂等、回溯安全），
 *     再写一套增量版本只会多出一个「两个数对不上」的 bug 源；
 *   · 我方已出牌此前完全没记（`outOfDeckOriginal` 把「在手上 / 在场上 / 已进墓地」混在一起），
 *     这才是真正缺的一块，所以按 entityId 的 zone 迁移逐帧增量累计。
 *
 * 牌库剩余量同样不在这里重算：调用方把 `buildPlayerCards` 已经算好的剩余列表传进来，
 * 本模块只负责「挑关键牌 + 压成一行」。同一条口径只留一处，数字才不会和记牌窗打架。
 *
 * 三条硬规矩：
 *   ① 回溯（Rewind）会让回合数倒退、并复用实体 ID 覆写牌面 —— 回合倒退一律重置台账，
 *      宁可丢掉重放前的历史，也不把同一张牌算第二遍；
 *   ② 无初始卡组 / 中途接入时降级成「已知牌」，绝不冒充完整牌库；
 *   ③ 没有卡牌文本索引就整行省略 —— 认不出是不是关键牌时宁可不说话。
 */

const { isCoinCardId } = require("./constants");
const { NON_CARD_TYPES } = require("./entityScan");
const { lookupCardMeta } = require("./cardMeta");
const {
  tagCard,
  TAG_AOE,
  TAG_REMOVAL,
  TAG_FACE_DMG,
  TAG_SURVIVE,
  TAG_VALUE_CHAIN,
} = require("./cardRoleTagger");

/** 牌库行最多点几张牌；再多对决策没帮助，只是白烧 token。 */
const MAX_DECK_NAMES = 7;
/** 每侧已交牌最多点几张（大牌优先）。 */
const MAX_PLAYED_NAMES = 5;
/** 单个牌名截断：中文卡名基本 ≤6 字，7 字已经足够区分。 */
const MAX_NAME_CHARS = 7;
/** 单行硬上限：两行加起来 ≤ 190 字，远低于 200 token 的增量目标。 */
const MAX_LINE_CHARS = 95;

/** 「已交牌」只看这五类：解场 / 群解 / 直伤 / 保命 / 资源。 */
const KEY_TAGS = new Set([TAG_AOE, TAG_REMOVAL, TAG_FACE_DMG, TAG_SURVIVE, TAG_VALUE_CHAIN]);

function clipName(name) {
  const s = String(name || "").trim();
  if (!s) return "";
  return s.length > MAX_NAME_CHARS ? `${s.slice(0, MAX_NAME_CHARS - 1)}…` : s;
}

function clipLine(text) {
  const s = String(text || "");
  return s.length > MAX_LINE_CHARS ? `${s.slice(0, MAX_LINE_CHARS - 1)}…` : s;
}

function metaOf(cardId, cardIdIndex) {
  return lookupCardMeta(cardId, cardIdIndex);
}

function textOf(cardId, cardTextIndex) {
  if (!cardId || !cardTextIndex || typeof cardTextIndex.get !== "function") return "";
  return String(cardTextIndex.get(cardId) || "");
}

/** 这张牌算不算「关键牌」：解场 / 群解 / 直伤 / 保命 / 资源，五类之一即可。 */
function isKeyCard(cardId, cardIdIndex, cardTextIndex) {
  const text = textOf(cardId, cardTextIndex);
  if (!text) return false;
  const meta = metaOf(cardId, cardIdIndex);
  const tagged = tagCard({ cardId, cost: meta.cost, type: "", text });
  return tagged.tags.some((tag) => KEY_TAGS.has(tag));
}

/**
 * 我方已打出的牌：增量状态机。
 *
 * 只认 HAND → PLAY / SECRET 这一条迁移（与 parser 的 `card:played` 同口径）：
 * HAND → GRAVEYARD 是弃牌 / 爆牌，不是打出；DECK → PLAY 是拉出来的，也不是「从手里打」。
 */
function createCardLedger() {
  return {
    /** entityId -> { zone, cardId }：上一帧的落点，用来算迁移。 */
    _prev: new Map(),
    /** cardId -> { cardId, name, count, isCreated, turn } */
    _played: new Map(),
    _lastTurn: 0,
    _active: false,

    reset() {
      this._prev = new Map();
      this._played = new Map();
      this._lastTurn = 0;
      this._active = false;
      return this.snapshot();
    },

    _record(cardId, entity, turn) {
      const cur =
        this._played.get(cardId) || {
          cardId,
          name: "",
          count: 0,
          isCreated: Boolean(entity && entity.isCreated),
          turn: turn || 0,
        };
      cur.count += 1;
      if (!cur.name && entity && entity.entityName) cur.name = String(entity.entityName);
      this._played.set(cardId, cur);
    },

    /**
     * 喂一帧实体表。`active=false`（选牌前 / 已结束）直接清空，下一局从头算。
     * 返回 `{ myPlayed, myPlayedTotal }`，异常一律吞掉——台账绝不能拖垮 100ms 推送。
     */
    sync({ entities, localId = null, turn = 0, active = true } = {}) {
      if (!active || !entities || typeof entities.values !== "function" || localId == null) {
        return this.reset();
      }
      const t = Number(turn) || 0;
      // 回溯：回合数倒退说明这段历史会被重放，先清空再重算。
      if (this._active && t > 0 && this._lastTurn > 0 && t < this._lastTurn) {
        this.reset();
      }
      this._active = true;
      if (t > 0) this._lastTurn = t;

      const next = new Map();
      for (const e of entities.values()) {
        if (!e || NON_CARD_TYPES.has(e.cardType)) continue;
        if (e.id == null) continue;
        const cardId = String(e.cardId || "").trim();
        const zone = String(e.zone || "");
        next.set(e.id, { zone, cardId });

        const prev = this._prev.get(e.id);
        if (!prev) continue;
        // 复用实体 ID 覆写牌面 = 回溯换了一张牌，当作新实体，不结算这次迁移。
        if (prev.cardId !== cardId) continue;
        if (prev.zone === zone) continue;
        if (e.controller !== localId) continue;
        if (prev.zone !== "HAND") continue;
        if (zone !== "PLAY" && zone !== "SECRET") continue;
        if (!cardId) continue;
        if (e.isCoinCard || isCoinCardId(cardId)) continue;
        this._record(cardId, e, t);
      }
      this._prev = next;
      return this.snapshot();
    },

    snapshot() {
      const myPlayed = [];
      let total = 0;
      for (const item of this._played.values()) {
        myPlayed.push({ ...item });
        total += item.count;
      }
      return { myPlayed, myPlayedTotal: total };
    },
  };
}

/** 空台账的固定形状：渲染层 / 教练都能直接读，不用判空。 */
function emptyLedgerLines() {
  return { deck: "", played: "", text: "" };
}

/**
 * 牌库行：有完整牌库就报「剩 N 张 + 关键牌优先的明细」，没有就降级成「已知牌」。
 * 一张明细都拿不到时给「剩 N 张（明细缺失）」，绝不假装知道。
 */
function buildDeckLine({ mode = "deck", playerCards = [], deckTotal = 0, cardIdIndex = null, cardTextIndex = null } = {}) {
  const list = Array.isArray(playerCards) ? playerCards : [];

  if (mode === "seen") {
    const known = list.filter((c) => c && Number(c.inDeckCount) > 0 && c.cardId);
    if (!known.length) return "";
    const names = known
      .slice(0, MAX_DECK_NAMES)
      .map((c) => `${clipName(c.name || metaOf(c.cardId, cardIdIndex).name)}x${Number(c.inDeckCount)}`)
      .join(" ");
    return clipLine(`【已知牌】${names}（无完整牌库，只记已见）`);
  }

  const remain = list.filter((c) => c && Number(c.remaining) > 0 && c.cardId);
  const sumRemain = remain.reduce((acc, c) => acc + (Number(c.remaining) || 0), 0);
  const total = Number(deckTotal) > 0 ? Number(deckTotal) : sumRemain;
  // 一条信息都没有（既没明细也没张数）：说不清是「空库」还是「没数据」，干脆不说。
  if (!total && !list.length) return "";
  if (total <= 0) return "【牌库】已空";
  if (!remain.length) return `【牌库】剩${total}张（明细缺失）`;

  // 关键牌先算一遍再排序：comparator 里现算会把 tagCard 跑成 O(n log n) 次，
  // 这条路径每 100ms 就过一次，能省则省。
  const keyIds = new Set(
    remain.filter((c) => isKeyCard(c.cardId, cardIdIndex, cardTextIndex)).map((c) => c.cardId)
  );
  const sorted = [...remain].sort((a, b) => {
    const ka = keyIds.has(a.cardId) ? 0 : 1;
    const kb = keyIds.has(b.cardId) ? 0 : 1;
    if (ka !== kb) return ka - kb;
    return (Number(a.numericCost) || 999) - (Number(b.numericCost) || 999);
  });
  const shown = sorted.slice(0, MAX_DECK_NAMES);
  const rest = sorted.length - shown.length;
  const body = shown
    .map((c) => `${clipName(c.name || metaOf(c.cardId, cardIdIndex).name)}x${Number(c.remaining)}`)
    .join(" ");
  return clipLine(`【牌库】剩${total}：${body}${rest > 0 ? ` …另${rest}种` : ""}`);
}

/** 已交牌里挑关键牌：衍生牌不算（发现出来的解牌不消耗牌库里的那一张）。 */
function pickKeyNames(items, cardIdIndex, cardTextIndex) {
  const list = Array.isArray(items) ? items : [];
  const picked = [];
  for (const item of list) {
    if (!item || item.isCreated) continue;
    const cardId = String(item.cardId || "").trim();
    if (!cardId || isCoinCardId(cardId)) continue;
    if (!isKeyCard(cardId, cardIdIndex, cardTextIndex)) continue;
    const meta = metaOf(cardId, cardIdIndex);
    picked.push({
      name: clipName(item.name || meta.name),
      count: Math.max(1, Number(item.count) || 1),
      cost: Number.isFinite(Number(item.numericCost)) ? Number(item.numericCost) : meta.numericCost,
    });
  }
  // 大牌优先：对手交了几张高费群解，比交了几张 1 费小解更影响后续判断。
  picked.sort((a, b) => b.cost - a.cost || b.count - a.count || a.name.localeCompare(b.name, "zh-Hans-CN"));
  return picked
    .slice(0, MAX_PLAYED_NAMES)
    .map((x) => `${x.name}x${x.count}`)
    .join(" ");
}

/**
 * 已交牌行：`【已交】我 寒冰箭x2 火球x1｜敌 横扫x2 奉献x1`。
 * 两侧都没有关键牌、或没有文本索引（认不出关键牌）时整行省略。
 */
function buildPlayedLine({ myPlayed = [], oppPlayed = [], cardIdIndex = null, cardTextIndex = null } = {}) {
  if (!cardTextIndex || typeof cardTextIndex.get !== "function") return "";
  const mine = pickKeyNames(myPlayed, cardIdIndex, cardTextIndex);
  const theirs = pickKeyNames(oppPlayed, cardIdIndex, cardTextIndex);
  if (!mine && !theirs) return "";
  const parts = [];
  if (mine) parts.push(`我 ${mine}`);
  if (theirs) parts.push(`敌 ${theirs}`);
  return clipLine(`【已交】${parts.join("｜")}`);
}

/**
 * 一次算齐两行。`text` 是拼好的注入串（空串 = 一个字都不加）。
 * 任何异常都退回空串：台账是加分项，绝不能拖垮 Prompt。
 */
function buildLedgerLines(args = {}) {
  try {
    const deck = buildDeckLine(args);
    const played = buildPlayedLine(args);
    return { deck, played, text: [deck, played].filter(Boolean).join("\n") };
  } catch {
    return emptyLedgerLines();
  }
}

module.exports = {
  MAX_DECK_NAMES,
  MAX_PLAYED_NAMES,
  MAX_LINE_CHARS,
  KEY_TAGS,
  createCardLedger,
  emptyLedgerLines,
  isKeyCard,
  buildDeckLine,
  buildPlayedLine,
  buildLedgerLines,
};
