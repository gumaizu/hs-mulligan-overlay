"use strict";

/**
 * 实战与全量压测体检 CLI：
 *   1. 本机真实 Power.log 历史复盘（Parser / Snapshot / Discover / TurnSimulator）
 *   2. 73 套主流构筑 × 11 职业全量扫雷（scripts/audit/deckSweep.js）
 *   3. 5 组合成高压局面实测（scripts/audit/syntheticScenarios.js）
 *
 * 用法：
 *   node scripts/audit-real-logs.js [--logs <目录>] [--no-cloud] [--json]
 * 红线：绝不打印 GEMINI_API_KEY；报错统一走 redactSecret 脱敏；零改动 .env.local 与 src/。
 */
const fs = require("fs");
const path = require("path");
const { normalizeCardId, isCoinCardId } = require("../src/core/constants");
const { loadEnvFile } = require("../src/core/envLocal");
const { resolveProviderConfig } = require("../src/core/coachProvider");
const { readLocalPayload } = require("../src/core/localDataSource");
const {
  loadCardTextIndex,
  buildCardIdIndexFromLocal,
  resolveAllCardsFile,
  resolvePreviewCardsFile,
} = require("../src/core/cardTextIndex");
const { stripCardText } = require("../src/core/coachContext");
const { locateLogsDir } = require("../src/core/logLocator");
const { collectLogFiles } = require("../src/core/replayAuditScan");
const { auditPowerLog } = require("../src/core/replayAuditor");
const { PowerLogParser } = require("../src/core/powerParser");
const { buildBoardSnapshot } = require("../src/core/boardSnapshot");
const { evaluateBoard } = require("../src/core/tacticalEngine");
const { simulateFromTactical } = require("../src/core/turnSimulator");
const { isPointlessCoinLine } = require("../src/core/tempoDiscipline");
const { enrichDiscoverCandidates, buildDiscoverPrompt } = require("../src/core/discoverCoach");
const { FREE_PLAN_TIMEOUT_MS } = require("../src/core/freePlan");
const { auditDecksSweep } = require("./audit/deckSweep");
const { auditSyntheticScenarios } = require("./audit/syntheticScenarios");

const num = (v, d = 0) => (v == null || v === "" || !Number.isFinite(Number(v)) ? d : Number(v));

function parseArgs(argv) {
  const args = argv.slice(2);
  const json = args.includes("--json");
  const noCloud = args.includes("--no-cloud");
  const logsIdx = args.indexOf("--logs");
  const logsDir = logsIdx >= 0 && args[logsIdx + 1] ? args[logsIdx + 1] : "";
  return { json, noCloud, logsDir };
}

function loadRawCardMaps() {
  const rawTextById = new Map();
  const dbfIdToCardId = new Map();
  for (const filePath of [resolveAllCardsFile(), resolvePreviewCardsFile()]) {
    if (!filePath) continue;
    try {
      const rows = JSON.parse(fs.readFileSync(filePath, "utf8"));
      if (!Array.isArray(rows)) continue;
      for (const c of rows) {
        if (!c || !c.id) continue;
        const key = normalizeCardId(c.id);
        if (!key) continue;
        if (Number.isFinite(Number(c.dbfId)) && Number(c.dbfId) > 0 && !dbfIdToCardId.has(Number(c.dbfId))) {
          dbfIdToCardId.set(Number(c.dbfId), String(c.id).trim());
        }
        if (!rawTextById.has(key)) {
          const full = stripCardText(String(c.text || c.collectionText || "").split("@")[0], 9999);
          if (full) rawTextById.set(key, full);
        }
      }
    } catch {
      // ignore corrupted optional preview file
    }
  }
  return { rawTextById, dbfIdToCardId };
}

function manaOfPlayer(parser, controller) {
  const pl = parser && parser.players && parser.players.get ? parser.players.get(controller) : null;
  if (!pl) return null;
  const res = num(pl.resources);
  const used = num(pl.resourcesUsed);
  const temp = num(pl.tempResources);
  const overload = num(pl.overloadLocked);
  return {
    availableMana: Math.max(0, res + temp - used - overload),
    resources: res,
    resourcesUsed: used,
    tempResources: temp,
    overloadLocked: overload,
  };
}

function auditHistoricalLogs({ logsDir, cardIdIndex, cardTextIndex, decks }) {
  const targetDir = logsDir || (locateLogsDir().logsDir || "");
  const allLogs = targetDir ? collectLogFiles([targetDir], { maxFiles: 200 }) : [];
  const powerFiles = allLogs.filter((f) => /power\.log$/i.test(f));
  const out = {
    logsDir: targetDir,
    fileCount: powerFiles.length,
    games: 0,
    turns: 0,
    missedLethal: 0,
    orderIssues: 0,
    lineDivergences: 0,
    discovers: 0,
    oppDiscoverLeaks: 0,
    darkGiftHits: 0,
    discoverQuestionCosts: 0,
    turnSnapshotsChecked: 0,
    handQuestionCosts: 0,
    zeroCostAnomalies: 0,
    pointlessCoinSims: 0,
    questTurnsObserved: 0,
    fileDetails: [],
  };

  for (const filePath of powerFiles) {
    const text = fs.readFileSync(filePath, "utf8");
    const audit = auditPowerLog(text, { gameCount: 1, cardIdIndex });
    out.games += num(audit.gameCount);
    out.turns += num(audit.turnCount);
    out.missedLethal += num(audit.issueCounts && audit.issueCounts.missed_lethal);
    out.orderIssues += num(audit.issueCounts && audit.issueCounts.order_issue);
    out.lineDivergences += num(audit.issueCounts && audit.issueCounts.line_divergence);

    const parser = new PowerLogParser();
    let local = null;
    let playedThisLine = null;
    const auditedTurnNums = new Set();
    let fDiscovers = 0;

    parser.on("card:played", (e) => {
      if (!playedThisLine) playedThisLine = e;
      if (local == null && e.controller != null) local = e.controller;
    });
    parser.on("choice:start", (ev) => {
      fDiscovers += 1;
      out.discovers += 1;
      const cards = (ev && ev.cards) || [];
      const allHidden = cards.length > 0 && cards.every((c) => !c.cardId);
      if ((ev && ev.state && ev.state.isMyTurn === false) || allHidden) out.oppDiscoverLeaks += 1;
      const snap = buildBoardSnapshot(parser.getBoardState(), { cardIdIndex });
      const enriched = enrichDiscoverCandidates(cards, {
        cardIdIndex,
        entities: parser.entities,
        deck: decks[0] || null,
        cardTextIndex,
      });
      for (const c of enriched) {
        if (c.cost === "?" && c.cardId && !isCoinCardId(c.cardId)) out.discoverQuestionCosts += 1;
        if (c.bonuses && c.bonuses.length) out.darkGiftHits += 1;
      }
      const prompt = buildDiscoverPrompt({
        boardSnapshot: snap,
        candidates: enriched,
        source: ev ? ev.source : null,
        cardTextIndex,
      });
      if (!prompt || prompt.length > 2400) out.discoverQuestionCosts += 1;
    });

    for (const line of text.split(/\r?\n/)) {
      let prevRaw = null;
      try {
        const st = parser.getBoardState();
        if (st && st.active) prevRaw = JSON.parse(JSON.stringify(st));
      } catch {
        prevRaw = null;
      }
      const ctrl = local != null ? local : (parser.localPlayerId != null ? parser.localPlayerId : 1);
      const prevMana = manaOfPlayer(parser, ctrl);
      playedThisLine = null;
      try {
        parser.feedLine(line);
      } catch {
        continue;
      }
      if (playedThisLine && prevRaw && (local == null || playedThisLine.controller === local)) {
        const t = num(prevRaw.turn);
        if (t > 0 && !auditedTurnNums.has(t)) {
          auditedTurnNums.add(t);
          if (prevMana) Object.assign(prevRaw, prevMana);
          const snap = buildBoardSnapshot(prevRaw, { cardIdIndex });
          out.turnSnapshotsChecked += 1;
          if (snap.me && Array.isArray(snap.me.activeQuestDetails) && snap.me.activeQuestDetails.length) {
            out.questTurnsObserved += 1;
          }
          const rawHand = prevRaw.friendlyHand || [];
          for (let i = 0; i < (snap.me.hand || []).length; i++) {
            const sc = snap.me.hand[i];
            const rc = rawHand[i];
            if (sc && sc.cardId && sc.cost == null) out.handQuestionCosts += 1;
            if (rc && rc.cost === 0 && sc && sc.cost !== 0) out.zeroCostAnomalies += 1;
          }
          const tac = evaluateBoard(prevRaw, { cardIdIndex });
          const sim = simulateFromTactical(snap, tac, { cardIdIndex, cardTextIndex });
          if (
            sim &&
            sim.bestLine &&
            isPointlessCoinLine(sim.bestLine.plays, num(snap.mana && snap.mana.avail), {
              cardTextIndex,
              boardSnapshot: snap,
            })
          ) {
            out.pointlessCoinSims += 1;
          }
        }
      }
    }
    out.fileDetails.push({
      file: path.basename(filePath),
      turns: num(audit.turnCount),
      discovers: fDiscovers,
      issues: audit.issueCounts,
    });
  }
  return out;
}

function formatMarkdownReport(report) {
  const { logs, sweep, synthetic, meta } = report;
  const lines = [
    "# 炉石传说悬浮窗全量自动化体检报告",
    `- 生成时间：${meta.timestamp} | Gemini 通道：${meta.provider} (${meta.configured ? `configured=${meta.model}` : "offline"})`,
    "",
    "## 一、本机历史 Power.log 回放体检",
    `- 日志目录：\`${logs.logsDir || "未找到"}\` | 扫描文件：${logs.fileCount} 个 | 对局：${logs.games} 局 | 回合：${logs.turns} 回合`,
    `- 复盘指标：漏斩杀=${logs.missedLethal} | 顺序问题=${logs.orderIssues} | 路线分歧=${logs.lineDivergences}`,
    `- 发现事件：${logs.discovers} 次 | 对手发现泄漏=${logs.oppDiscoverLeaks} | 黑暗之赐附魔命中=${logs.darkGiftHits} | 发现 ?费=${logs.discoverQuestionCosts}`,
    `- 回合快照核验：${logs.turnSnapshotsChecked} 帧 | 手牌 ?费=${logs.handQuestionCosts} | 0费回退异常=${logs.zeroCostAnomalies} | 无意义交币=${logs.pointlessCoinSims} | 任务激活帧=${logs.questTurnsObserved}`,
    "",
    "## 二、73 套主流构筑 × 11 职业全量扫雷",
    `- 覆盖范围：卡组 ${sweep.deckCount} 套（解码成功 ${sweep.decodedOk}/${sweep.deckCount}，卡组自匹配 ${sweep.selfMatchOk}/${sweep.deckCount}），去重单卡 ${sweep.uniqueCardCount} 张`,
    `- 费用与文本检查：?费=${sweep.questionCostCount} | 静态0费误判=${sweep.zeroCostMismatchCount} | 动态0费回退=${sweep.dynamicZeroFallbackCount} | 缺原文=${sweep.missingTextCount} | 短截断(<95字)=${sweep.shortTruncatedCount} | 超100字截断=${sweep.over100ClippedCount}`,
    `- 留牌与多职业切换：校验 ${sweep.mulliganChecks} 次（73×11×2） | 已知牌无数据=${sweep.mulliganUnknownCards} | 费用显示'-'=${sweep.mulliganCostDash} | 胜率不一致=${sweep.winrateMismatchCount} | 多对阵胜率未切换卡组=${sweep.staticWinrateDecks.length}`,
  ];
  if (sweep.questionCostSamples.length) {
    lines.push(`- ?费样本：${sweep.questionCostSamples.join("、")}`);
  }
  if (sweep.clipSamples.length) {
    lines.push(
      `- 超100字截断示例（${sweep.over100ClippedCount}张中抽样）：${sweep.clipSamples.map((s) => `${s.name}(${s.id}:${s.rawLen}->${s.indexedLen})`).join("、")}`
    );
  }
  lines.push("", "## 三、5 组合成高压局面实测（turnSimulator + Gemini + PlanValidator）");
  for (const r of synthetic) {
    const pStatus =
      !r.promptChecks.hasQuestionCost && r.promptChecks.withinBudget && !r.promptChecks.missingExpectedTerms.length
        ? `OK(${r.promptChecks.len}字)`
        : `WARN(len=${r.promptChecks.len},q=${r.promptChecks.hasQuestionCost},miss=${r.promptChecks.missingExpectedTerms.join(",")})`;
    const slowTag = r.cloud.overProdTimeout ? `[超过生产${FREE_PLAN_TIMEOUT_MS / 1000}s超时]` : "";
    const cStatus = !r.cloud.enabled
      ? "SKIP(--no-cloud或未配置)"
      : r.cloud.finalValid
        ? `PASS(${r.cloud.latencyMs}ms${r.cloud.retried ? ",重试后过" : ",首轮过"})${slowTag} -> [${r.cloud.steps.join(" -> ")}] (${r.cloud.reason})`
        : `FAIL(${r.cloud.latencyMs}ms)${slowTag}: ${r.cloud.error}`;
    lines.push(`- **${r.name}**：sim=${r.simMs}ms [${r.simPlays.join(" -> ")}]${r.simPointlessCoin ? " [WARN:sim含多余币]" : ""} | Prompt=${pStatus} | Cloud=${cStatus}`);
  }
  return lines.join("\n");
}

async function main() {
  const { json, noCloud, logsDir } = parseArgs(process.argv);
  loadEnvFile(path.resolve(__dirname, "..", ".env.local"));
  const providerCfg = resolveProviderConfig(process.env);
  const local = readLocalPayload();
  if (!local || !local.payload || !Array.isArray(local.payload["卡组列表"])) {
    throw new Error("无法读取本地 mulligan_data.js");
  }
  const decks = local.payload["卡组列表"];
  const textIdx = loadCardTextIndex();
  const cardTextIndex = textIdx.map;
  const cardIdIndex = buildCardIdIndexFromLocal();
  const { rawTextById, dbfIdToCardId } = loadRawCardMaps();

  const logs = auditHistoricalLogs({ logsDir, cardIdIndex, cardTextIndex, decks });
  const sweep = auditDecksSweep({ decks, cardIdIndex, cardTextIndex, rawTextById, dbfIdToCardId });
  const synthetic = await auditSyntheticScenarios({ cardIdIndex, cardTextIndex, providerCfg, noCloud });

  const report = {
    meta: {
      timestamp: new Date().toISOString(),
      provider: providerCfg.provider,
      configured: providerCfg.configured,
      model: providerCfg.model,
    },
    logs,
    sweep,
    synthetic,
  };
  if (json) console.log(JSON.stringify(report, null, 2));
  else console.log(formatMarkdownReport(report));
}

if (require.main === module) {
  main().catch((err) => {
    console.error("[audit-real-logs] error:", err && err.message ? err.message : err);
    process.exitCode = 1;
  });
}

module.exports = { main, auditHistoricalLogs, auditDecksSweep, auditSyntheticScenarios };
