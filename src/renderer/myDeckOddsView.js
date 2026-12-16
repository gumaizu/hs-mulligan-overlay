"use strict";

/**
 * 我方牌库概率的轻量入口：折叠式「粘贴卡组代码」输入框 + 状态行。
 * 独立订阅 tracker:state，不改 tracker.js；概率本身由主进程算好随牌库行推送。
 */
(function () {
  const api = window.hsOverlay;
  if (!api) return;
  if (new URLSearchParams(window.location.search).get("side") === "opponent") return;
  const $ = (id) => document.getElementById(id);
  const toggle = $("myDeckCodeToggle");
  const box = $("myDeckCodeBox");
  const input = $("myDeckCodeInput");
  const apply = $("myDeckCodeApply");
  const clearBtn = $("myDeckCodeClear");
  const status = $("myDeckCodeStatus");
  if (!toggle || !box || !input || !apply || !clearBtn || !status) return;

  // 两回合抢脸时钟提示条：挂在己方记牌面板顶部，随 tracker:state 自动显隐。
  const burnBar = document.createElement("div");
  burnBar.id = "burnClockBar";
  burnBar.className = "burn-clock-bar no-drag";
  burnBar.hidden = true;
  const panel = $("trackerViewDeck");
  const summary = $("trackerSummary");
  if (panel && summary && summary.parentNode === panel) panel.insertBefore(burnBar, summary);
  else if (panel) panel.insertBefore(burnBar, panel.firstChild || null);

  let open = false;
  let lastKey = "";

  function renderBurn(st) {
    const bc = st && st.burnClock;
    const ti = st && st.turnIntelligence;
    const lethalNow = Boolean(
      (ti && ti.lethal && (ti.lethal.lethal === true || ti.lethal.canLethal === true)) ||
        (st && st.tactical && st.tactical.hasLethal)
    );
    const show = Boolean(st && st.active && bc && bc.mode === "FACE_RACE" && !lethalNow);
    burnBar.hidden = !show;
    if (!show) return;
    const dmg = Number(bc.twoTurnTotalDamage) || 0;
    const ehp = Number(bc.enemyEffectiveHp) || 0;
    const ttd = Number(bc.turnsToDie) || 0;
    burnBar.textContent = `⚡ 两回合抢脸：可打 ${dmg} / 敌 ${ehp}（可抗 ${ttd} 轮）`;
  }

  function setOpen(next) {
    open = Boolean(next);
    box.hidden = !open;
    toggle.textContent = open ? "卡组代码 ▴" : "卡组代码 ▾";
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) setTimeout(() => input.focus(), 10);
  }

  function label(d) {
    if (!d) return "待识别｜可粘贴卡组代码";
    const total = Number(d.remainingTotal) || 0;
    const kinds = Array.isArray(d.cards) ? d.cards.length : 0;
    if (d.deckCodeValid) return `已导入卡组｜余${total}张·${kinds}种`;
    if (d.sourceMode === "archetype") return `自动匹配：${d.archetypeName || "标准构筑"}｜余${total}张·${kinds}种`;
    if (kinds) return `已揭示${kinds}种｜余${total}张`;
    return "待识别｜可粘贴卡组代码";
  }

  async function submit() {
    const code = String(input.value || "").trim();
    if (!code) return;
    apply.disabled = true;
    apply.textContent = "导入中";
    try {
      if (typeof api.setMyDeckCode === "function") await api.setMyDeckCode(code);
      status.textContent = `已提交 ${code.slice(0, 8)}…｜等待下一帧校验`;
      input.select();
    } catch {
      status.textContent = "导入失败：主进程未响应";
    } finally {
      apply.disabled = false;
      apply.textContent = "导入";
    }
  }

  toggle.addEventListener("click", () => setOpen(!open));
  apply.addEventListener("click", submit);
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") submit();
  });
  clearBtn.addEventListener("click", async () => {
    input.value = "";
    if (typeof api.clearMyDeckCode === "function") {
      try {
        await api.clearMyDeckCode();
      } catch {
        status.textContent = "清除失败：主进程未响应";
      }
    }
    status.textContent = "已清除｜恢复自动识别";
  });

  function render(st) {
    renderBurn(st);
    const d = st && st.myDeck;
    const text = label(d);
    const key = `${text}|${d && d.deckCode ? d.deckCode : ""}`;
    if (key === lastKey) return;
    lastKey = key;
    status.textContent = text;
    if (d && d.deckCode && input.value !== d.deckCode) input.value = d.deckCode;
  }

  if (typeof api.onTrackerState === "function") api.onTrackerState(render);
  if (typeof api.getTrackerState === "function") api.getTrackerState().then(render).catch(() => {});
  setOpen(false);
})();
