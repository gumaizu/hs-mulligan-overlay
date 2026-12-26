"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const REQUIRED_KEYS = ["LogLevel", "FilePrinting", "Verbose", "FileSizeLimit"];

const DEFAULT_SECTION_ENTRIES = [
  ["LogLevel", "1"],
  ["FilePrinting", "true"],
  ["ConsolePrinting", "false"],
  ["ScreenPrinting", "false"],
  ["Verbose", "true"],
  ["FileSizeLimit", "0"],
];

const MANAGED_SECTIONS = ["Power", "Decks", "Arena"];

function getDefaultLogConfigPath() {
  const localAppData =
    process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  return path.join(localAppData, "Blizzard", "Hearthstone", "log.config");
}

function parseIniSections(content) {
  const lines = String(content || "").split(/\r?\n/);
  const sections = [];
  let current = { name: null, lines: [] };
  sections.push(current);

  for (const line of lines) {
    const m = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (m) {
      current = { name: m[1].trim(), lines: [] };
      sections.push(current);
    } else {
      current.lines.push(line);
    }
  }
  return sections;
}

function extractSectionMap(section) {
  const map = new Map();
  if (!section) return map;
  for (const line of section.lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith(";")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim();
    if (key) map.set(key.toLowerCase(), { key, value: val });
  }
  return map;
}

function inspectSection(sections, sectionName) {
  const target = sectionName.toLowerCase();
  const sec = sections
    ? sections.find((s) => s.name && s.name.toLowerCase() === target)
    : null;
  if (!sec) {
    return {
      hasSection: false,
      configured: false,
      fullyConfigured: false,
      logLevel: null,
      filePrinting: false,
      verbose: false,
      fileSizeLimit: null,
      fileSizeLimitUnlimited: false,
      missingKeys: [...REQUIRED_KEYS],
    };
  }

  const kv = extractSectionMap(sec);
  const levelNum = kv.has("loglevel") ? Number(kv.get("loglevel").value) : NaN;
  const filePrinting =
    kv.has("fileprinting") && kv.get("fileprinting").value.toLowerCase() === "true";
  const verbose =
    kv.has("verbose") && kv.get("verbose").value.toLowerCase() === "true";
  const limitRaw = kv.has("filesizelimit") ? kv.get("filesizelimit").value.trim() : "";
  const limitNum = limitRaw !== "" ? Number(limitRaw) : NaN;
  const fileSizeLimit = Number.isFinite(limitNum) ? limitNum : null;
  const fileSizeLimitUnlimited = fileSizeLimit === 0;

  const missingKeys = [];
  if (!Number.isFinite(levelNum) || levelNum < 1) missingKeys.push("LogLevel");
  if (!filePrinting) missingKeys.push("FilePrinting");
  if (!verbose) missingKeys.push("Verbose");
  if (!fileSizeLimitUnlimited) missingKeys.push("FileSizeLimit");

  return {
    hasSection: true,
    configured: Number.isFinite(levelNum) && levelNum >= 1 && filePrinting,
    fullyConfigured: missingKeys.length === 0,
    logLevel: Number.isFinite(levelNum) ? levelNum : null,
    filePrinting,
    verbose,
    fileSizeLimit,
    fileSizeLimitUnlimited,
    missingKeys,
  };
}

function mergeSection(sections, sectionName, defaultEntries) {
  const target = sectionName.toLowerCase();
  let sec = sections.find((s) => s.name && s.name.toLowerCase() === target);

  if (!sec) {
    sec = {
      name: sectionName,
      lines: defaultEntries.map(([k, v]) => `${k}=${v}`),
    };
    sections.push(sec);
    return;
  }

  const desired = new Map(
    defaultEntries.map(([k, v]) => [k.toLowerCase(), [k, v]])
  );
  const seen = new Set();
  const updatedLines = [];

  for (const line of sec.lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith(";")) {
      updatedLines.push(line);
      continue;
    }
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) {
      updatedLines.push(line);
      continue;
    }
    const rawKey = line.slice(0, eqIdx).trim();
    const lowerKey = rawKey.toLowerCase();
    if (desired.has(lowerKey)) {
      if (seen.has(lowerKey)) continue;
      const [canonicalKey, targetVal] = desired.get(lowerKey);
      seen.add(lowerKey);
      if (lowerKey === "loglevel") {
        const curLevel = Number(line.slice(eqIdx + 1).trim());
        const finalLevel = Number.isFinite(curLevel) && curLevel >= 1 ? curLevel : 1;
        updatedLines.push(`${canonicalKey}=${finalLevel}`);
      } else {
        updatedLines.push(`${canonicalKey}=${targetVal}`);
      }
    } else {
      updatedLines.push(line);
    }
  }

  let tailBlanks = 0;
  while (
    updatedLines.length > 0 &&
    updatedLines[updatedLines.length - 1].trim() === ""
  ) {
    updatedLines.pop();
    tailBlanks += 1;
  }
  for (const [lowerKey, [canonicalKey, targetVal]] of desired.entries()) {
    if (!seen.has(lowerKey)) {
      updatedLines.push(`${canonicalKey}=${targetVal}`);
    }
  }
  for (let i = 0; i < tailBlanks; i++) updatedLines.push("");
  sec.lines = updatedLines;
}

/**
 * Inspect Hearthstone's log.config for required [Power] and [Decks] settings.
 */
function inspectLogConfig(configPath = getDefaultLogConfigPath()) {
  const resolved = path.resolve(configPath);
  const exists = fs.existsSync(resolved);
  const sections = exists ? parseIniSections(fs.readFileSync(resolved, "utf8")) : null;

  const power = inspectSection(sections, "Power");
  const decks = inspectSection(sections, "Decks");
  const arena = inspectSection(sections, "Arena");

  const missingKeys = [
    ...power.missingKeys.map((k) => `[Power].${k}`),
    ...decks.missingKeys.map((k) => `[Decks].${k}`),
  ];

  return {
    exists,
    path: resolved,
    configured: power.configured && decks.configured,
    fullyConfigured: power.fullyConfigured && decks.fullyConfigured,
    arenaConfigured: arena.configured,
    hasPowerSection: power.hasSection,
    powerConfigured: power.configured,
    logLevel: power.logLevel,
    filePrinting: power.filePrinting,
    verbose: power.verbose,
    fileSizeLimit: power.fileSizeLimit,
    fileSizeLimitUnlimited: power.fileSizeLimitUnlimited,
    powerMissingKeys: power.missingKeys,
    hasDecksSection: decks.hasSection,
    decksConfigured: decks.configured,
    decksLogLevel: decks.logLevel,
    decksFilePrinting: decks.filePrinting,
    decksVerbose: decks.verbose,
    decksFileSizeLimit: decks.fileSizeLimit,
    decksFileSizeLimitUnlimited: decks.fileSizeLimitUnlimited,
    decksMissingKeys: decks.missingKeys,
    missingKeys,
  };
}

/**
 * Merge-write [Power] and [Decks] sections into log.config after backing up and preserving other sections.
 */
function ensurePowerLogConfig(configPath = getDefaultLogConfigPath()) {
  const resolved = path.resolve(configPath);
  const dir = path.dirname(resolved);
  fs.mkdirSync(dir, { recursive: true });

  let backupPath = null;
  let content = "";
  if (fs.existsSync(resolved)) {
    content = fs.readFileSync(resolved, "utf8");
    backupPath = `${resolved}.bak`;
    fs.copyFileSync(resolved, backupPath);
  }

  const sections = parseIniSections(content);
  for (const sectionName of MANAGED_SECTIONS) {
    mergeSection(sections, sectionName, DEFAULT_SECTION_ENTRIES);
  }

  const outChunks = [];
  for (const sec of sections) {
    if (sec.name === null) {
      const nonEmpty = sec.lines.some((l) => l.trim() !== "");
      if (nonEmpty) {
        outChunks.push(sec.lines.join("\r\n"));
      }
      continue;
    }
    const body = [...sec.lines];
    while (body.length > 0 && body[body.length - 1].trim() === "") {
      body.pop();
    }
    outChunks.push(`[${sec.name}]\r\n${body.join("\r\n")}`);
  }

  const finalContent = outChunks.join("\r\n\r\n") + "\r\n";
  fs.writeFileSync(resolved, finalContent, "utf8");

  return {
    ok: true,
    path: resolved,
    backupPath,
    status: inspectLogConfig(resolved),
  };
}

module.exports = {
  inspectLogConfig,
  ensurePowerLogConfig,
};
