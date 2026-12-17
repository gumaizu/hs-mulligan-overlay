"use strict";

// 排雷类型只认 secretRules 的 events/requires；名单反查只认 secretSpec。不猜身份、零 Electron。
const { SECRET_EVENTS: EV, getSecretRule } = require("./secretRules");
const { SECRET_BY_CLASS } = require("./secretSpec");

const EMPTY = { hasSecrets: false, risks: [], steps: [], summary: "" };
const LABEL = { spell: "法术触发", attack: "攻击触发", minion: "随从触发", death: "死亡触发", other: "其他触发", unknown: "名单未知" };
const PRIORITY = ["spell", "attack", "minion", "death", "other"];
const EVENT_KIND = { [EV.SPELL]: "spell", [EV.MINION]: "minion", [EV.HERO_MINION]: "attack", [EV.HERO_HERO]: "attack", [EV.ATK_MINION]: "attack", [EV.DIED]: "death" };
const arr = (v) => (Array.isArray(v) ? v : []);
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const clean = (v) => (typeof v === "string" || typeof v === "number" ? String(v) : "").replace(/\s+/g, " ").trim();

const NAME_TO_ID = new Map();
for (const entries of Object.values(SECRET_BY_CLASS)) {
  for (const [nm, , , id] of arr(entries)) if (nm && id && !NAME_TO_ID.has(nm)) NAME_TO_ID.set(nm, id);
}

/** 候选池 + 快照提示收 cardId；拿不到名字就留空，绝不编造。 */
function collectIds(state, oppSecrets) {
  const ids = [];
  const add = (v) => { const id = clean(v); if (id && !ids.includes(id)) ids.push(id); };
  for (const s of oppSecrets) {
    if (!s || typeof s !== "object") continue;
    for (const c of arr(s.candidates).concat(arr(s.pool))) {
      if (c && typeof c === "object") add(c.cardId || c.id || NAME_TO_ID.get(clean(c.name)));
    }
    add(s.cardId || NAME_TO_ID.get(clean(s.name)));
  }
  for (const h of arr(state.opp && state.opp.secretHints)) add(NAME_TO_ID.get(clean(h)));
  return ids;
}

/** requires 不成立 => 该触发不可能，排除。 */
function reqOK(rule, opp) {
  const req = rule && rule.requires;
  if (!req || typeof req !== "object") return true;
  const bench = arr(opp.minions).length;
  if (req.oppBoardNotFull && bench >= 7) return false;
  if (req.oppHandNotFull && num(opp.handCount) >= 10) return false;
  if (req.otherOppMinionAlive && bench < 2) return false;
  return true;
}

function risksOf(ids, opp) {
  const kinds = new Set();
  for (const id of ids) {
    const rule = getSecretRule(id);
    if (!rule || !reqOK(rule, opp)) continue;
    for (const ev of arr(rule.events)) { const k = EVENT_KIND[ev]; if (k) kinds.add(k); }
  }
  return PRIORITY.filter((k) => kinds.has(k));
}

function typeOf(card, db) {
  if (!card || typeof card !== "object") return "";
  const t = clean(card.type).toUpperCase();
  if (t === "SPELL" || t === "MINION") return t;
  if (db && typeof db.getCardMeta === "function") {
    const meta = db.getCardMeta(card.cardId || card.id);
    const mt = clean(meta && meta.type).toUpperCase();
    if (mt === "SPELL" || mt === "MINION") return mt;
  }
  return "";
}

const costOf = (c) => { const n = Number(c && c.cost); return Number.isFinite(n) && n >= 0 ? n : 99; };
const isKey = (c) => Boolean(c && (c.isCore || c.isKey || c.keyCard));
const nameOf = (c, fb) => clean(c && (c.name || c.cardId || c.id)) || fb;

function cheapest(hand, type, db) {
  const pool = arr(hand).filter((c) => typeOf(c, db) === type);
  pool.sort((a, b) => costOf(a) - costOf(b) || Number(isKey(a)) - Number(isKey(b)));
  return pool[0] || null;
}

/** 休眠/冻结/刚上场/不能攻击/0 攻一律跳过。 */
function cheapestAttacker(board) {
  const pool = arr(board).filter((m) => m && typeof m === "object" && !m.dormant && !m.frozen && m.canAttack !== false && num(m.rem) <= 0 && num(m.atk) > 0);
  pool.sort((a, b) => num(a.atk) - num(b.atk) || Number(isKey(a)) - Number(isKey(b)));
  return pool[0] || null;
}

/** 无奥秘返回空 summary；任何畸形输入都不抛错。 */
function buildSecretProbeAdvice(state, opts = {}) {
  try {
    const { oppSecrets = [], cardTextIndex = null, db = null } =
      opts && typeof opts === "object" ? opts : {};
    const s = state && typeof state === "object" ? state : {};
    const opp = s.opp && typeof s.opp === "object" ? s.opp : {};
    const secrets = arr(oppSecrets);
    const count = Math.max(secrets.length, num(opp.secretCount), arr(opp.secretHints).length);
    if (count <= 0) return { ...EMPTY };
    const ids = collectIds(s, secrets);
    const risks = risksOf(ids, opp);
    const hand = (s.me && arr(s.me.hand)) || arr(s.hand);
    const board = (s.me && arr(s.me.minions)) || arr(s.board);
    const steps = [];
    if (!risks.length) steps.push("先低费法术试探→再低攻随从蹭→关键牌最后交；不点名具体奥秘");
    else {
      if (risks.includes("spell")) {
        const c = cheapest(hand, "SPELL", db);
        steps.push(c ? `先用${costOf(c)}费法术「${nameOf(c, "杂牌")}」试探，再交关键法术` : "无低费法术，别先交关键法术");
      }
      if (risks.includes("attack")) {
        const m = cheapestAttacker(board);
        steps.push(m ? `攻击先用${num(m.atk)}攻「${nameOf(m, "杂毛")}」蹭，别撞高攻大哥` : "暂无可攻击随从，别用斩杀组件撞雷");
      }
      if (risks.includes("minion")) {
        const m = cheapest(hand, "MINION", db);
        steps.push(m ? `先上${costOf(m)}费低价值「${nameOf(m, "随从")}」探路` : "无低费随从，先做安全动作");
      }
      if (risks.includes("death")) steps.push("别主动送随从，防死亡触发类");
      if (risks.includes("other")) steps.push("英雄技能/回合末类留解牌观察");
    }
    const label = risks.length ? risks.slice(0, 2).map((k) => LABEL[k]).join("+") : LABEL.unknown;
    const raw = `奥秘排雷(剩${count}个/${label})：${steps.join("；")}`;
    return { hasSecrets: true, risks, steps, summary: raw.length <= 120 ? raw : raw.slice(0, 119) + "…" };
  } catch (_) {
    return { ...EMPTY };
  }
}

module.exports = { buildSecretProbeAdvice };
