"use strict";

const fs = require("fs");
const path = require("path");

/**
 * Local sibling-repo data source.
 *
 * The scraper repo (`hearthstone-firestone-scraper`) writes the whole mulligan
 * dataset to `deploy/output/mulligan_data.js` as a single
 * `window.FIRESTONE_MULLIGAN_DATA = {...};` assignment. That payload is a superset
 * of what the deployed site serves as `mulligan_index.js` + `mulligan_arch_*.js`:
 * every deck entry already carries `先后手留牌` detail, so a local hit removes the
 * need for any shard request.
 *
 * Read-only by design: nothing here ever writes to the sibling repo.
 * Pure Node/JS, no Electron imports (see AGENTS.md §2).
 */

const PAYLOAD_FILENAME = "mulligan_data.js";
const VAR_MARKER = "window.FIRESTONE_MULLIGAN_DATA";

/**
 * Parse `window.<X> = {...};` without eval/new Function.
 * Brace matching is depth-aware and string-aware so JSON content containing
 * braces (card text, deck names) cannot terminate the scan early.
 *
 * Shared by every `window.*` payload (mulligan data / card texts) so the scan
 * rules only exist once.
 */
function parseWindowAssignment(jsText, marker) {
  const text = String(jsText || "");
  const label = String(marker || "").replace(/^window\./, "");
  const markerIdx = text.indexOf(marker);
  if (markerIdx === -1) {
    throw new Error(`missing ${label} assignment`);
  }
  const startBrace = text.indexOf("{", markerIdx);
  if (startBrace === -1) {
    throw new Error("missing opening brace");
  }

  let depth = 0;
  let inString = false;
  let escaped = false;
  let endBrace = -1;

  for (let i = startBrace; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        endBrace = i;
        break;
      }
    }
  }

  if (endBrace === -1) {
    throw new Error("unbalanced braces");
  }

  return JSON.parse(text.slice(startBrace, endBrace + 1));
}

/**
 * Parse `window.FIRESTONE_MULLIGAN_DATA = {...};` without eval/new Function.
 */
function parseMulliganDataJs(jsText) {
  try {
    return parseWindowAssignment(jsText, VAR_MARKER);
  } catch (err) {
    throw new Error(`Invalid mulligan_data.js: ${err && err.message ? err.message : "parse failed"}`);
  }
}


/** Default probe list, in priority order. `__dirname` is `<repo>/src/core`. */
function defaultCandidateDirs() {
  const repoRoot = path.resolve(__dirname, "..", "..");
  const scratchRoot = path.resolve(repoRoot, "..");
  return [
    // Sibling repo checked out next to this one (the normal layout).
    path.join(scratchRoot, "hearthstone-firestone-scraper", "deploy", "output"),
    // Explicit deploy output, in case the repo is cloned elsewhere.
    path.join(scratchRoot, "hearthstone-firestone-scraper", "output"),
  ];
}

/**
 * Resolve the directory that actually holds the payload.
 * Returns `{ dir, filePath }` or null. Never throws.
 */
function resolveLocalPayload(candidateDirs) {
  const dirs = Array.isArray(candidateDirs) && candidateDirs.length
    ? candidateDirs
    : defaultCandidateDirs();

  for (const raw of dirs) {
    if (!raw) continue;
    try {
      const dir = path.resolve(String(raw));
      // A caller may point either at `deploy/output` or at `deploy`.
      const candidates = [
        path.join(dir, PAYLOAD_FILENAME),
        path.join(dir, "output", PAYLOAD_FILENAME),
      ];
      for (const filePath of candidates) {
        if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
          return { dir, filePath };
        }
      }
    } catch {
      // Ignore unreadable candidate, keep probing
    }
  }
  return null;
}

/**
 * Cheap change detection: mtime + size only, no file read.
 * Used by the watcher so a 1.6MB payload is never re-parsed without a real change.
 */
function statLocalPayload(candidateDirs) {
  const found = resolveLocalPayload(candidateDirs);
  if (!found) return null;
  try {
    const st = fs.statSync(found.filePath);
    return {
      filePath: found.filePath,
      dir: found.dir,
      mtimeMs: st.mtimeMs,
      size: st.size,
      signature: `${st.mtimeMs}:${st.size}`,
    };
  } catch {
    return null;
  }
}

/**
 * Read + parse the local payload.
 * Returns `{ payload, filePath, dir, mtimeMs, size, signature, dataUpdatedAt, syncedAt, deckCount }`
 * or null when unavailable / malformed. Never throws: a broken local file must
 * degrade to "use the remote source", not break startup.
 */
function readLocalPayload(candidateDirs) {
  const found = resolveLocalPayload(candidateDirs);
  if (!found) return null;

  try {
    const st = fs.statSync(found.filePath);
    const text = fs.readFileSync(found.filePath, "utf8");
    const payload = parseMulliganDataJs(text);
    if (!payload || typeof payload !== "object") return null;
    const decks = Array.isArray(payload["卡组列表"]) ? payload["卡组列表"] : null;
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

/**
 * Compare two ISO-ish timestamps. Returns >0 when `a` is newer, <0 when older,
 * 0 when equal or unparseable (unparseable loses to a parseable value).
 */
function compareTimestamps(a, b) {
  const ta = a ? Date.parse(String(a)) : NaN;
  const tb = b ? Date.parse(String(b)) : NaN;
  const va = Number.isFinite(ta);
  const vb = Number.isFinite(tb);
  if (va && vb) return ta - tb;
  if (va && !vb) return 1;
  if (!va && vb) return -1;
  return 0;
}

module.exports = {
  parseWindowAssignment,
  parseMulliganDataJs,
  defaultCandidateDirs,
  resolveLocalPayload,
  statLocalPayload,
  readLocalPayload,
  compareTimestamps,
};
