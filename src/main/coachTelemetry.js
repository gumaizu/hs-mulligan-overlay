"use strict";

/**
 * 极轻量实战诊断日志（本地 JSONL，仅记录关键节点耗时 / 成功率 / 校验拦截原因）。
 *
 * 约束：
 *   - 绝不读取 `.env.local`，绝不记录任何 API 密钥或完整 Prompt；
 *   - 单文件超 `maxBytes`（默认 2MB）自动轮转到 `.1`（轮转失败则截断）；
 *   - 任何读写异常静默吞掉，绝不阻塞主流程。
 */

const fs = require("fs");
const path = require("path");
const { getGbdtStats } = require("../core/winRateGbdt");

const TELEMETRY_FILENAME = "coach-telemetry.jsonl";
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

function sanitizeText(text, maxChars = 120) {
  const cleaned = String(text == null ? "" : text)
    .replace(/AIza[A-Za-z0-9_-]{10,}/g, "[REDACTED]")
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/sk-[A-Za-z0-9_-]{10,}/g, "[REDACTED]")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return cleaned.length <= maxChars ? cleaned : `${cleaned.slice(0, Math.max(1, maxChars - 1))}…`;
}

function cleanList(items, limit = 6, itemMaxChars = 48) {
  if (!Array.isArray(items)) return [];
  return items
    .slice(0, limit)
    .map((item) => sanitizeText(item, itemMaxChars))
    .filter(Boolean);
}

function msValue(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
}

/** D96：Token 用量字段。取不到（本地通道 / 老响应）一律写 0，字段恒在，行形状不漂移。 */
function usageFields(usage) {
  const u = usage && typeof usage === "object" ? usage : {};
  return { inTok: msValue(u.inTok), outTok: msValue(u.outTok) };
}

function createCoachTelemetry({
  userDataDir = "",
  filePath = "",
  maxBytes = DEFAULT_MAX_BYTES,
  fsImpl = fs,
} = {}) {
  const resolvedPath =
    filePath || (userDataDir ? path.join(userDataDir, TELEMETRY_FILENAME) : "");
  const limitBytes = Number(maxBytes) > 0 ? Number(maxBytes) : DEFAULT_MAX_BYTES;

  function rotateIfNeeded() {
    if (!resolvedPath) return;
    let size = 0;
    try {
      size = fsImpl.statSync(resolvedPath).size || 0;
    } catch {
      return;
    }
    if (size < limitBytes) return;
    const backupPath = `${resolvedPath}.1`;
    try {
      if (typeof fsImpl.unlinkSync === "function") {
        try {
          fsImpl.unlinkSync(backupPath);
        } catch {
          // 备份不存在时忽略
        }
      }
      if (typeof fsImpl.renameSync === "function") {
        fsImpl.renameSync(resolvedPath, backupPath);
        return;
      }
    } catch {
      // 轮转失败回退到截断
    }
    try {
      fsImpl.writeFileSync(resolvedPath, "", "utf8");
    } catch {
      // 静默吞掉
    }
  }

  function write(type, fields) {
    if (!resolvedPath) return false;
    try {
      fsImpl.mkdirSync(path.dirname(resolvedPath), { recursive: true });
      rotateIfNeeded();
      const line = `${JSON.stringify({ ts: new Date().toISOString(), type, ...fields })}\n`;
      fsImpl.appendFileSync(resolvedPath, line, "utf8");
      return true;
    } catch {
      return false;
    }
  }

  return {
    filePath: resolvedPath,
    logMulligan({ ok = false, latencyMs = 0, anchor = "", triggers = [], reason = "", usage = null } = {}) {
      return write("mulligan", {
        ok: Boolean(ok),
        latencyMs: msValue(latencyMs),
        anchor: sanitizeText(anchor, 80),
        triggers: cleanList(triggers),
        reason: sanitizeText(reason, 60),
        ...usageFields(usage),
      });
    },
    logLookahead({
      triggered = false,
      ok = false,
      turn = 0,
      refreshedAnchor = false,
      refreshedNextTurn = false,
      refreshedTriggers = false,
      reason = "",
      latencyMs = 0,
      usage = null,
    } = {}) {
      return write("lookahead", {
        triggered: Boolean(triggered),
        ok: Boolean(ok),
        turn: Number(turn) || 0,
        refreshedAnchor: Boolean(refreshedAnchor),
        refreshedNextTurn: Boolean(refreshedNextTurn),
        refreshedTriggers: Boolean(refreshedTriggers),
        reason: sanitizeText(reason, 60),
        latencyMs: msValue(latencyMs),
        ...usageFields(usage),
      });
    },
    logDiscover({
      ok = false,
      engine = "",
      status = "",
      error = "",
      fellBack = false,
      latencyMs = 0,
      candidateCount = 0,
      pick = 0,
      localPick = 0,
      cloudPick = 0,
      localCardId = "",
      cloudCardId = "",
      candidates = [],
      localMs = 0,
      localSituation = "",
      agreed = null,
      usage = null,
    } = {}) {
      return write("discover", {
        ok: Boolean(ok),
        engine: sanitizeText(engine, 20),
        status: sanitizeText(status, 40),
        error: sanitizeText(error, 120),
        fellBack: Boolean(fellBack),
        latencyMs: msValue(latencyMs),
        candidateCount: Math.max(0, Math.floor(Number(candidateCount) || 0)),
        pick: Math.max(0, Math.floor(Number(pick) || 0)),
        localPick: Math.max(0, Math.floor(Number(localPick) || 0)),
        cloudPick: Math.max(0, Math.floor(Number(cloudPick) || 0)),
        localCardId: sanitizeText(localCardId, 32),
        cloudCardId: sanitizeText(cloudCardId, 32),
        candidates: cleanList(candidates, 4, 32),
        localMs: msValue(localMs),
        localSituation: sanitizeText(localSituation, 20),
        agreed: agreed == null ? null : Boolean(agreed),
        ...usageFields(usage),
      });
    },
    logFreePlan({
      turn = 0,
      triggers = [],
      firstValid = false,
      firstError = "",
      retried = false,
      retryError = "",
      fallbackToD83 = false,
      fallbackReason = "",
      agreed = null,
      verdict = "",
      localSig = "",
      cloudSig = "",
      latencyMs = 0,
      think = "",
      usage = null,
    } = {}) {
      return write("free_plan", {
        turn: Number(turn) || 0,
        triggers: cleanList(triggers),
        think: sanitizeText(think, 40),
        firstValid: Boolean(firstValid),
        firstError: sanitizeText(firstError, 120),
        retried: Boolean(retried),
        retryError: sanitizeText(retryError, 120),
        fallbackToD83: Boolean(fallbackToD83),
        fallbackReason: sanitizeText(fallbackReason, 60),
        agreed: agreed == null ? null : Boolean(agreed),
        verdict: sanitizeText(verdict, 16),
        localSig: sanitizeText(localSig, 80),
        cloudSig: sanitizeText(cloudSig, 80),
        latencyMs: msValue(latencyMs),
        ...usageFields(usage),
      });
    },
    logCoach({
      mode = "judge",
      turn = 0,
      ok = false,
      engine = "",
      status = "",
      pick = "",
      agreed = null,
      localSig = "",
      cloudSig = "",
      fallbackReason = "",
      latencyMs = 0,
      usage = null,
    } = {}) {
      const gbdt = getGbdtStats();
      return write("coach", {
        mode: sanitizeText(mode, 16),
        turn: Number(turn) || 0,
        ok: Boolean(ok),
        engine: sanitizeText(engine, 20),
        status: sanitizeText(status, 40),
        pick: sanitizeText(pick, 8),
        agreed: agreed == null ? null : Boolean(agreed),
        localSig: sanitizeText(localSig, 80),
        cloudSig: sanitizeText(cloudSig, 80),
        ...(fallbackReason ? { fallbackReason: sanitizeText(fallbackReason, 60) } : {}),
        ...(gbdt.calls > 0 ? { gbdtCalls: gbdt.calls, gbdtLast: gbdt.lastWinRate } : {}),
        ...(gbdt.best != null && gbdt.hold != null
          ? { gbdtBest: gbdt.best, gbdtHold: gbdt.hold, gbdtDelta: Number((gbdt.best - gbdt.hold).toFixed(4)) }
          : {}),
        latencyMs: msValue(latencyMs),
        ...usageFields(usage),
      });
    },
    logBlunderEnd({
      result = "",
      turns = 0,
      buf = 0,
      mySlug = "",
      oppSlug = "",
      status = "",
    } = {}) {
      return write("blunder_end", {
        result: sanitizeText(result, 20),
        turns: Number(turns) || 0,
        buf: Number(buf) || 0,
        mySlug: sanitizeText(mySlug, 48),
        oppSlug: sanitizeText(oppSlug, 48),
        status: sanitizeText(status, 60),
      });
    },
  };
}

module.exports = {
  TELEMETRY_FILENAME,
  usageFields,
  createCoachTelemetry,
};
