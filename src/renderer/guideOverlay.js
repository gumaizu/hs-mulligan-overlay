"use strict";

(function () {
  const api = window.hsOverlay;
  if (!api || typeof api.onGuideFrame !== "function") return;

  const canvas = document.getElementById("guideCanvas");
  const hud = document.getElementById("guideHud");
  const badge = document.getElementById("guideStepBadge");
  const textEl = document.getElementById("guideText");
  const hintEl = document.getElementById("guideHint");
  const ctx = canvas ? canvas.getContext("2d") : null;

  let currentFrame = null;
  let rafId = 0;

  function resize() {
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function toPx(box, w, h) {
    if (!box) return null;
    const bw = box.w * w;
    const bh = box.h * h;
    return {
      cx: box.x * w,
      cy: box.y * h,
      x: box.x * w - bw / 2,
      y: box.y * h - bh / 2,
      w: bw,
      h: bh,
    };
  }

  function drawRoundBox(rect, color, pulse) {
    if (!rect || !ctx) return;
    const r = Math.min(14, rect.w * 0.16, rect.h * 0.16);
    ctx.save();
    ctx.lineWidth = 3 + pulse * 1.5;
    ctx.strokeStyle = color;
    ctx.fillStyle = color.replace("1)", "0.08)");
    ctx.shadowColor = color;
    ctx.shadowBlur = 10 + pulse * 8;
    ctx.beginPath();
    ctx.roundRect(rect.x, rect.y, rect.w, rect.h, r);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  function drawArrow(fromRect, toRect, color, phase) {
    if (!fromRect || !toRect || !ctx) return;
    const sx = fromRect.cx;
    const sy = fromRect.y + Math.min(16, fromRect.h * 0.25);
    const tx = toRect.cx;
    const ty = toRect.cy;
    const mx = (sx + tx) / 2;
    const my = Math.min(sy, ty) - Math.max(50, Math.abs(sx - tx) * 0.18);

    ctx.save();
    ctx.lineWidth = 4;
    ctx.strokeStyle = color;
    ctx.shadowColor = color;
    ctx.shadowBlur = 12;
    ctx.setLineDash([12, 8]);
    ctx.lineDashOffset = -phase * 48;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.quadraticCurveTo(mx, my, tx, ty);
    ctx.stroke();

    const angle = Math.atan2(ty - my, tx - mx);
    const headLen = 16;
    ctx.setLineDash([]);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(tx - headLen * Math.cos(angle - Math.PI / 6), ty - headLen * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(tx - headLen * Math.cos(angle + Math.PI / 6), ty - headLen * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function renderFrame(ts) {
    rafId = 0;
    if (!canvas || !ctx) return;
    resize();
    const w = window.innerWidth;
    const h = window.innerHeight;
    ctx.clearRect(0, 0, w, h);

    if (!currentFrame || !currentFrame.active) {
      if (hud) hud.hidden = true;
      return;
    }

    const pulse = 0.5 + 0.5 * Math.sin((ts || 0) / 260);
    const phase = ((ts || 0) % 1000) / 1000;
    const isAtk = currentFrame.arrowStyle === "attack";
    const mainColor = isAtk ? "rgba(249, 115, 22, 1)" : "rgba(56, 189, 248, 1)";
    const targetColor = isAtk ? "rgba(239, 68, 68, 1)" : "rgba(250, 204, 21, 1)";

    const fromPx = toPx(currentFrame.fromBox, w, h);
    const toPxBox = toPx(currentFrame.toBox, w, h);
    if (fromPx) drawRoundBox(fromPx, mainColor, pulse);
    if (toPxBox) {
      drawRoundBox(toPxBox, targetColor, pulse);
      drawArrow(fromPx, toPxBox, targetColor, phase);
    }

    if (hud) {
      hud.hidden = false;
      hud.classList.toggle("attack", isAtk);
      if (badge) badge.textContent = String(currentFrame.stepIndex || 1);
      if (textEl) textEl.textContent = currentFrame.instruction || "";
      if (hintEl) hintEl.textContent = currentFrame.hint || "";
    }

    rafId = requestAnimationFrame(renderFrame);
  }

  function applyFrame(frame) {
    currentFrame = frame || null;
    if (!currentFrame || !currentFrame.active) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (ctx && canvas) ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (hud) hud.hidden = true;
      return;
    }
    if (!rafId) rafId = requestAnimationFrame(renderFrame);
  }

  window.addEventListener("resize", resize);
  api.onGuideFrame((frame) => applyFrame(frame));
})();
