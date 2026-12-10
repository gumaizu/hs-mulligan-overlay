"use strict";

// 教练输出的「操作命令」协议（D41）。
//
// D37–D40 用的是 `order` 单字符串 + `→` 拼接，问题有三个：
//   ① 卡片要靠 `→` 拆步，模型一写「打出A，打出B」或「A B」就糊成一条；
//   ② `→` 对 7B 是个弱信号，它经常只写牌名不写动作，卡片读起来像牌名清单；
//   ③ 牌名里带逗号（伊瑟拉，翡翠守护巨龙）时，逗号兜底拆步会把一张牌切成两步。
// 现在改成 `steps: string[]`，每条是一句「动词 + 牌名/目标」的命令，渲染层直接竖排。
//
// 本模块只做**文本归一**，不碰战术判断：输入可能是数组、也可能是模型退化成的
// 单个字符串（甚至多张牌用空格连在一条里），输出永远是干净的字符串数组。

const {
  protectCommasInNames,
  restoreProtectedCommas,
  DIGIT_CHAIN_RE,
  isSuspiciousOrder,
} = require("./coachContext");

// 单条命令的展示上限。竖排一行约 18 字（340px 宽 / 11px 字号），
// 超出就会被窗口右边缘吃掉，宁可截断也不让它溢出。
const MAX_STEP_CHARS = 18;
// 竖排高度决定上限：3 条刚好，第 4 条会把记牌窗顶出屏幕。
const MAX_STEPS = 3;
const MAX_STEPS_TOTAL_CHARS = 48;

// 「动词 + 牌名」里的纯动词。用于判断空格分隔的两段是不是两条独立命令：
// 「打出 滑行者巨怪」是一条，而「迅猛龙先锋 解 嘲讽怪」也是一条（解后面跟的是目标）。
const STEP_VERB_RE = /^(?:打出|使用|上|铺|点|挂|解|撞|攻击|换|破|卖|弃)$/;

function buildKnownNames(snapshot) {
  const snap = snapshot || {};
  const handCountByName = new Map();
  for (const c of (snap.me && snap.me.hand) || []) {
    const n = String((c && c.name) || "").trim();
    if (n) handCountByName.set(n, (handCountByName.get(n) || 0) + 1);
  }
  const boardAtkByName = new Map();
  for (const m of (snap.me && snap.me.minions) || []) {
    const n = String((m && m.name) || "").trim();
    const rem = Number(m && m.rem) || 0;
    if (n && rem > 0) boardAtkByName.set(n, (boardAtkByName.get(n) || 0) + 1);
  }
  const locNames = [];
  for (const l of (snap.me && snap.me.locations) || []) {
    const n = String((l && l.name) || "").trim();
    if (n) locNames.push(n);
  }
  const allNames = [...new Set([...handCountByName.keys(), ...boardAtkByName.keys(), ...locNames])].sort(
    (a, b) => b.length - a.length
  );
  return { allNames, handCountByName, boardAtkByName };
}

/** 在一段文本里找出所有已知牌名出现的位置（长的优先，避免「寒冰箭」吃掉「寒冰箭雨」）。 */
function findNameSpans(text, names) {
  const spans = [];
  let i = 0;
  while (i < text.length) {
    const hit = names.find((n) => n && text.startsWith(n, i));
    if (hit) {
      spans.push({ start: i, end: i + hit.length });
      i += hit.length;
    } else {
      i += 1;
    }
  }
  return spans;
}

/**
 * 把「多张牌用空格连在一条」的退化输出切开（D41）。
 *
 * 只在「相邻两个牌名之间只隔着空白或一个纯动词」时才切：
 *   「滑行者巨怪 柳牙的腿 纳拉雷克斯，龙群先锋」→ 3 条；
 *   「打出 滑行者巨怪 打出 柳牙的腿」→ 2 条（gap 里是「打出」）；
 *   「迅猛龙先锋 解 嘲讽怪」→ 1 条（gap 里是「解 嘲讽怪」，是一条命令）。
 */
function splitByKnownNames(text, names) {
  const src = String(text || "").trim();
  if (!src) return [];
  const spans = findNameSpans(src, names);
  if (spans.length < 2) return [src];
  const out = [];
  let cursor = 0;
  for (let k = 1; k < spans.length; k++) {
    const gap = src.slice(spans[k - 1].end, spans[k].start);
    const trimmed = gap.trim();
    if (trimmed !== "" && !STEP_VERB_RE.test(trimmed)) continue;
    // 切在「动词前」：gap 的前导空白跳过，动词留给下一条
    const lead = gap.length - gap.trimStart().length;
    const cut = spans[k - 1].end + lead;
    if (cut <= cursor) continue;
    out.push(src.slice(cursor, cut).trim());
    cursor = cut;
  }
  out.push(src.slice(cursor).trim());
  return out.filter(Boolean);
}

/**
 * 单条命令的最终形态：压空格、剥「4/3」身材与尾部「(2费)」、英雄技能归一。
 * 注意：**不能**剥「打出」——D41 要的就是「动词 + 牌名」，
 * 旧 `compactOrderStep` 会把它删掉（那是横排牌名清单时代的做法）。
 */
function compactStep(step) {
  const s = String(step || "")
    .replace(/\s+/g, " ")
    .replace(/^\s*\d+\s*[.、)]\s*/, "")
    .trim();
  if (!s) return "";
  if (/^(?:使用|点|用)?英雄技能/.test(s)) return "英雄技能";
  return s
    .replace(/^\d+\/\d+\s+/, "")
    .replace(/\s*\(\d+费[^)]*\)\s*$/, "")
    .trim();
}

function fallbackStepsFromAlternatives(alternatives, pick) {
  const alts = Array.isArray(alternatives) ? alternatives : [];
  const chosen = pick === "B" && alts[1] ? alts[1] : alts[0];
  if (!chosen) return [];
  const raw = Array.isArray(chosen.steps) ? chosen.steps : [];
  const steps = raw.map(compactStep).filter(Boolean);
  if (steps.length) return steps;
  const summary = compactStep(chosen.summary);
  return summary ? [summary] : [];
}

/**
 * 主清洗：任意形态的模型输出 → 干净的步骤数组。
 *
 * `raw` 可以是 `string[]`（新协议），也可以是单个字符串（旧 `order` 或模型退化）。
 * 返回空数组表示「判废」，调用方应回退本地备选。
 */
function sanitizeCoachSteps(raw, { boardSnapshot = null, alternatives = null, pick = "A" } = {}) {
  const { allNames, handCountByName, boardAtkByName } = buildKnownNames(boardSnapshot);
  const rawList = Array.isArray(raw) ? raw : [raw];
  const rawText = rawList.map((s) => String(s == null ? "" : s)).join(" ");
  if (DIGIT_CHAIN_RE.test(rawText)) return fallbackStepsFromAlternatives(alternatives, pick);

  const pieces = [];
  for (const item of rawList) {
    // 箭头是硬分隔符（旧协议），先拆掉
    for (const chunk of String(item == null ? "" : item).split(/\s*(?:->|→)\s*/)) {
      // 「1.禁忌序列 2.迅猛龙先锋」里的编号是最强的分步信号，先换成兜底分隔符
      const clean = chunk.trim().replace(/\s+\d+\s*[.、)]\s*/g, "；");
      if (!clean) continue;
      // 牌名内的逗号先上哨兵，再把牌名外的逗号/分号当兜底分隔符
      const guarded = protectCommasInNames(clean, allNames);
      for (const part of guarded.split(/[;；,，\n+]+/)) {
        const restored = restoreProtectedCommas(part).trim();
        if (!restored) continue;
        pieces.push(...splitByKnownNames(restored, allNames));
      }
    }
  }
  if (!pieces.length) return fallbackStepsFromAlternatives(alternatives, pick);

  const usedHand = new Map();
  const usedBoard = new Map();
  const kept = [];
  for (const piece of pieces) {
    const step = piece.replace(/^\s*\d+\s*[.、)]\s*/, "").trim();
    if (!step) continue;
    const matchedName = allNames.find((n) => step.includes(n)) || null;
    const isAttack = /(打脸|撞|解|白吃|换|破|攻|剧毒)/.test(step);

    if (matchedName) {
      const boardLimit = boardAtkByName.get(matchedName) || 0;
      const handLimit = handCountByName.get(matchedName) || 0;
      const usedB = usedBoard.get(matchedName) || 0;
      const usedH = usedHand.get(matchedName) || 0;

      if (isAttack && usedB < boardLimit) {
        usedBoard.set(matchedName, usedB + 1);
        kept.push(step);
        continue;
      }
      if (handLimit > 0) {
        if (usedH < handLimit) {
          usedHand.set(matchedName, usedH + 1);
          kept.push(step);
        }
        continue;
      }
      if (boardLimit > 0) {
        if (usedB < boardLimit) {
          usedBoard.set(matchedName, usedB + 1);
          kept.push(step);
        }
        continue;
      }
    }

    if (kept.length > 0 && kept[kept.length - 1] === step) continue;
    kept.push(step);
  }

  const cleaned = kept.map(compactStep).filter(Boolean);
  if (!cleaned.length) return fallbackStepsFromAlternatives(alternatives, pick);
  if (isSuspiciousOrder(rawText, cleaned.join(" "), allNames)) {
    return fallbackStepsFromAlternatives(alternatives, pick);
  }
  return cleaned;
}

/** 旧协议兼容：字符串进、`→` 字符串出。新代码不要再用，只有测试与旧渲染路径还在调。 */
function sanitizeCoachOrder(rawOrder, ctx) {
  return sanitizeCoachSteps(rawOrder, ctx).join(" → ");
}

/** 展示层收口：单条 18 字、最多 3 条、总长 48 字；超了丢尾步（竖排整条丢比切半截好看）。 */
function fitStepsText(steps, maxSteps = MAX_STEPS) {
  const list = (Array.isArray(steps) ? steps : [steps])
    .map((s) => String(s == null ? "" : s).replace(/\s*(?:->|→)\s*/g, " ").trim())
    .filter(Boolean)
    .slice(0, Math.max(1, maxSteps));
  const out = [];
  let total = 0;
  for (const step of list) {
    const clipped =
      step.length <= MAX_STEP_CHARS ? step : `${step.slice(0, MAX_STEP_CHARS - 1)}…`;
    if (out.length > 0 && total + clipped.length > MAX_STEPS_TOTAL_CHARS) break;
    out.push(clipped);
    total += clipped.length;
  }
  return out;
}

module.exports = {
  MAX_STEP_CHARS,
  MAX_STEPS,
  MAX_STEPS_TOTAL_CHARS,
  buildKnownNames,
  splitByKnownNames,
  compactStep,
  fallbackStepsFromAlternatives,
  sanitizeCoachSteps,
  sanitizeCoachOrder,
  fitStepsText,
};
