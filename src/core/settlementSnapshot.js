"use strict";

const {
  MATCH_MODE_ARENA, MATCH_MODE_STANDARD, MATCH_MODE_UNKNOWN,
  parseExplicitMode, normalizeMatchMode, modeToNullableArena, resolveEffectiveMatchMode,
} = require("./matchMode");

/**
 * 严格深度隔离冻结：
 *   - 原语直接透传（非有限数归一化为 0）
 *   - Date → 不可变 ISO 字符串
 *   - Array / Set / Map / 纯 Object 递归新建副本并逐层 Object.freeze
 *   - 循环引用（含 Array/Object/Map/Set 自环及交叉环）立即抛 TypeError
 *   - 非循环 DAG 重复引用安全复用已冻结副本
 *   - Buffer / TypedArray / ArrayBuffer / 函数 / Symbol / 类实例在 strict 模式下抛 TypeError
 */
function deepIsolateFrozen(value, { strict = true } = {}, seen = new WeakMap(), visiting = new WeakSet()) {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === "string" || t === "boolean") return value;
  if (t === "number") return Number.isFinite(value) ? value : 0;
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : "";
  }
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
    if (strict) throw new TypeError("Snapshot rejects binary buffer reference");
    return undefined;
  }

  const isPlainObj =
    t === "object" &&
    !Array.isArray(value) &&
    !(value instanceof Set) &&
    !(value instanceof Map) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
  const isContainer = Array.isArray(value) || value instanceof Set || value instanceof Map || isPlainObj;

  if (!isContainer) {
    if (strict) throw new TypeError(`Snapshot rejects unsupported type: ${t}`);
    return undefined;
  }
  if (visiting.has(value)) {
    throw new TypeError("Snapshot rejects circular reference");
  }
  if (seen.has(value)) return seen.get(value);

  visiting.add(value);
  try {
    let out;
    if (Array.isArray(value)) {
      out = value.map((item) => deepIsolateFrozen(item, { strict }, seen, visiting));
    } else if (value instanceof Set) {
      out = Array.from(value, (item) => deepIsolateFrozen(item, { strict }, seen, visiting));
    } else if (value instanceof Map) {
      out = Object.create(null);
      for (const [k, v] of value.entries()) {
        if (typeof k !== "string") {
          if (strict) throw new TypeError("Snapshot Map key must be string");
          continue;
        }
        out[k] = deepIsolateFrozen(v, { strict }, seen, visiting);
      }
    } else {
      out = {};
      for (const k of Object.keys(value)) {
        out[k] = deepIsolateFrozen(value[k], { strict }, seen, visiting);
      }
    }
    Object.freeze(out);
    seen.set(value, out);
    return out;
  } finally {
    visiting.delete(value);
  }
}

function normSettlementResult(r) {
  const s = String(r || "").toLowerCase();
  if (s === "win" || s === "loss" || s === "tie") return s;
  if (s === "concede" || s === "conceded") return "loss";
  return "unknown";
}

/**
 * 单点构建并深度冻结结算快照（白名单标量 + 数组，绝不透传原始可变引用）。
 */
function buildSettlementSnapshot({
  identityState = null,
  pendingSettlement = null,
  payload = null,
  state = null,
  mulliganFields = null,
  oppArchetype = "",
  oppSlug = "unknown",
  mySlug = "unknown",
} = {}) {
  const matchId = Number(pendingSettlement?.matchId ?? identityState?.matchId) || 0;
  const gameSeq = Number(pendingSettlement?.gameSeq ?? identityState?.gameSeq ?? state?.gameSeq) || 0;

  let matchMode;
  if (pendingSettlement && parseExplicitMode(pendingSettlement.matchMode)) {
    matchMode = normalizeMatchMode(pendingSettlement.matchMode);
  } else if (
    identityState &&
    (identityState.lifecycle === "active" ||
      identityState.lifecycle === "leaving_pending_complete" ||
      identityState.lifecycle === "settled")
  ) {
    matchMode = normalizeMatchMode(identityState.matchMode);
  } else {
    matchMode = resolveEffectiveMatchMode(state);
  }

  // 兼容无 sceneSync 的历史纯单测：无场景源且显式有标准卡组时保持历史口径；
  // 只要挂载了 sceneSync（真实运行态），unknown 严格隔离，绝不降级为 standard。
  if (
    matchMode === MATCH_MODE_UNKNOWN &&
    !(state && state.sceneSync) &&
    state &&
    state.isArenaMatch !== true &&
    (state.selectedDeckFull || state.autoMatch || state.lastOppArchetype || oppArchetype)
  ) {
    matchMode = MATCH_MODE_STANDARD;
  }

  const isArena = modeToNullableArena(matchMode);
  const result = normSettlementResult(payload && payload.result);
  const turns = Math.max(0, Number(payload && payload.turns) || 0);
  const durationSec = Math.max(0, Number(payload && payload.durationSec) || 0);
  const gameEndTs = Number(payload && payload.gameEndTs) || Date.now();
  const friendlyClassZh = String((payload && payload.friendlyClassZh) || "");
  const oppClassZh = String((payload && payload.oppClassZh) || "");
  const isCoin = payload && payload.isCoin != null ? Boolean(payload.isCoin) : null;
  const gameSeed = payload && payload.gameSeed != null ? String(payload.gameSeed) : "";

  const rawFp = String((payload && payload.fingerprint) || "").trim();
  const fingerprint =
    rawFp ||
    (matchId > 0 && gameSeq > 0
      ? `fallback:${matchId}:${gameSeq}:${result}:${turns}:${gameEndTs}`
      : "");

  let myDeckName;
  let finalMySlug;
  let finalOppArchetype;
  let finalOppSlug;
  if (matchMode === MATCH_MODE_ARENA) {
    myDeckName = "地下竞技场";
    finalMySlug = "arena";
    finalOppArchetype = "";
    finalOppSlug = "unknown";
  } else if (matchMode === MATCH_MODE_STANDARD) {
    const frozenDeckName = String(
      pendingSettlement?.myDeckName ||
        (state && state.selectedDeckFull && (state.selectedDeckFull["卡组原型"] || state.selectedDeckFull["卡组名称"])) ||
        (state && state.autoMatch && (state.autoMatch.userDeckName || state.autoMatch.archetype)) ||
        ""
    );
    const frozenOppArch = String(
      pendingSettlement && Object.prototype.hasOwnProperty.call(pendingSettlement, "oppArchetype")
        ? pendingSettlement.oppArchetype
        : oppArchetype || (state && state.lastOppArchetype) || ""
    );
    const frozenMySlug = String(pendingSettlement?.mySlug || mySlug || "unknown");
    const frozenOppSlug = String(
      pendingSettlement && Object.prototype.hasOwnProperty.call(pendingSettlement, "oppSlug")
        ? pendingSettlement.oppSlug
        : oppSlug || (state && state.lastOppRadarSlug) || "unknown"
    );
    myDeckName = frozenDeckName || (friendlyClassZh ? `未知${friendlyClassZh}` : "未知卡组");
    finalMySlug = frozenMySlug || "unknown";
    finalOppArchetype = frozenOppArch;
    finalOppSlug = frozenOppSlug || "unknown";
  } else {
    myDeckName = friendlyClassZh ? `未知${friendlyClassZh}` : "未知卡组";
    finalMySlug = "unknown";
    finalOppArchetype = "";
    finalOppSlug = "unknown";
  }

  const mf = mulliganFields && typeof mulliganFields === "object" ? mulliganFields : {};
  const cleanMulliganFields = {
    ...(Array.isArray(mf.openingKept) ? { openingKept: mf.openingKept.map((x) => String(x || "")) } : {}),
    ...(Array.isArray(mf.openingMulliganed)
      ? { openingMulliganed: mf.openingMulliganed.map((x) => String(x || "")) }
      : {}),
    ...(Array.isArray(mf.drawnCards) ? { drawnCards: mf.drawnCards.map((x) => String(x || "")) } : {}),
  };

  const settlementId = { matchId, gameSeq, fingerprint };

  return deepIsolateFrozen(
    {
      matchId,
      gameSeq,
      matchMode,
      isArena,
      fingerprint,
      settlementId,
      result,
      turns,
      durationSec,
      gameEndTs,
      isCoin,
      gameSeed,
      friendlyClassZh,
      oppClassZh,
      myDeckName,
      mySlug: finalMySlug,
      oppArchetype: finalOppArchetype,
      oppSlug: finalOppSlug,
      mulliganFields: cleanMulliganFields,
    },
    { strict: true }
  );
}

module.exports = { deepIsolateFrozen, buildSettlementSnapshot };
