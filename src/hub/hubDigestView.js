"use strict";
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.HsLightCompassDigestView = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const str = (v) => String(v == null ? "" : v);

  function renderReviewDigest(containerEl, digest) {
    if (!containerEl) return false;
    const d = digest && typeof digest === "object" ? digest : null;
    const total = d ? Math.max(0, Math.round(num(d.total))) : 0;
    if (!d || total <= 0) {
      containerEl.hidden = true;
      containerEl.textContent = "";
      return false;
    }
    const doc = containerEl.ownerDocument || (typeof document !== "undefined" ? document : null);
    if (!doc || typeof doc.createElement !== "function") return false;
    const mk = (tag, cls, text) => {
      const n = doc.createElement(tag);
      if (cls) n.className = cls;
      if (text != null) n.textContent = str(text);
      return n;
    };

    containerEl.textContent = "";
    containerEl.hidden = false;

    const head = mk("div", "digest-head");
    head.appendChild(mk("span", "digest-title", `近 ${total} 局弱点总结`));
    const summary = str(d.summaryText).trim();
    if (summary) head.appendChild(mk("span", "digest-summary", summary));
    containerEl.appendChild(head);

    const stats = mk("div", "digest-stats");
    const addStat = (label, value, cls) => {
      const item = mk("span", "digest-stat");
      item.appendChild(mk("span", "digest-stat-lbl", label));
      item.appendChild(mk("span", cls ? `digest-stat-val ${cls}` : "digest-stat-val", value));
      stats.appendChild(item);
    };
    const hard = Math.max(0, Math.round(num(d.hardMistakesTotal)));
    addStat("场次", total);
    addStat("胜率", `${Math.round(num(d.winRate))}%`);
    addStat("硬失误", hard, hard > 0 ? "warn" : "");
    containerEl.appendChild(stats);

    const verdicts = Array.isArray(d.topVerdicts) ? d.topVerdicts.filter(Boolean).slice(0, 3) : [];
    const matchups = Array.isArray(d.worstMatchups) ? d.worstMatchups.filter(Boolean).slice(0, 3) : [];
    const lessons = Array.isArray(d.recentLessons) ? d.recentLessons.map((x) => str(x).trim()).filter(Boolean).slice(0, 3) : [];
    if (!verdicts.length && !matchups.length && !lessons.length) return true;

    const grid = mk("div", "digest-grid");
    const blockOf = (title) => {
      const block = mk("div", "digest-block");
      block.appendChild(mk("div", "digest-block-title", title));
      grid.appendChild(block);
      return block;
    };
    if (verdicts.length) {
      const tags = mk("div", "digest-tags");
      for (const v of verdicts) {
        const label = str(v.verdict).trim();
        if (label) tags.appendChild(mk("span", "digest-tag", `${label} ×${Math.max(1, Math.round(num(v.count)))}`));
      }
      blockOf("高频点评").appendChild(tags);
    }
    if (matchups.length) {
      const list = mk("div", "digest-list");
      for (const m of matchups) {
        const name = str(m.name).trim();
        if (!name) continue;
        const rec = `${Math.round(num(m.wins))}胜${Math.round(num(m.losses))}负`;
        list.appendChild(mk("div", "digest-item loss", `${name} · 胜率${Math.round(num(m.winRate))}%（${rec}）`));
      }
      blockOf("弱势对局").appendChild(list);
    }
    if (lessons.length) {
      const list = mk("div", "digest-list");
      for (const lesson of lessons) list.appendChild(mk("div", "digest-item", lesson));
      blockOf("最近改进建议").appendChild(list);
    }
    containerEl.appendChild(grid);
    return true;
  }

  return { renderReviewDigest };
});
