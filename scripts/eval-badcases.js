"use strict";
const fs = require("fs"), path = require("path");
const { assessSurvivalThreat } = require("../src/core/survivalGuard");
const { buildSecretProbeAdvice } = require("../src/core/secretProbeAdvisor");
const { computeBoardAttackSummary } = require("../src/core/hudMetrics");
const { arbitrateCoachSignals } = require("../src/core/coachSignalArbiter");
const { checkBadCaseInvariants } = require("./audit/invariants");
const isObj = (v) => Boolean(v && typeof v === "object" && !Array.isArray(v));
const isArr = Array.isArray;
const must = (ok, msg) => { if (!ok) throw new Error(msg); };

function validateRecord(rec) {
  if (!isObj(rec)) return "root not object";
  const ss = rec.stateSnapshot;
  if (!isObj(ss)) return "missing stateSnapshot";
  if (rec.blunderType != null && typeof rec.blunderType !== "string") return "blunderType";
  if (rec.severity != null && typeof rec.severity !== "number") return "severity";
  if (rec.blunder != null && !isObj(rec.blunder)) return "blunder";
  if (rec.coachPlan != null && !isObj(rec.coachPlan)) return "coachPlan";
  if (ss.me != null && !isObj(ss.me)) return "me";
  if (ss.opp != null && !isObj(ss.opp)) return "opp";
  if (ss.me && ss.me.hand != null && !isArr(ss.me.hand)) return "me.hand";
  if (ss.me && ss.me.minions != null && !isArr(ss.me.minions)) return "me.minions";
  if (ss.opp && ss.opp.minions != null && !isArr(ss.opp.minions)) return "opp.minions";
  return "";
}

function runChecks(rec) {
  const ss = rec.stateSnapshot, me = isObj(ss.me) ? ss.me : {}, opp = isObj(ss.opp) ? ss.opp : {};
  let ran = 0;
  if ((isObj(ss.me) && (me.hp != null || me.health != null || me.armor != null)) ||
      (isObj(ss.opp) && (isArr(opp.minions) || opp.atk != null || isObj(opp.weapon)))) {
    const r = assessSurvivalThreat(ss);
    must(isObj(r) && typeof r.isThreatened === "boolean" && typeof r.summary === "string" &&
      Number.isFinite(Number(r.incomingDamage)) && Number.isFinite(Number(r.myEhp)), "survivalGuard shape");
    ran++;
  }
  const hasSec = (isArr(rec.oppSecrets) && rec.oppSecrets.length) ||
    (isObj(ss.opp) && (Number(opp.secretCount) > 0 || (isArr(opp.secretHints) && opp.secretHints.length))) ||
    (isArr(ss.oppSecrets) && ss.oppSecrets.length);
  if (hasSec) {
    const r = buildSecretProbeAdvice(ss, { oppSecrets: rec.oppSecrets || ss.oppSecrets || [] });
    must(isObj(r) && typeof r.hasSecrets === "boolean" && typeof r.summary === "string", "secretProbeAdvisor shape");
    ran++;
  }
  if (ss.active === true && isObj(ss.me) && isObj(ss.opp)) {
    const r = computeBoardAttackSummary(ss);
    must(isObj(r) && r.valid === true && typeof r.text === "string" && typeof r.myAttack === "number" &&
      typeof r.oppAttack === "number" && typeof r.myLethal === "boolean" && typeof r.oppLethal === "boolean" &&
      typeof r.oppHasTaunt === "boolean" && typeof r.meHasTaunt === "boolean", "hudMetrics shape");
    ran++;
  }
  let sigs = isArr(rec.signals) ? rec.signals : isArr(rec.coachSignals) ? rec.coachSignals : isArr(ss.signals) ? ss.signals : null;
  if (!sigs && rec.guardAudit && isArr(rec.guardAudit.warnings) && rec.guardAudit.warnings.length) {
    sigs = rec.guardAudit.warnings.map((w) => ({ type: /斩杀|保命|漏防|致命/.test(String(w)) ? "survival" : "extra", text: String(w) }));
  }
  if (!sigs && typeof rec.note === "string" && rec.note.trim()) sigs = [{ type: "extra", text: rec.note }];
  if (sigs) {
    const r = arbitrateCoachSignals(sigs, { isThreatened: sigs.some((s) => s && s.type === "survival") });
    must(isObj(r) && typeof r.text === "string" && isArr(r.kept) && isArr(r.dropped), "coachSignalArbiter shape");
    ran++;
  }
  if (isObj(rec.discoverCase)) ran++;
  const inv = checkBadCaseInvariants(rec);
  must(inv.ok, "invariants: " + inv.errors.join("; "));
  return ran;
}

function evaluateBadCases(dir) {
  const out = { dir: String(dir || ""), total: 0, pass: 0, skip: 0, fail: 0, errors: [] };
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort(); }
  catch (e) { if (e && e.code !== "ENOENT") { out.fail++; out.errors.push(`${dir}: ${e.message}`); } return out; }
  out.total = files.length;
  for (const f of files) {
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      const bad = validateRecord(rec);
      if (bad) throw new Error(`structure: ${bad}`);
      if (runChecks(rec) > 0) out.pass++; else out.skip++;
    } catch (e) { out.fail++; out.errors.push(`${f}: ${e.message}`); }
  }
  return out;
}

function main() {
  const r = evaluateBadCases(process.argv[2] || path.join(__dirname, "..", "bad-cases"));
  for (const e of r.errors) console.error("[eval:badcases] FAIL " + e);
  console.log(`[eval:badcases] total=${r.total} pass=${r.pass} skip=${r.skip} fail=${r.fail}`);
  process.exitCode = r.fail > 0 ? 1 : 0;
}

if (require.main === module) main();
module.exports = { evaluateBadCases, validateRecord, runChecks };
