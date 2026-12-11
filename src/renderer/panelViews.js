"use strict";

/**
 * 卡组抽屉 / 设置抽屉 / 局后复盘卡渲染（D53）。
 *
 * 三块共同点：都是「一段状态 → 一段 HTML」，且只写自己那片 DOM。
 * 状态一律走入参（`renderDeckList(state, q)`），不读全局 —— 这样入口只剩调用，
 * 不会出现「同一个抽屉两处各渲染一遍」。
 */
(function (root, factory) {
  const exported = factory();
  if (typeof module === "object" && module.exports) module.exports = exported;
  else root.HsPanelViews = exported;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function createPanelViews({ els, format, api, doc, onDeckPicked }) {
    const { esc, pad2 } = format;
    const document_ = doc || (typeof document !== "undefined" ? document : null);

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

    function renderSetupDrawer(st) {
      const lc = st.logConfig;
      if (!lc) {
        els.logConfigDetail.textContent = "未检测";
        els.logConfigDetail.className = "setup-desc";
      } else if (lc.configured) {
        els.logConfigDetail.textContent = `已就绪 ([Power] + [Decks] LogLevel=1) · ${lc.path}`;
        els.logConfigDetail.className = "setup-desc ok";
        els.fixLogConfigBtn.textContent = lc.fullyConfigured ? "重新校验" : "补全 Verbose";
      } else {
        els.logConfigDetail.textContent = `待补全 (${lc.missingKeys.join(", ")}) · ${lc.path}`;
        els.logConfigDetail.className = "setup-desc warn";
        els.fixLogConfigBtn.textContent = lc.powerConfigured && !lc.decksConfigured ? "一键补全 [Decks]" : "一键写入配置";
      }

      const ws = st.watcherStatus || {};
      const ds = st.decksWatcherStatus || {};
      if (ws.filePath) {
        const decksTag = ds.filePath ? "Decks.log 已连" : "等待 Decks.log";
        els.logWatchDetail.textContent = `Power.log 监听中 (${decksTag}) · ${ws.filePath}`;
        els.logWatchDetail.className = "setup-desc ok";
      } else if (ws.logsDir) {
        els.logWatchDetail.textContent = `已定位目录（等待生成日志）：${ws.logsDir}`;
        els.logWatchDetail.className = "setup-desc warn";
      } else {
        els.logWatchDetail.textContent = "未自动定位到炉石 Logs 目录，请手动选择";
        els.logWatchDetail.className = "setup-desc warn";
      }

      const ac = st.aiCoach || {};
      els.aiCoachEnabledChk.checked = ac.enabled !== false;
      els.aiCoachAutoChk.checked = ac.autoTrigger !== false;
      // 正在输入的框不许被推送覆盖，否则打字打到一半会被旧值顶回去。
      const active = document_ ? document_.activeElement : null;
      if (active !== els.aiCoachUrlInput) {
        els.aiCoachUrlInput.value = ac.url || "http://127.0.0.1:11434";
      }
      if (active !== els.aiCoachModelInput) {
        els.aiCoachModelInput.value = ac.model || "qwen2.5:7b";
      }
    }

    /**
     * 局后复盘卡片（D40）。只有 `aiCoach.postgame` 存在时才出现：
     * loading 期间给一句轻提示，ready 后按「回合号 / 建议 vs 实际 / 下次怎么办」三段渲染。
     * 模型挂了会走本地兜底（source === "local"），标题里标出来，别冒充 AI 的话。
     */
    function renderPostgame(pg) {
      if (!els.postgameCard) return;
      if (!pg || pg.mode !== "postgame") {
        els.postgameCard.classList.remove("loading");
        if (!els.postgameCard.hidden) {
          els.postgameCard.hidden = true;
          els.postgameBody.innerHTML = "";
        }
        return;
      }
      els.postgameCard.hidden = false;
      els.postgameCard.classList.toggle("loading", pg.status === "loading");
      if (pg.status === "loading") {
        els.postgameTitle.textContent = "局后复盘 · 回看中...";
        els.postgameBody.innerHTML = `<div class="postgame-hint">正在回看这局的关键回合…</div>`;
        return;
      }
      const resultZh = pg.result === "win" ? "胜" : pg.result === "loss" ? "负" : pg.result === "tie" ? "平" : "";
      const srcTag = pg.source === "local" ? " · 本地" : "";
      const sec = pg.latencyMs != null ? ` (${(Number(pg.latencyMs) / 1000).toFixed(1)}s)` : "";
      els.postgameTitle.textContent = `局后复盘${resultZh ? ` · ${resultZh}` : ""}${srcTag}${sec}`;
      const items = Array.isArray(pg.items) ? pg.items : [];
      // 稳健亮点（D55）：主进程已把习惯码翻成短标签（词表只在 core 的 habitMemory 里），
      // 这里只负责排版；没有命中就整块不渲染，不占位。
      const highlights = (Array.isArray(pg.highlights) ? pg.highlights : []).filter(Boolean);
      const highlightHtml = highlights.length
        ? `<div class="postgame-highlights">${highlights
            .map((label) => `<span class="postgame-highlight">${esc(label)}</span>`)
            .join("")}</div>`
        : "";
      els.postgameBody.innerHTML =
        highlightHtml +
        (items.length
          ? items
              .map(
                (it) =>
                  `<div class="postgame-item">` +
                  `<span class="postgame-turn" data-pad="${pad2(it.turn)}">T${esc(it.turn)}</span>` +
                  `<span class="postgame-diff">${esc(it.diff)}</span>` +
                  (it.takeaway ? `<span class="postgame-takeaway">${esc(it.takeaway)}</span>` : "") +
                  `</div>`
              )
              .join("")
          : `<div class="postgame-hint">这局没抓到明显分歧</div>`);
    }

    return { renderDeckList, renderSetupDrawer, renderPostgame };
  }

  return { createPanelViews };
});
