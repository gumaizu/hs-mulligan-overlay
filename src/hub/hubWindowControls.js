"use strict";

/** 无边框窗口控制：顶栏拖拽/双击最大化、F11 全屏、四枚线框按钮，全部走 lightCompass IPC。 */
(function () {
  if (typeof document === "undefined" || typeof window === "undefined") return;
  const doc = document;
  const bridge = window.lightCompass || {};
  const app = doc.querySelector(".app");
  const bar = doc.querySelector(".topbar");
  const btn = {
    full: doc.getElementById("winFullscreenBtn"),
    min: doc.getElementById("winMinimizeBtn"),
    max: doc.getElementById("winMaximizeBtn"),
    close: doc.getElementById("winCloseBtn"),
  };
  const call = (name) => {
    if (typeof bridge[name] === "function") bridge[name]();
  };
  const update = (st) => {
    const s = st || {};
    const max = Boolean(s.maximized || s.isMaximized);
    const full = Boolean(s.fullScreen || s.isFullScreen);
    if (app && typeof app.classList === "object") app.classList.toggle("win-bordered", !max && !full);
    if (btn.max && typeof btn.max.classList === "object") btn.max.classList.toggle("is-maximized", max);
    if (btn.full && typeof btn.full.classList === "object") btn.full.classList.toggle("is-maximized", full);
  };
  const binds = [
    [btn.full, "toggleFullscreenHub"],
    [btn.min, "minimizeHub"],
    [btn.max, "toggleMaximizeHub"],
    [btn.close, "closeHubToTray"],
  ];
  for (const [el, name] of binds) {
    if (el && typeof el.addEventListener === "function") el.addEventListener("click", () => call(name));
  }
  if (bar && typeof bar.addEventListener === "function") {
    bar.addEventListener("dblclick", (e) => {
      const t = e && e.target;
      if (t && typeof t.closest === "function" && t.closest("button")) return;
      call("toggleMaximizeHub");
    });
  }
  if (typeof doc.addEventListener === "function") {
    doc.addEventListener("keydown", (e) => {
      if (!e || e.key !== "F11") return;
      if (typeof e.preventDefault === "function") e.preventDefault();
      call("toggleFullscreenHub");
    });
  }
  if (typeof bridge.onWindowState === "function") bridge.onWindowState((st) => update(st));
  if (typeof bridge.getWindowState === "function") {
    try {
      const res = bridge.getWindowState();
      if (res && typeof res.then === "function") res.then((st) => update(st && st.ok !== false ? st : null)).catch(() => {});
    } catch {
      // 状态不可用时保持默认边框
    }
  }
  update({ maximized: false, fullScreen: false });
  window.__hsLightCompassWindowControls = { update };
})();
