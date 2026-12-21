"use strict";

/**
 * 对手情报条：极简展示奥秘候选（前 3 个 + 数量）与按站位排序的手牌角标，
 * 无数据时自动隐藏，不占布局。数据来自 overlayIntelBridge.getIntelSnapshot()。
 */
(function (root, factory) {
  const exported = factory(root);
  if (typeof module === "object" && module.exports) module.exports = exported;
  else root.HsIntelStrip = exported;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  const MAX_NAMES = 3;
  const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ESC[c]);

  function secretRowHtml(s) {
    const cands = Array.isArray(s && s.candidates) ? s.candidates : [];
    const count = Number.isFinite(Number(s && s.candidateCount))
      ? Number(s.candidateCount)
      : cands.length;
    const shown = cands.slice(0, MAX_NAMES).map((c) => esc((c && (c.name || c.cardId)) || "?"));
    const more = count > MAX_NAMES ? ` +${count - MAX_NAMES}` : "";
    const names = shown.length ? shown.join(" · ") + more : "未知";
    const tip = `奥秘候选 ${count} 个：${cands.map((c) => (c && c.name) || "?").join(" / ") || "未知"}`;
    return (
      `<div class="secret-row intel-secret" title="${esc(tip)}">` +
      `<span class="secret-tag">奥秘</span>` +
      `<span class="secret-cost">${esc(count)}</span>` +
      `<span class="secret-cands">${names}</span>` +
      `</div>`
    );
  }

  const ORIGIN_ZH={COIN:"幸运币",MULLIGAN_KEPT:"起手保留",MULLIGAN_REDRAW:"起手换入",DRAWN:"牌库抽取",CREATED:"衍生牌",STOLEN:"窃取牌",RETURNED:"回手牌"};

  function handHtml(h){
    if(!h||typeof h!=="object") return "";
    const slots=Array.isArray(h.slots)?h.slots:[];
    if(!(Number(h.handCount)>0)&&slots.length===0) return "";
    const pills=slots.map((s)=>{
      const badge=esc((s&&s.badge)||""),o=String((s&&s.origin)||"").toUpperCase();
      const rev=Boolean((s&&s.knownCardId)||badge.includes("明:")||badge.includes("回:"));
      const c=[];
      if(o==="COIN") c.push("coin");
      else if(o==="CREATED") c.push("created");
      else if(o==="MULLIGAN_KEPT") c.push("kept");
      else if(o==="MULLIGAN_REDRAW") c.push("redraw");
      else if(o==="RETURNED"){c.push("returned");if(rev) c.push("revealed");}
      else if(rev) c.push("revealed");
      const tp=[ORIGIN_ZH[o]||o||"未知来源"];
      if(o==="RETURNED"&&rev) tp.push("明牌");
      const et=s&&s.enteredTurn;
      if(et!=null&&Number.isFinite(Number(et))) tp.push(`第${Number(et)}回合入`);
      return `<span class="hand-pill intel-slot${c.length?" "+c.join(" "):""}" title="${esc(tp.join(" · "))}"><span class="pill-text">${badge}</span></span>`;
    });
    if(h.hasCoin&&!slots.some((x)=>String((x&&x.badge)||"").includes("币")))
      pills.push(`<span class="hand-pill coin intel-slot"><span class="pill-text">[币]</span></span>`);
    const stale=Number(h.staleHoldCount)>0
      ?`<span class="hand-pill secret-count intel-stale" title="起手留牌滞留 ≥4 回合">滞留${esc(h.staleHoldCount)}</span>`:"";
    return `<div class="opp-hand-bar intel-hand" title="${esc(h.summaryText||"")}">${pills.join("")}${stale}</div>`;
  }

  function buildIntelHtml(snapshot) {
    const snap = snapshot && typeof snapshot === "object" ? snapshot : {};
    const secrets = Array.isArray(snap.oppSecrets) ? snap.oppSecrets.filter(Boolean) : [];
    const secretHtml = secrets.map(secretRowHtml).join("");
    const hand = handHtml(snap.oppHand);
    const html = secretHtml + hand;
    return { visible: Boolean(html), html };
  }

  function createIntelStrip({ doc, el } = {}) {
    const target =
      el || (doc && typeof doc.getElementById === "function" ? doc.getElementById("oppIntelStrip") : null);

    function hide() {
      if (!target) return false;
      target.hidden = true;
      target.innerHTML = "";
      return false;
    }

    function render(snapshot) {
      if (!target) return false;
      const built = buildIntelHtml(snapshot);
      if (!built.visible) return hide();
      target.hidden = false;
      target.innerHTML = built.html;
      return true;
    }

    return { render, hide };
  }

  function autoMount() {
    if (!root || typeof root.document === "undefined") return null;
    const doc = root.document;
    const el = typeof doc.getElementById === "function" ? doc.getElementById("oppIntelStrip") : null;
    if (!el) return null;
    const side = root.location && typeof root.location.search === "string"
      ? new URLSearchParams(root.location.search).get("side")
      : null;
    const view = createIntelStrip({ doc, el });
    const apply = side === "player" ? () => false : (snapshot) => view.render(snapshot);
    root.__applyOverlayIntel = apply;
    try {
      const api = root.hsOverlay;
      if (api && typeof api.onTrackerState === "function") {
        api.onTrackerState((st) => {
          if (!st || typeof st !== "object") return;
          const intel = st.overlayIntel || st.intelSnapshot || null;
          if (intel) apply(intel);
        });
      }
    } catch (_) {
      // 快照通道不可用时仅保留 window.__applyOverlayIntel 手动入口
    }
    return view;
  }

  if (typeof window !== "undefined" && typeof document !== "undefined") autoMount();

  return { createIntelStrip, buildIntelHtml };
});
