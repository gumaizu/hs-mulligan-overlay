"use strict";

/**
 * 「悬浮窗 → 网页」实战反哺导出脚本：
 *   - 读取本机 Power.log 胜局 + 本地缓存 meta-feed-cache.json；
 *   - 复用 metaFeedClient 归因原型并聚合 avgPlayTurn 与同回合高频 combos；
 *   - 可选 `--with-guide` 调用云端大模型批量提炼大白话战术要点（含黑话闸门）；
 *   - 默认写入本仓 data/combat-insights.json，可通过 `--out` 显式指定目标路径。
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { MetaFeedClient } = require("../src/core/metaFeedClient");
const { collectLogFiles } = require("../src/core/replayAuditScan");
const { locateLogsDir } = require("../src/core/logLocator");
const { buildCardIdIndexFromLocal, loadCardTextIndex } = require("../src/core/cardTextIndex");
const { loadEnvFile } = require("../src/core/envLocal");
const {
  resolveProviderConfig,
  buildGeminiRequest,
  extractGeminiContent,
  redactSecret,
} = require("../src/core/coachProvider");
const {
  MAX_OUTPUT_BYTES,
  buildCardNameIndex,
  extractWinningGamesFromLog,
  aggregateCombatInsights,
  generateDeckGuideDetailed,
  buildCombatInsightsPayload,
} = require("../src/core/combatInsights");

const DEFAULT_OUT_PATH = path.join(__dirname, "..", "data", "combat-insights.json");
const DEFAULT_META_CACHE = path.join(
  process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"),
  "hs-mulligan-overlay",
  "meta-feed-cache.json"
);

function parseArgs(argv = process.argv) {
  const args = argv.slice(2);
  let outPath = DEFAULT_OUT_PATH;
  let metaCache = DEFAULT_META_CACHE;
  let withGuide = false;
  let guideLimit = 12;
  let maxFiles = 24;
  const logTargets = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--with-guide") {
      withGuide = true;
    } else if (a === "--out" && args[i + 1]) {
      outPath = path.resolve(args[++i]);
    } else if (a === "--meta-cache" && args[i + 1]) {
      metaCache = path.resolve(args[++i]);
    } else if (a === "--guide-limit" && args[i + 1]) {
      guideLimit = Math.max(1, Number(args[++i]) || 12);
    } else if (a === "--max-files" && args[i + 1]) {
      maxFiles = Math.max(1, Number(args[++i]) || 24);
    } else if (!a.startsWith("-")) {
      logTargets.push(a);
    }
  }
  return { outPath, metaCache, withGuide, guideLimit, maxFiles, logTargets };
}

function defaultLogTargets() {
  const targets = [];
  try {
    const loc = locateLogsDir();
    if (loc && loc.logsDir) targets.push(loc.logsDir);
  } catch {
    // 探测失败继续兜底
  }
  const home = process.env.USERPROFILE || process.env.HOME || "";
  if (home) targets.push(path.join(home, "Documents", "Hearthstone", "Logs"));
  return targets;
}

function createCloudRequester({ env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 12000 } = {}) {
  loadEnvFile(path.join(__dirname, "..", ".env.local"), { env });
  const cfg = resolveProviderConfig(env);
  if (!cfg.configured || typeof fetchImpl !== "function") {
    return null;
  }
  return async (prompt) => {
    const req = buildGeminiRequest({ prompt, model: cfg.model, apiKey: cfg.apiKey });
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetchImpl(req.url, {
        method: "POST",
        headers: req.headers,
        body: JSON.stringify(req.body),
        signal: controller ? controller.signal : undefined,
      });
      if (!res || !res.ok) throw new Error(`HTTP ${(res && res.status) || 0}`);
      const json = await res.json();
      return extractGeminiContent(json);
    } catch (err) {
      throw new Error(redactSecret((err && err.message) || "request failed", cfg.apiKey));
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}

async function exportCombatInsights({
  outPath = DEFAULT_OUT_PATH,
  metaCache = DEFAULT_META_CACHE,
  withGuide = false,
  guideLimit = 12,
  maxFiles = 24,
  logTargets = [],
  metaFeed = null,
  cardIdIndex = null,
  cardTextIndex = null,
  requestText = null,
  readFile = null,
  fetchImpl = globalThis.fetch,
  env = process.env,
  logger = console.log,
} = {}) {
  let feed = metaFeed;
  if (!feed) {
    const client = new MetaFeedClient({ cacheFile: metaCache });
    client.hydrateFromCache();
    feed = client.feed;
  }

  let index = cardIdIndex;
  if (!index) {
    try {
      index = buildCardIdIndexFromLocal();
    } catch {
      index = null;
    }
  }

  const targets = logTargets.length ? logTargets : defaultLogTargets();
  const files = collectLogFiles(targets, { maxFiles });
  const read = typeof readFile === "function" ? readFile : (f) => fs.readFileSync(f, "utf8");

  const winningGames = [];
  for (const f of files) {
    try {
      const text = read(f);
      winningGames.push(...extractWinningGamesFromLog(text, { cardIdIndex: index }));
    } catch {
      // 单文件坏掉跳过
    }
  }

  const insights = feed ? aggregateCombatInsights(winningGames, feed) : {};
  const guides = {};
  const rankedDecks =
    feed && Array.isArray(feed.decks)
      ? [...feed.decks].sort((a, b) => (b.games || 0) - (a.games || 0))
      : [];
  const deckOrder = rankedDecks.map((d) => d.slug).filter(Boolean);
  let guideStats = null;
  const log = typeof logger === "function" ? logger : () => {};

  if (withGuide && rankedDecks.length) {
    const requester = typeof requestText === "function" ? requestText : createCloudRequester({ env, fetchImpl });
    if (requester) {
      let textIndex = cardTextIndex;
      if (!textIndex) {
        try {
          textIndex = loadCardTextIndex();
        } catch {
          textIndex = null;
        }
      }
      const cardCatalog = buildCardNameIndex({ cardIdIndex: index, cardTextIndex: textIndex });
      const topDecks = rankedDecks.slice(0, guideLimit);
      guideStats = {
        total: topDecks.length,
        pass: 0,
        partial: 0,
        skip: 0,
        skipReasons: {},
        details: [],
      };
      for (const deck of topDecks) {
        const res = await generateDeckGuideDetailed(deck, insights[deck.slug] || null, {
          requestText: requester,
          cardCatalog,
        });
        const label = `${deck.name || deck.slug}(${deck.slug})`;
        if (res.status === "pass") {
          guides[deck.slug] = res.guide;
          guideStats.pass += 1;
          log(`[export-insights] PASS ${label} | 保留:${res.keptFields.join(",")}`);
        } else if (res.status === "partial") {
          guides[deck.slug] = res.guide;
          guideStats.partial += 1;
          log(
            `[export-insights] PARTIAL(${res.keptFields.join(",")}) ${label} | 剔除:${res.droppedFields.join(",")} (${res.reasonCode}: ${res.reason})`
          );
        } else {
          const code = res.reasonCode || "llm-error";
          guideStats.skip += 1;
          guideStats.skipReasons[code] = (guideStats.skipReasons[code] || 0) + 1;
          log(`[export-insights] SKIP(${code}) ${label} | ${res.reason || "未知原因"}`);
        }
        guideStats.details.push({
          slug: deck.slug,
          status: res.status,
          reasonCode: res.reasonCode || null,
          keptFields: res.keptFields || [],
          droppedFields: res.droppedFields || [],
        });
      }
      const distText =
        Object.entries(guideStats.skipReasons)
          .map(([k, v]) => `${k}=${v}`)
          .join(" ") || "无";
      log(
        `[export-insights] 提炼汇总: 过审 ${guideStats.pass + guideStats.partial}/${guideStats.total}（PASS ${guideStats.pass} / PARTIAL ${guideStats.partial} / SKIP ${guideStats.skip}）| 跳过原因分布: ${distText}`
      );
    } else {
      console.warn("[export-insights] 未配置可用的云端密钥，跳过 --with-guide 提炼，继续纯离线导出。");
    }
  }

  const payload = buildCombatInsightsPayload({ insights, guides, deckOrder });
  const pretty = JSON.stringify(payload, null, 2);
  const serialized =
    Buffer.byteLength(pretty, "utf8") <= MAX_OUTPUT_BYTES ? pretty : JSON.stringify(payload);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, serialized, "utf8");

  return {
    outPath,
    bytes: Buffer.byteLength(serialized, "utf8"),
    fileCount: files.length,
    winningGames: winningGames.length,
    deckCount: Object.keys(payload.insights).length,
    guideCount: Object.keys(guides).length,
    guideStats,
    payload,
  };
}

async function main() {
  const opts = parseArgs(process.argv);
  const res = await exportCombatInsights(opts);
  console.log(
    `[export-insights] 导出完成: ${res.outPath} (${res.bytes} B) | 扫描 ${res.fileCount} 份日志 | 胜局 ${res.winningGames} 场 | 原型 ${res.deckCount} 套 | 要点 ${res.guideCount} 套`
  );
}

if (require.main === module) {
  main().catch((err) => {
    console.error("[export-insights] FAIL:", err && err.message ? err.message : err);
    process.exit(1);
  });
}

module.exports = {
  DEFAULT_OUT_PATH,
  DEFAULT_META_CACHE,
  parseArgs,
  exportCombatInsights,
};
