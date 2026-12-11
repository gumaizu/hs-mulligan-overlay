"use strict";

/**
 * D66：Power.log 离线批量复盘（纯 Node，零 Electron / 零网络 / 零窗口）。
 *
 * 复用现有解析管线：PowerLogParser.feedLine 产出 card:played 事件与 getBoardState() 的 raw board；
 * 以 TURN tag 变化切回合、以首个 card:played 的 controller 认我方；回合初抓 raw board，
 * 回合末收集玩家实际动作序列。逐回合调用本地三件套（tacticalEngine / combatSolver /
 * turnSimulator）比对，抓三类高价值复盘点：
 *   missed_lethal  本地判可斩但玩家回合末对手未死
 *   order_issue    手牌未满却后过牌 / 先打伤害法术后拍法强
 *   line_divergence turnSimulator 最优首步 ≠ 玩家实打首张牌
 * 只产出结构化汇总 + 中文错题本，不改运行中的教练、不发请求。
 */
const { PowerLogParser } = require("./powerParser");
const { evaluateBoard } = require("./tacticalEngine");
const { detectLethal } = require("./combatSolver");
const { buildBoardSnapshot } = require("./boardSnapshot");
const { simulateFromTactical } = require("./turnSimulator");
const { DIRECT_DAMAGE_BY_NAME } = require("./lethalSolver");
const { SPELL_POWER_BY_NAME } = require("./lethalActions");

const MAX_ISSUES = 20;
const ISSUE_TYPES = ["missed_lethal", "order_issue", "line_divergence"];

function num(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function effHp(hero) {
  if (!hero) return 30;
  return Math.max(0, num(hero.health, 30) - num(hero.damage));
}

/** 深拷贝 raw board（feed 过程中会继续变，必须快照）。 */
function cloneRaw(raw) {
  if (!raw) return null;
  return JSON.parse(JSON.stringify(raw));
}

/** 我方 controller：优先显式 localPlayerId，否则取第一条 card:played 的 controller。 */
function resolveLocalController(parser, plays) {
  const p = parser && typeof parser.getBoardState === "function" ? parser.getBoardState() : null;
  if (p && p.localPlayerId != null) return p.localPlayerId;
  return plays.length ? plays[0].controller : null;
}

/**
 * 从玩家实体直接算「出牌前可用法力」。
 * getBoardState().availableMana 在 localId 推断失败时恒为 0，不可用；
 * 但 parser.players 里 resources/resourcesUsed 是准的（D68）。
 */
function manaOfPlayer(parser, controller) {
  const pl = parser && typeof parser.players === "object" && parser.players.get
    ? parser.players.get(controller)
    : null;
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

/** 把真实法力覆盖进回合初快照（getBoardState 的 availableMana 可能失真）。 */
function applyManaToRaw(raw, mana) {
  if (!raw || !mana) return raw;
  raw.availableMana = mana.availableMana;
  raw.resources = mana.resources;
  raw.resourcesUsed = mana.resourcesUsed;
  raw.tempResources = mana.tempResources;
  raw.overloadLocked = mana.overloadLocked;
  return raw;
}

/**
 * 从 Power.log 文本提取逐回合记录（D68：快照时机修正）。
 * 每条记录：{ turn, rawBoard, plays:[{cardId,name,cost,turn}], oppEffHpAtStart }
 *
 * 关键：不再在 TURN 上升沿定死快照（那会抓到法力未刷新/未抽牌的残帧）。
 * 改为逐行 feed，在 feedLine **之前**记 prevRaw（含未离手的手牌）+ 玩家出牌前法力；
 * 当本行触发 card:played 且是该回合首张我方牌时，用 prevRaw 作回合初快照——
 * 此时法力已刷新、回合初抽牌已结算、首牌尚未扣费离手，正是引擎要评估的局面。
 * 纯空过 / 只走脸的回合没有 card:played，兜底用 TURN 变化后法力刷新后的最新快照。
 */
function extractTurns(logText) {
  if (typeof logText !== "string" || !logText.trim()) return [];
  const parser = new PowerLogParser();
  const allPlays = [];
  // 本行 feed 期间是否触发了出牌（事件回调同步置位），以及触发时的 controller。
  let playedThisLine = null;
  parser.on("card:played", (e) => {
    const p = {
      cardId: String(e.cardId || ""),
      name: String(e.name || ""),
      cost: num(e.cost, null),
      turn: num(e.turn),
      controller: e.controller,
    };
    allPlays.push(p);
    if (!playedThisLine) playedThisLine = p;
  });

  const lines = logText.split(/\r?\n/);
  const turns = new Map();
  const fallbackByTurn = new Map(); // turn -> 法力刷新后的兜底快照
  let local = null;
  for (const line of lines) {
    // feed 前的快照：手牌未离手、首牌费用未扣，且法力已由前面行刷新完毕。
    let prevRaw = null;
    let prevMana = null;
    try {
      const st = parser.getBoardState();
      if (st && st.active) prevRaw = cloneRaw(st);
    } catch {
      /* ignore */
    }
    const ctrl = local != null ? local : (parser.localPlayerId != null ? parser.localPlayerId : 1);
    prevMana = manaOfPlayer(parser, ctrl);

    playedThisLine = null;
    try {
      parser.feedLine(line);
    } catch {
      continue; // 损坏行安全跳过
    }
    if (!local && playedThisLine && playedThisLine.controller != null) local = playedThisLine.controller;

    let st;
    try {
      st = parser.getBoardState();
    } catch {
      continue;
    }
    if (!st || !st.active) continue;
    const t = num(st.turn);
    if (t <= 0) continue;

    const opp = st.opponentHero;
    const oppEffHp = opp ? Math.max(0, effHp(opp) + num(opp.armor)) : null;

    // 兜底快照：本回合内法力刷新后的最新帧（供纯空过回合用）。
    const manaNow = manaOfPlayer(parser, local != null ? local : ctrl);
    fallbackByTurn.set(t, {
      turn: t,
      rawBoard: applyManaToRaw(cloneRaw(st), manaNow),
      plays: [],
      oppEffHpAtStart: oppEffHp,
    });

    // 首张我方出牌：用 feed 前快照定死回合初（法力刷新+抽牌后、首牌未扣）。
    if (playedThisLine && (local == null || playedThisLine.controller === local) && !turns.has(t) && prevRaw) {
      turns.set(t, {
        turn: t,
        rawBoard: applyManaToRaw(prevRaw, prevMana),
        plays: [],
        oppEffHpAtStart: oppEffHp,
      });
    }
  }

  // 纯空过 / 只走脸回合：没有首张出牌，用兜底快照。
  for (const [t, rec] of fallbackByTurn) {
    if (!turns.has(t)) turns.set(t, rec);
  }
  for (const play of allPlays) {
    if (local != null && play.controller != null && play.controller !== local) continue;
    const rec = turns.get(play.turn);
    if (rec) rec.plays.push(play);
  }
  return Array.from(turns.values())
    .filter((r) => r.rawBoard && r.plays.length > 0)
    .sort((a, b) => a.turn - b.turn);
}

/** 玩家顺序是否可优化：未满手却后过牌 / 先打伤害法术后拍法强。 */
function detectOrderIssue(plays) {
  const names = plays.map((p) => String(p.name || p.cardId || ""));
  const findIdx = (set) => names.findIndex((n) => set.has(n));
  const draw = findIdx(new Set(["奥术智慧", "愤怒", "滋养", "远古雕文"]));
  const spellPowerIdx = findIdx(new Set(Object.keys(SPELL_POWER_BY_NAME)));
  const damageIdx = names.findIndex((n) => {
    const s = DIRECT_DAMAGE_BY_NAME[n];
    return Boolean(s && s.type === "spell");
  });
  if (draw > 0 && plays.length > 1) {
    return `手牌未满却先打${names[0]}再过牌（${names[draw]}），应先找牌再花费用`;
  }
  if (spellPowerIdx >= 0 && damageIdx >= 0 && damageIdx < spellPowerIdx) {
    return `先打伤害法术（${names[damageIdx]}）再拍法强（${names[spellPowerIdx]}），伤害少算了`;
  }
  return "";
}

/**
 * 分析单个我方回合，返回问题数组（可能为空）。
 * @param {object} turn { rawBoard, plays, oppEffHpAtStart, oppEffHpAtEnd }
 * @param {object} opts { cardIdIndex, tactical }
 */
function analyzeTurn(turn, opts = {}) {
  const issues = [];
  if (!turn || !turn.rawBoard || !Array.isArray(turn.plays)) return issues;
  const raw = turn.rawBoard;
  const plays = turn.plays;
  const cardIdIndex = opts.cardIdIndex || null;

  // 三件套之一：战术真值（含斩杀判定）
  let tac = opts.tactical;
  if (!tac) {
    try {
      tac = evaluateBoard(raw, { cardIdIndex });
    } catch {
      tac = null;
    }
  }

  // ① 漏斩杀：本地判可斩，玩家回合末对手未死
  let lethal = null;
  try {
    lethal = detectLethal(raw, { tactical: tac, cardIdIndex });
  } catch {
    lethal = { isLethal: false };
  }
  const endHp = turn.oppEffHpAtEnd != null ? num(turn.oppEffHpAtEnd) : num(opts.oppEffHpAtEnd);
  if (lethal && lethal.isLethal && !(endHp <= 0)) {
    issues.push({
      type: "missed_lethal",
      turn: turn.turn,
      detail: `本回合可斩（${lethal.summary || "本地判定"}），但回合末对手仍有 ${endHp} 血`,
    });
  }

  // ② 顺序可优化
  const orderText = detectOrderIssue(plays);
  if (orderText) {
    issues.push({ type: "order_issue", turn: turn.turn, detail: orderText });
  }

  // ③ 路线分歧：turnSimulator 最优首步 ≠ 玩家实打首张牌
  if (lethal && !lethal.isLethal && plays.length) {
    let sim = null;
    try {
      const snap = buildBoardSnapshot(raw, { cardIdIndex });
      sim = simulateFromTactical(
        { ...snap, tactical: tac },
        { playSuggestion: tac && tac.playSuggestion },
        { cardIdIndex }
      );
    } catch {
      sim = null;
    }
    // D68 护栏：引擎自己都「空过 / 无有效步骤」时不算高价值分歧——
    // 那说明回合初快照残缺（法力未刷新/未抽牌），推荐本身不可信，报出来只会误导。
    const simSteps = Array.isArray(tac && tac.playSuggestion && tac.playSuggestion.steps)
      ? tac.playSuggestion.steps
      : [];
    const suggestionIsEmpty =
      !simSteps.length ||
      (tac && tac.playSuggestion && /空过|结束回合/.test(String(tac.playSuggestion.summary || "")));
    if (sim && sim.bestLine && sim.score > 0 && !suggestionIsEmpty) {
      const recommended = firstPlayName(sim.bestLine);
      const recPlays = Array.isArray(sim.bestLine.plays) ? sim.bestLine.plays : [];
      const recIsEmpty =
        !recPlays.length ||
        !recommended ||
        /^(无|空过|结束回合)$/.test(String(recommended).trim()) ||
        /空过/.test(String(sim.summary || ""));
      const actual = String(plays[0].name || plays[0].cardId || "");
      if (!recIsEmpty && actual && !sameCard(recommended, actual, cardIdIndex)) {
        issues.push({
          type: "line_divergence",
          turn: turn.turn,
          detail: `引擎推荐先打「${recommended}」，玩家实际先打「${actual}」；引擎理由：${sim.summary}`,
        });
      }
    }
  }
  return issues;
}

function firstPlayName(line) {
  const plays = Array.isArray(line.plays) ? line.plays : [];
  if (!plays.length) return line.label || "";
  const p = plays[0];
  return String(p.name || p.shortName || p.cardId || "");
}

function sameCard(a, b, cardIdIndex) {
  const na = String(a).trim();
  const nb = String(b).trim();
  if (na === nb) return true;
  // 两边都能查到 cardId 时按 id 归一（名字可能是「3/2」这类简称）
  if (cardIdIndex && typeof cardIdIndex.get === "function") {
    const ida = normalizeByName(na, cardIdIndex);
    const idb = normalizeByName(nb, cardIdIndex);
    if (ida && idb && ida === idb) return true;
  }
  return false;
}

function normalizeByName(name, cardIdIndex) {
  for (const [id, meta] of cardIdIndex) {
    if (meta && meta.name === name) return id;
  }
  return null;
}

/** 主入口：feed 日志 + 逐回合分析，产出结构化汇总。 */
function auditPowerLog(logText, opts = {}) {
  const turns = extractTurns(logText);
  const cardIdIndex = opts.cardIdIndex || null;
  const issues = [];
  let effectiveTurns = 0;
  for (let i = 0; i < turns.length; i++) {
    const t = { ...turns[i] };
    // 回合末对手血：用下一回合的回合初血近似（终局回合取 endState）
    const next = turns[i + 1];
    t.oppEffHpAtEnd = next ? next.oppEffHpAtStart : opts.finalOppEffHp;
    const found = analyzeTurn(t, { cardIdIndex, oppEffHpAtEnd: t.oppEffHpAtEnd });
    if (t.plays.length) effectiveTurns += 1;
    issues.push(...found);
  }
  issues.sort((a, b) => {
    const ai = ISSUE_TYPES.indexOf(a.type);
    const bi = ISSUE_TYPES.indexOf(b.type);
    return ai - bi || a.turn - b.turn;
  });
  const counts = { missed_lethal: 0, order_issue: 0, line_divergence: 0 };
  for (const it of issues) if (counts[it.type] != null) counts[it.type] += 1;
  // 对局数：game:create / game:end 事件数量无法在此精确还原，用回合序列的“重置”近似为 1 局为基线，
  // 调用方可通过 opts.gameCount 覆盖（CLI 从文件名/多文件汇总时给）。
  return {
    gameCount: num(opts.gameCount, turns.length ? 1 : 0),
    turnCount: effectiveTurns,
    issueCounts: counts,
    issues: issues.slice(0, MAX_ISSUES),
  };
}

/** 中文错题本摘要。 */
function formatReport(result) {
  if (!result || !result.turnCount) return "没有可分析的回合（日志为空或格式无法识别）。";
  const c = result.issueCounts || {};
  const lines = [
    `复盘：${result.gameCount} 局 / ${result.turnCount} 个我方回合`,
    `漏斩杀 ${c.missed_lethal || 0} · 顺序可优化 ${c.order_issue || 0} · 路线分歧 ${c.line_divergence || 0}`,
  ];
  const top = (result.issues || []).slice(0, 8);
  if (!top.length) {
    lines.push("未发现高价值复盘点，本批回合打得干净。");
  } else {
    lines.push("Top 错题：");
    const label = {
      missed_lethal: "漏斩杀",
      order_issue: "顺序",
      line_divergence: "分歧",
    };
    top.forEach((it, i) => {
      lines.push(`  ${i + 1}. [T${it.turn}·${label[it.type] || it.type}] ${it.detail}`);
    });
  }
  return lines.join("\n");
}

module.exports = {
  auditPowerLog,
  analyzeTurn,
  extractTurns,
  formatReport,
  ISSUE_TYPES,
  MAX_ISSUES,
};
