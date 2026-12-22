"use strict";

/**
 * 跨模块不变量检查（纯 Node，不修改核心模块）。
 * 用于在合成局面审计与 bad-cases 离线评测中提前拦截 wiring 静默失败、
 * 口径冲突、脏牌名污染与护栏防线倒退。
 */
const { assessSurvivalThreat } = require("../../src/core/survivalGuard");
const { computeBoardAttackSummary } = require("../../src/core/hudMetrics");
const { formatCoachContextSnippet } = require("../../src/core/decisionIntelBridge");
const { auditCoachPlan } = require("../../src/core/coachPlanGuard");
const { arbitrateCoachSignals } = require("../../src/core/coachSignalArbiter");

const DIRTY_CARD_RE =
  /[（()）[\]【】「」：:;；。！？!?]|(?:本回合|回合末|对手|我方|仍有|可斩|场攻|斩杀|血量|贪铺场|\d+\s*[血费攻])/;
const HIGH_FLAGS = ["MISSING_CARD", "DUPLICATE_PLAY", "MISSED_DEFENSE"];

const isObj = (v) => Boolean(v && typeof v === "object" && !Array.isArray(v));
const arr = (v) => (Array.isArray(v) ? v : []);

function isSuspiciousCardName(name) {
  const s = String(name == null ? "" : name).trim();
  if (!s) return false;
  return s.length > 20 || DIRTY_CARD_RE.test(s);
}

function isFullBoardSnapshot(ss) {
  if (!isObj(ss) || !isObj(ss.me) || !isObj(ss.opp)) return false;
  return ss.active === true && (ss.me.hp != null || ss.me.health != null);
}

function checkBoardInvariants(ss, opts = {}) {
  const errors = [];
  if (!isFullBoardSnapshot(ss)) return { ok: true, errors };

  const o = isObj(opts) ? opts : {};
  const sv = assessSurvivalThreat(ss, { db: o.db });
  const hud = computeBoardAttackSummary(ss);

  // 1. HUD 攻击汇总与生存护栏口径一致
  if (hud && hud.valid && !hud.meHasTaunt && sv && sv.myEhp > 0) {
    if (hud.oppAttack >= sv.myEhp && !sv.isThreatened) {
      errors.push(
        `HUD_SURVIVAL_MISMATCH: oppAttack(${hud.oppAttack})>=myEhp(${sv.myEhp}) without taunt, but isThreatened=false`
      );
    }
  }

  // 2. 桥接非空透传契约（防 decisionIntelBridge 静默 catch 返回空串）
  const oppSecrets = arr(o.oppSecrets || ss.oppSecrets || (ss.opp && ss.opp.secretHints));
  const myDeck = arr(o.myDeck || ss.myDeck);
  const hand = arr(ss.me && ss.me.hand);
  const needsIntel = Boolean((sv && sv.isThreatened) || oppSecrets.length > 0 || myDeck.length > 0);
  if (needsIntel) {
    const snippet = formatCoachContextSnippet(
      { state: ss, oppSecrets, myDeck, cardTextIndex: o.cardTextIndex, db: o.db },
      hand,
      { state: ss, oppSecrets, myDeck, cardTextIndex: o.cardTextIndex, db: o.db }
    );
    if (typeof snippet !== "string" || !snippet.trim()) {
      errors.push("BRIDGE_SILENT_EMPTY: formatCoachContextSnippet returned empty under active signals");
    } else if (sv && sv.isThreatened && sv.summary && !snippet.includes(sv.summary.slice(0, 6))) {
      errors.push("BRIDGE_DROP_SURVIVAL: survival threat missing from coach context snippet");
    }
  }

  // 3. 本地模拟器最优线不得触发致命护栏
  const simPlays = arr(o.simPlays);
  if (simPlays.length > 0) {
    const audit = auditCoachPlan(simPlays, ss, { db: o.db });
    const flags = arr(audit && audit.flags);
    for (const bad of ["MISSING_CARD", "DUPLICATE_PLAY"]) {
      if (flags.includes(bad)) {
        errors.push(`SIM_GUARD_VIOLATION: bestLine triggered ${bad}`);
      }
    }
    if (sv && sv.isThreatened && flags.includes("MISSED_DEFENSE")) {
      errors.push("SIM_GUARD_VIOLATION: threatened board bestLine triggered MISSED_DEFENSE");
    }
  }

  return { ok: errors.length === 0, errors };
}

function checkBadCaseInvariants(rec, opts = {}) {
  const errors = [];
  if (!isObj(rec) || !isObj(rec.stateSnapshot)) return { ok: true, errors };
  const ss = rec.stateSnapshot;

  // A. 所有抓包：手牌与步骤牌名洁净检查（防止自然语言句子污染错题记忆）
  for (const h of arr(ss.me && ss.me.hand)) {
    const name = h && typeof h === "object" ? h.name || h.cardName : h;
    if (isSuspiciousCardName(name)) {
      errors.push(`DIRTY_HAND_CARD: ${String(name)}`);
    }
  }
  const steps = arr(rec.coachPlan && (rec.coachPlan.steps || rec.coachPlan.actions));
  for (const s of steps) {
    const name = s && typeof s === "object" ? s.name || s.cardName : "";
    if (isSuspiciousCardName(name)) {
      errors.push(`DIRTY_PLAN_CARD: ${String(name)}`);
    }
  }

  // B. 高危告警仲裁不得丢弃为空
  const rawWarnings = arr(rec.guardAudit && rec.guardAudit.warnings);
  if (rawWarnings.length > 0) {
    const signals = rawWarnings.map((w) => ({
      type: /斩杀|保命|漏防|致命|错斩/.test(String(w)) ? "survival" : "extra",
      text: String(w),
    }));
    const hasHigh = signals.some((s) => s.type === "survival");
    const arb = arbitrateCoachSignals(signals, { isThreatened: hasHigh });
    if (!arb || !String(arb.text || "").trim() || !arr(arb.kept).length) {
      errors.push("ARBITER_DROPPED_ALL: guardAudit warnings yielded empty arbitration");
    }
  }

  // C. 完整盘面抓包：跨模块口径 + 历史高危护栏防倒退
  if (isFullBoardSnapshot(ss)) {
    const boardRes = checkBoardInvariants(ss, {
      oppSecrets: rec.oppSecrets || ss.oppSecrets || [],
      myDeck: rec.myDeck || ss.myDeck || [],
      db: opts.db,
      cardTextIndex: opts.cardTextIndex,
    });
    errors.push(...boardRes.errors);

    const histFlags = arr(rec.guardAudit && rec.guardAudit.flags).filter((f) => HIGH_FLAGS.includes(f));
    if (histFlags.length > 0 && rec.coachPlan) {
      const reAudit = auditCoachPlan(rec.coachPlan, ss, { db: opts.db });
      const curFlags = arr(reAudit && reAudit.flags);
      for (const f of histFlags) {
        if (!curFlags.includes(f)) {
          errors.push(`GUARD_REGRESSION: historical high flag ${f} no longer caught`);
        }
      }
    }
  }

  // D. 发现模式与对手视角对抗不变量（discoverCase 存在时校验）
  if (rec.discoverCase && typeof rec.discoverCase === "object") {
    const dc = rec.discoverCase;
    const { buildDiscoverPrompt, MAX_DISCOVER_PROMPT_CHARS } = require("../../src/core/discoverCoach");
    const { analyzeOppPerspective } = require("../../src/core/oppPerspective");

    // 1. discover 模式提示词尾部 JSON / 锚点完整闭合
    const p = buildDiscoverPrompt({
      boardSnapshot: ss,
      candidates: dc.candidates || [],
      deckName: dc.deckName || "我方",
      source: dc.source || null,
      cardTextIndex: opts.cardTextIndex,
      oppInference: dc.oppInference || null,
      anchorLines: dc.anchorLines || "【锚点】稳住节奏，优先选择护脸或解场。",
      db: opts.db,
    });
    if (!p.includes('仅输出JSON：{"pick":') || !p.includes('"reason"')) {
      errors.push("DISCOVER_PROMPT_JSON_CLOSURE_MISSING: discover prompt lacks valid JSON instruction");
    }
    if (dc.anchorLines && !p.includes("【锚点】")) {
      errors.push("DISCOVER_ANCHOR_DROPPED: anchorLines dropped unexpectedly");
    }

    // 2. oppPerspective 对手视角不出现伪 ≥ 不等式
    const oppAnal = analyzeOppPerspective(ss, {
      oppInference: dc.oppInference || null,
      oppNextMana: dc.oppNextMana,
      oppThreat: dc.oppThreat,
      db: opts.db,
      cardTextIndex: opts.cardTextIndex,
    });
    const lethal = String(oppAnal.lethalLine || "");
    if (lethal) {
      const m = lethal.match(/=(\d+)(≥|差\d+)我(\d+)/);
      if (m) {
        const total = Number(m[1]), op = m[2], myEff = Number(m[3]);
        if (op === "≥" && total < myEff) {
          errors.push(`PSEUDO_INEQUALITY_DETECTED: total(${total}) < myEff(${myEff}) but displayed '≥'`);
        }
        if (op.startsWith("差") && total >= myEff) {
          errors.push(`PSEUDO_INEQUALITY_DETECTED: total(${total}) >= myEff(${myEff}) but displayed '${op}'`);
        }
      }
    }

    // 3. 触发截断时优先丢弃低威胁描述，核心候选卡牌列表完整保留
    const overPrompt = buildDiscoverPrompt({
      boardSnapshot: ss,
      candidates: dc.candidates || [],
      deckName: dc.deckName || "我方",
      source: dc.source || null,
      cardTextIndex: opts.cardTextIndex,
      oppInference: dc.oppInference || null,
      ledgerLines: "【对局台账】" + "低威胁描述牌名".repeat(400),
      anchorLines: dc.anchorLines || "【锚点】测试锚点".repeat(200),
      db: opts.db,
    });
    if (overPrompt.length > MAX_DISCOVER_PROMPT_CHARS) {
      errors.push(`DISCOVER_TRUNCATION_OVERFLOW: ${overPrompt.length} > ${MAX_DISCOVER_PROMPT_CHARS}`);
    }
    for (const cand of (dc.candidates || [])) {
      if (cand && cand.name && !overPrompt.includes(cand.name)) {
        errors.push(`DISCOVER_CANDIDATE_DROPPED_UNDER_TRUNCATION: candidate ${cand.name} was truncated`);
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

module.exports = {
  isSuspiciousCardName,
  isFullBoardSnapshot,
  checkBoardInvariants,
  checkBadCaseInvariants,
};
