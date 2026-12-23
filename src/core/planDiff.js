"use strict";

/**
 * 路线 B 方案对比（纯 Node/JS，零 Electron 依赖）。
 *
 * 将本地保底 steps 与云端返回的 steps 规整为关键动作签名序列（卡牌/目标/顺序），
 * 判断云端是否与本地保底实质一致，并输出适合写进遥测的脱敏短签名。
 */

const MAX_SIG_CHARS = 80;

function cleanText(raw) {
  return String(raw == null ? "" : raw).replace(/\s+/g, " ").trim();
}

function normalizeStepToken(rawStep) {
  const s = cleanText(rawStep);
  if (!s) return "";
  if (/^(?:点|使用)?英雄技能/.test(s)) return "技能";

  let m = s.match(/^(?:打出|使用|挂任务[:：]?)\s*(.+?)(?:\s*\(\d+费\))?$/);
  if (m) return `打出:${cleanText(m[1])}`;

  m = s.match(/^启用地标\s+(.+)$/);
  if (m) return `地标:${cleanText(m[1])}`;

  m = s.match(/^锻造\s+(.+)$/);
  if (m) return `锻造:${cleanText(m[1])}`;

  m = s.match(/^交易\s+(.+)$/);
  if (m) return `交易:${cleanText(m[1])}`;

  if (/^(?:场上)?全员(?:打脸|走脸)/.test(s) || /^(?:走脸|打脸)$/.test(s)) {
    return "打脸";
  }
  if (/^.+?\s*(?:攻击|撞|打)\s*(?:脸|敌方英雄|face)$/i.test(s)) {
    return "打脸";
  }

  m = s.match(/^(.+?)\s*(?:攻击|撞|剧毒吃掉|吃掉|换掉|解)\s*(?:敌方\s*)?(.+)$/);
  if (m) {
    return `攻:${cleanText(m[1])}->${cleanText(m[2])}`;
  }

  return s;
}

function normalizeActionList(steps) {
  const arr = Array.isArray(steps) ? steps : [];
  const out = [];
  for (const raw of arr) {
    const tok = normalizeStepToken(raw);
    if (!tok) continue;
    // 多个随从相继走脸合并为单步「打脸」，避免本地摘要 vs 云端逐个写死产生假分歧。
    if (tok === "打脸" && out[out.length - 1] === "打脸") continue;
    out.push(tok);
  }
  return out;
}

function buildPlanSig(steps, maxChars = MAX_SIG_CHARS) {
  const joined = normalizeActionList(steps).join(">");
  if (!joined) return "";
  return joined.length <= maxChars ? joined : `${joined.slice(0, Math.max(1, maxChars - 1))}…`;
}

function comparePlans(localSteps, cloudSteps) {
  const localSig = buildPlanSig(localSteps);
  const cloudSig = buildPlanSig(cloudSteps);
  // 一致性判定忽略「打脸」差异（本地常漏写末尾打脸），其余动作按多重集比较（不计顺序）。
  const localCore = normalizeActionList(localSteps).filter((tok) => tok !== "打脸").sort();
  const cloudCore = normalizeActionList(cloudSteps).filter((tok) => tok !== "打脸").sort();
  const sameMultiset =
    localCore.length === cloudCore.length && localCore.every((tok, i) => tok === cloudCore[i]);
  const agreed = Boolean(localSig && cloudSig && sameMultiset);
  return { agreed, localSig, cloudSig };
}

module.exports = {
  comparePlans,
};
