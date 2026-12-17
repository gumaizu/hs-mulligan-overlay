"use strict";
// HUD 场攻/血甲/计时（纯函数）。
(function (root, factory) {
  const exported = factory();
  if (typeof module === "object" && module.exports) module.exports = exported;
  else root.HsHudMetrics = exported;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
  const int = (v) => Math.max(0, Math.round(num(v)));
  const list = (v) => (Array.isArray(v) ? v : []);
  const obj = (v) => (v && typeof v === "object" ? v : null);
  const hpArmor = (s) => (s ? Math.max(0, s.hp != null ? num(s.hp) : num(s.health) - num(s.damage)) + Math.max(0, num(s.armor)) : 0);
  const blocked = (u) => Boolean(u && (u.dormant || u.frozen || u.cantAttack || u.exhausted));
  const weaponAtk = (s) => { const w = s && obj(s.weapon); return w && num(w.durability, 1) > 0 ? Math.max(0, num(w.atk)) : 0; };
  const hasTaunt = (ms) => list(ms).some((m) => obj(m) && m.taunt && !m.stealth && !m.dormant && !(m.hp != null && num(m.hp) <= 0));

  function minionFace(minions) {
    let face = 0;
    for (const m of list(minions)) {
      if (!obj(m) || (m.hp != null && num(m.hp) <= 0)) continue;
      const atk = Math.max(0, num(m.atk));
      if(atk<=0)continue;
      if (blocked(m) || m.canAttack === false || m.canHitFace === false || (m.rush && m.canHitFace !== true)) continue;
      const rem = m.rem != null ? Math.max(0, Math.floor(num(m.rem))) : 1;
      if(rem>0)face+=atk*rem;
    }
    return face;
  }

  function heroFace(s) {
    if(!s)return 0;
    const atk = Math.max(Math.max(0, num(s.atk)), weaponAtk(s));
    if(atk<=0)return 0;
    if (blocked(s) || s.canAttack === false || s.canHitFace === false || s.cantAttackHeroes) return 0;
    const rem = s.rem != null ? Math.max(0, Math.floor(num(s.rem))) : 1;
    return rem > 0 ? atk * rem : 0;
  }

  function emptySummary() {
    return { valid: false, active: false, isMyTurn: false, turn: 0, text: "", myAttack: 0, oppEffectiveHp: 0, oppAttack: 0, myEffectiveHp: 0, myLethal: false, oppLethal: false, oppHasTaunt: false, meHasTaunt: false };
  }

  function computeBoardAttackSummary(snapshot) {
    try {
      const snap = obj(snapshot);
      if (!snap || snap.active !== true) return emptySummary();
      const me = obj(snap.me), opp = obj(snap.opp);
      if (!me || !opp) return emptySummary();
      const myAttack = int(minionFace(me.minions) + heroFace(me));
      const oppAttack = int(minionFace(opp.minions) + heroFace(opp));
      const oppEffectiveHp = int(hpArmor(opp)), myEffectiveHp = int(hpArmor(me));
      const myLethal = oppEffectiveHp > 0 && myAttack >= oppEffectiveHp;
      const oppLethal = myEffectiveHp > 0 && oppAttack >= myEffectiveHp;
      const oppHasTaunt = hasTaunt(opp.minions), meHasTaunt = hasTaunt(me.minions);
      const walls = [myLethal && oppHasTaunt ? "敌墙(未扣嘲讽)" : "", oppLethal && meHasTaunt ? "我墙(未扣嘲讽)" : ""].filter(Boolean);
      return {
        valid: true, active: true, isMyTurn: snap.isMyTurn === true, turn: int(snap.turn),
        text: `我攻${myAttack}/敌甲血${oppEffectiveHp} · 敌攻${oppAttack}/我甲血${myEffectiveHp}${walls.length ? ` · ${walls.join("/")}` : ""}`,
        myAttack, oppEffectiveHp, oppAttack, myEffectiveHp, myLethal, oppLethal, oppHasTaunt, meHasTaunt,
      };
    } catch (_) { return emptySummary(); }
  }

  function formatTurnTimer(elapsedMs) {
    try {
      const n = Number(elapsedMs);
      const ms = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
      const totalSec = Math.floor(ms / 1000);
      const mm = String(Math.floor(totalSec / 60)).padStart(2, "0");
      const ss = String(totalSec % 60).padStart(2, "0");
      const level = totalSec >= 70 ? "urgent" : totalSec >= 55 ? "warn" : "normal";
      return { text: `${mm}:${ss}`, level };
    } catch (_) { return { text: "00:00", level: "normal" }; }
  }

  return { computeBoardAttackSummary, formatTurnTimer };
});
