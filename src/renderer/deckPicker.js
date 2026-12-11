"use strict";

/**
 * 卡组切换 + 错配提示（D73，从 `panelViews.js` 拆出）。
 *
 * 主悬浮窗下线后，手动选卡组只剩这一个入口：脱机、识别偏差、Decks.log 认错时都靠它。
 * 错配横幅挂在记牌窗顶部（所有视图都可见），卡组列表挂在「设置」视图里。
 */
(function (root, factory) {
  const exported = factory();
  if (typeof module === "object" && module.exports) module.exports = exported;
  else root.HsDeckPicker = exported;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function createDeckPicker({ els, format, onDeckPicked }) {
    const { esc } = format;

    function renderDeckList(state, filterText = "") {
      if (!state) return;
      const q = String(filterText || "").trim().toLowerCase();
      const decks = state.decks || [];
      const filtered = decks.filter((d) => {
        if (!q) return true;
        return (
          String(d.archetype || "").toLowerCase().includes(q) ||
          String(d.classZh || "").toLowerCase().includes(q) ||
          String(d.archetypeEn || "").toLowerCase().includes(q)
        );
      });

      if (filtered.length === 0) {
        els.deckListBox.innerHTML = `<div class="setup-desc" style="padding:8px;">无匹配卡组</div>`;
        return;
      }

      const colors = state.classColors || {};
      els.deckListBox.innerHTML = filtered
        .slice(0, 40)
        .map((d) => {
          const c = (colors[d.classZh] && colors[d.classZh].border) || "#f5c451";
          const selected = d.code === state.selectedDeckCode;
          return `<div class="deck-opt${selected ? " selected" : ""}" data-code="${esc(d.code)}">
          <div class="deck-opt-left">
            <span class="class-dot" style="background:${esc(c)}"></span>
            <span class="deck-opt-title">${esc(d.archetype)}</span>
            <span class="deck-opt-class">${esc(d.classZh)}</span>
          </div>
          <div class="deck-opt-right">${d.winrate != null ? d.winrate.toFixed(1) + "%" : "—"} · ${Number(d.games || 0).toLocaleString()}场</div>
        </div>`;
        })
        .join("");

      els.deckListBox.querySelectorAll(".deck-opt").forEach((node) => {
        node.addEventListener("click", async () => {
          await onDeckPicked(node.dataset.code);
        });
      });
    }

    /** 当前卡组名 + 职业色点：设置页顶部那一行。 */
    function renderDeckPill(st) {
      const meta = st.selectedDeckMeta;
      const colors = st.classColors || {};
      const color = (meta && colors[meta.classZh] && colors[meta.classZh].border) || "#f5c451";
      els.deckPickerClassDot.style.background = color;
      els.deckPickerName.textContent = meta
        ? meta.archetype
        : st.dataStatus && st.dataStatus.loading
          ? "加载卡组..."
          : "未选卡组";
    }

    /**
     * 错配提示：对局里我方职业和已选卡组不一致时亮出来，并给一个「切同职业热门」的快捷入口。
     * 返回可切换的卡组 code（没有同职业卡组时为空串），由调用方决定快捷按钮显不显示。
     */
    function renderMismatch(st) {
      const game = st.game || {};
      const meta = st.selectedDeckMeta;
      const friendlyClass = game.friendlyClassZh;
      if (!friendlyClass || !meta || friendlyClass === meta.classZh) {
        els.mismatchBanner.hidden = true;
        return "";
      }
      const sameClassDecks = (st.decks || []).filter((d) => d.classZh === friendlyClass);
      const code = sameClassDecks[0] ? sameClassDecks[0].code : "";
      els.mismatchText.textContent = `当前对局我方为「${friendlyClass}」，与已选卡组「${meta.archetype}」职业不一致`;
      els.mismatchQuickSwitch.hidden = !code;
      els.mismatchBanner.hidden = false;
      return code;
    }

    return { renderDeckList, renderDeckPill, renderMismatch };
  }

  return { createDeckPicker };
});
