"use strict";

const fs = require("fs");
const { parseMulliganDataJs, compareTimestamps, resolveLocalPayload } = require("./localDataSource");

function parseMulliganIndexJs(jsText) {
  return parseMulliganDataJs(jsText);
}

/** 安全提取 `window.FIRESTONE_ARCH["<en>"] = [...];` 中的 JSON 数组（无 eval）。 */
function parseArchShardJs(jsText, archEn) {
  const text = String(jsText || "");
  const marker = `window.FIRESTONE_ARCH[${JSON.stringify(String(archEn || ""))}]`;
  let assignIdx = text.indexOf(marker);
  if (assignIdx === -1) {
    const m = text.match(/window\.FIRESTONE_ARCH\[[^\]]+\]\s*=/);
    if (!m) throw new Error(`Invalid mulligan_arch_${archEn}.js: missing FIRESTONE_ARCH assignment`);
    assignIdx = m.index;
  }
  const eqIdx = text.indexOf("=", assignIdx);
  const startBracket = text.indexOf("[", eqIdx);
  if (startBracket === -1) throw new Error(`Invalid mulligan_arch_${archEn}.js: missing opening bracket`);

  const nextMetaIdx = text.indexOf("window.FIRESTONE_ARCH_META", startBracket);
  const searchEnd = nextMetaIdx !== -1 ? nextMetaIdx : text.length;
  const endBracket = text.lastIndexOf("]", searchEnd);
  if (endBracket <= startBracket) throw new Error(`Invalid mulligan_arch_${archEn}.js: missing closing bracket`);
  return JSON.parse(text.slice(startBracket, endBracket + 1));
}

function toDbfEntry(dbfId, cardId, row) {
  return {
    dbfId,
    cardId,
    name: String(row[1] || cardId),
    cost: row[2] === "-" || row[2] == null ? "-" : Number(row[2]),
    type: String(row[3] || ""),
    isDamage: Boolean(row[5]),
    isQuest: row[4] === -1,
  };
}

function buildCardIdIndex(rawDbfMap) {
  const byCardId = new Map();
  if (!rawDbfMap || typeof rawDbfMap !== "object") return byCardId;
  for (const [dbfKey, row] of Object.entries(rawDbfMap)) {
    if (!Array.isArray(row) || !row[0]) continue;
    const cardId = String(row[0]).trim();
    if (!cardId) continue;
    const num = Number(dbfKey);
    const entry = toDbfEntry(Number.isFinite(num) ? num : null, cardId, row);
    const existing = byCardId.get(cardId);
    if (!existing || (!existing.name && entry.name)) byCardId.set(cardId, entry);
  }
  return byCardId;
}

function buildDbfIdIndex(rawDbfMap) {
  const byDbfId = new Map();
  if (!rawDbfMap || typeof rawDbfMap !== "object") return byDbfId;
  for (const [dbfKey, row] of Object.entries(rawDbfMap)) {
    const dbfId = Number(dbfKey);
    if (!Number.isFinite(dbfId) || dbfId <= 0 || !Array.isArray(row) || !row[0]) continue;
    const cardId = String(row[0]).trim();
    if (!cardId) continue;
    byDbfId.set(dbfId, toDbfEntry(dbfId, cardId, row));
  }
  return byDbfId;
}

async function readLocalCandidateAsync(localSourceDirs) {
  if (!localSourceDirs) return null;
  const found = resolveLocalPayload(localSourceDirs);
  if (!found) return null;
  try {
    const [st, text] = await Promise.all([
      fs.promises.stat(found.filePath),
      fs.promises.readFile(found.filePath, "utf8"),
    ]);
    const payload = parseMulliganDataJs(text);
    const decks = payload && typeof payload === "object" && Array.isArray(payload["卡组列表"])
      ? payload["卡组列表"]
      : null;
    if (!decks) return null;
    return {
      payload,
      filePath: found.filePath,
      dir: found.dir,
      mtimeMs: st.mtimeMs,
      size: st.size,
      signature: `${st.mtimeMs}:${st.size}`,
      dataUpdatedAt: payload["数据更新时间"] || null,
      syncedAt: payload["自动同步时间"] || null,
      deckCount: decks.length,
    };
  } catch {
    return null;
  }
}

function diagnoseLocalSourceError(localSourceDirs, local) {
  if (!localSourceDirs || local) return null;
  return resolveLocalPayload(localSourceDirs) ? "local_payload_invalid" : "local_payload_not_found";
}

function selectIndexCandidate(local, remote) {
  if (local && remote && compareTimestamps(local.dataUpdatedAt, remote.payload["数据更新时间"]) >= 0) {
    return { chosen: local, source: "local" };
  }
  if (local && !remote) return { chosen: local, source: "local" };
  return {
    chosen: { payload: remote.payload, fromCache: remote.fromCache },
    source: remote.fromCache ? "cache" : "remote",
  };
}

function mergeIndexDecks(incoming, oldByCode, fromCache) {
  const list = Array.isArray(incoming) ? incoming : [];
  const decks = [];
  const decksByCode = new Map();
  const loadedShards = [];
  for (const d of list) {
    const code = String(d["卡组代码"] || "");
    const prev = oldByCode ? oldByCode.get(code) : null;
    const item = !fromCache && prev && prev["先后手留牌"] ? Object.assign({}, prev, d) : { ...d };
    decks.push(item);
    if (code) decksByCode.set(code, item);
    const archEn = String(item["卡组原型英文"] || "").trim();
    if (archEn && item["先后手留牌"]) loadedShards.push(archEn);
  }
  return { decks, decksByCode, loadedShards };
}

module.exports = {
  parseMulliganIndexJs,
  parseArchShardJs,
  buildCardIdIndex,
  buildDbfIdIndex,
  readLocalCandidateAsync,
  diagnoseLocalSourceError,
  selectIndexCandidate,
  mergeIndexDecks,
};
