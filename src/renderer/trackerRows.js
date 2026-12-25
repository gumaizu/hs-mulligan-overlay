"use strict";

/**
 * 记牌行渲染（D73，从 `tracker.js` 拆出）。
 *
 * 纯字符串拼接：给定一行数据，吐一段 HTML。不吃 DOM、不读状态，
 * 所以能单独测，也让 `tracker.js` 留在 20KB 硬线以内。
 */
(function (root, factory) {
  const exported = factory();
  if (typeof module === "object" && module.exports) module.exports = exported;
  else root.HsTrackerRows = exported;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function esc(str) {
    return String(str == null ? "" : str).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[c]);
  }

  function renderCardRows(cards, isPlayer) {
    if (!cards || cards.length === 0) {
      return `<div class="tracker-empty">${isPlayer ? "暂无牌库记录" : "对手暂未显露卡牌"}</div>`;
    }
    return cards
      .map((c) => {
        const countVal = isPlayer ? c.remaining : c.count;
        const depleted = isPlayer && c.remaining <= 0;
        const createdCls = c.isCreated ? " created" : "";
        const depletedCls = depleted ? " depleted" : "";
        const countDisplay =
          isPlayer && c.mode === "seen"
            ? c.seenModeCount
            : countVal > 1
              ? `×${countVal}`
              : countVal === 1
                ? "1"
                : "0";
        const probTip = isPlayer && c.drawProb > 0 ? ` · 抽到 ${c.drawProb.toFixed(1)}%` : "";
        const tagHtml = c.isCreated ? `<span class="row-tag">衍</span>` : "";
        // 概率只标关键牌行（D13）：全部标等于 20 个数字，挤名字也违反信息克制。
        const probHtml =
          isPlayer && c.isKey && c.probPct ? `<span class="row-prob">${esc(c.probPct)}%</span>` : "";
        const oddsVal = Number(c.nextDrawPct);
        const oddsHtml =
          isPlayer && Number.isFinite(oddsVal) && oddsVal > 0
            ? `<span class="row-odds" title="下一张抽到概率">${esc(oddsVal.toFixed(1))}%</span>`
            : "";
        const arenaHtml =
          c.arenaTier && c.arenaScore != null
            ? `<span class="row-arena-tier tier-${esc(c.arenaTier)}" title="地下竞技场评分 ${esc(c.arenaScore)}">${esc(c.arenaTier)} ${esc(c.arenaScore)}</span>`
            : "";

        return `<div class="tracker-card-row${createdCls}${depletedCls}${c.isKey ? " key-row" : ""}" title="${esc(c.name)} (${esc(c.cardId)})${probTip}">
          <img class="row-art" src="${esc(c.artUrl)}" alt="" loading="lazy" />
          <div class="row-shade"></div>
          <span class="row-cost">${esc(c.cost)}</span>
          <span class="row-name">${esc(c.name)}</span>
          ${tagHtml}${arenaHtml}${probHtml}${oddsHtml}
          <span class="row-count">${esc(countDisplay)}</span>
        </div>`;
      })
      .join("");
  }

  function renderThreatRows(keyCards, upperBound) {
    return (keyCards || [])
      .map((c) => {
        const state = c.state || "unseen";
        const tagHtml = c.tag ? `<span class="threat-tag">${esc(c.tag)}</span>` : "";
        // 群体解牌额外标出范围与伤害，让「还剩几张解牌」变成「还剩几张能清场的牌」
        const aoeHtml = c.aoeLabel
          ? `<span class="threat-tag threat-tag-aoe">${esc(c.aoeLabel)}</span>`
          : "";
        // 三态：在手（琥珀）/ 未露面（无标）/ 已出（灰、沉底）。见 decisions-tracker D7。
        const stateTag =
          state === "inHand"
            ? `<span class="threat-tag threat-tag-hand">在手</span>`
            : state === "played"
              ? `<span class="threat-tag threat-tag-played">已出</span>`
              : "";
        const deckTag =
          state === "inHand" && c.left > 0
            ? `<span class="threat-tag threat-tag-deck">库${esc(c.left)}</span>`
            : "";
        const countLabel =
          state === "inHand"
            ? `${esc(c.inHand)}`
            : state === "played"
              ? `${esc(c.consumed)}/${esc(c.initial)}`
              : `${upperBound ? "≤" : ""}${esc(c.left)}`;
        const titleParts = [`${c.name} (${c.cardId})`];
        if (state === "inHand") titleParts.push(`在手 ${c.inHand}`);
        if (c.left > 0) titleParts.push(`未露面 ${c.left}`);
        if (c.consumed > 0) titleParts.push(`已出 ${c.consumed}/${c.initial}`);
        if (c.aoeLabel) titleParts.push(c.aoeLabel);

        return `<div class="tracker-card-row threat-row state-${esc(state)}" title="${esc(titleParts.join(" · "))}">
          <img class="row-art" src="${esc(c.artUrl)}" alt="" loading="lazy" />
          <div class="row-shade"></div>
          <span class="row-cost">${esc(c.cost)}</span>
          <span class="row-name">${esc(c.name)}</span>
          ${tagHtml}${aoeHtml}${stateTag}${deckTag}
          <span class="row-count">${countLabel}</span>
        </div>`;
      })
      .join("");
  }

  function renderGraveyardRows(pool) {
    const rows = Array.isArray(pool) ? pool.filter(Boolean) : [];
    if (rows.length === 0) {
      return `<div class="tracker-empty opp-list-empty">暂无阵亡随从</div>`;
    }
    return rows
      .map((c) => {
        const name = c.name || c.cardId || "";
        const hasCost = c.cost !== null && c.cost !== undefined && c.cost !== "";
        const cost = hasCost ? c.cost : "•";
        const n = Number(c.count);
        const countDisplay = n > 1 ? `×${n}` : "1";
        const artHtml = c.artUrl
          ? `<img class="row-art" src="${esc(c.artUrl)}" alt="" loading="lazy" />`
          : "";
        return `<div class="tracker-card-row" title="${esc(name)} (${esc(c.cardId || "")})">
          ${artHtml}
          <div class="row-shade"></div>
          <span class="row-cost">${esc(cost)}</span>
          <span class="row-name">${esc(name)}</span>
          <span class="row-count">${esc(countDisplay)}</span>
        </div>`;
      })
      .join("");
  }

  return { esc, renderCardRows, renderThreatRows, renderGraveyardRows };
});
