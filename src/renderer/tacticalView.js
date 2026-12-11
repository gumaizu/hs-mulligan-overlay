"use strict";

/**
 * 战术横幅 / 姿态 / 斩杀摘要 / 步骤抽屉渲染（D53）。
 *
 * 这块自己持有三个只在横幅内有意义的状态：最近一次 `tactical`、步骤是否展开、
 * 最近一次教练状态（AI 教练按钮的显隐依赖它）。入口只负责把状态喂进来，
 * 不再需要知道「必斩时姿态要让位」这类规则。
 */
(function (root, factory) {
  const exported = factory();
  if (typeof module === "object" && module.exports) module.exports = exported;
  else root.HsTacticalView = exported;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function createTacticalView({ els, format, syncHeight }) {
    const { esc, pad2 } = format;

    let latestTactical = null;
    let latestAiCoach = null;
    let tacticalStepsOpen = false;

    function syncAiCoachBtn(coach) {
      latestAiCoach = coach || latestAiCoach;
      const c = latestAiCoach;
      const tac = latestTactical;
      const enabled = !c || c.enabled !== false;
      els.aiCoachBtn.hidden = !tac || !tac.active || !tac.isMyTurn || Boolean(tac.hasLethal) || !enabled;
      els.aiCoachBtn.textContent = c && c.status === "loading" ? "思考中..." : "AI教练";
    }

    function renderTactical(tac) {
      latestTactical = tac || null;
      if (!tac || !tac.active || !tac.isMyTurn) {
        els.miniTacticalBadge.hidden = true;
        els.miniTacticalBadge.classList.remove("lethal", "suggest");
        els.tacticalBar.hidden = true;
        els.tacticalBar.classList.remove("lethal");
        els.tacticalPosture.hidden = true;
        els.tacticalPosture.textContent = "";
        els.tacticalStepsBox.hidden = true;
        els.tacticalStepsBox.classList.remove("suggest");
        els.tacticalStepsToggle.classList.remove("suggest");
        els.aiCoachBtn.hidden = true;
        tacticalStepsOpen = false;
        syncHeight();
        return;
      }

      const millWarn = (tac.warnings || []).find((w) => w.code === "mill_risk");
      const miniWarnSuffix = millWarn ? ` · ${tac.handCount}张` : "";
      const sug = !tac.hasLethal ? tac.playSuggestion || null : null;

      els.miniTacticalBadge.hidden = false;
      els.miniTacticalBadge.classList.toggle("lethal", Boolean(tac.hasLethal));
      els.miniTacticalBadge.classList.toggle("suggest", Boolean(!tac.hasLethal && sug));
      if (tac.hasLethal) {
        els.miniTacticalBadge.textContent = `斩杀 ${tac.maxTotalDamage}/${tac.oppEffectiveHp}${miniWarnSuffix}`;
      } else if (sug) {
        const dmgPrefix = tac.boardFaceDamage > 0 ? `场攻${tac.boardFaceDamage} · ` : "";
        els.miniTacticalBadge.textContent = `${dmgPrefix}${sug.summary}${miniWarnSuffix}`;
      } else {
        els.miniTacticalBadge.textContent = `场攻 ${tac.boardFaceDamage}/${tac.oppEffectiveHp}${miniWarnSuffix}`;
      }

      els.tacticalBar.hidden = false;
      els.tacticalBar.classList.toggle("lethal", Boolean(tac.hasLethal));

      // D45 战术定调：只显示两字标签（保命/叫杀/抢血/运营），完整理由留在 Prompt 里。
      // 本地已算出必斩时红卡是主角，姿态标签让位，避免一个条上两个「叫杀」。
      const posture = tac.hasLethal ? null : tac.posture || null;
      if (posture && posture.label) {
        els.tacticalPosture.hidden = false;
        els.tacticalPosture.textContent = posture.label;
        els.tacticalPosture.dataset.posture = posture.code || "";
        els.tacticalPosture.title = posture.reason || "";
      } else {
        els.tacticalPosture.hidden = true;
        els.tacticalPosture.textContent = "";
        delete els.tacticalPosture.dataset.posture;
        els.tacticalPosture.removeAttribute("title");
      }
      if (tac.hasLethal) {
        const breakdown =
          tac.handAndPowerDamage > 0
            ? ` (场攻 ${tac.boardFaceDamage} + 手牌/技能 ${tac.handAndPowerDamage})`
            : "";
        els.tacticalSummaryText.textContent = `可斩杀 ${tac.maxTotalDamage} / 敌 ${tac.oppEffectiveHp}${breakdown}`;
      } else {
        const extra =
          tac.handAndPowerDamage > 0 ? ` · 含手牌/技能 ${tac.maxTotalDamage}` : "";
        const sugTxt = sug ? ` · ${sug.summary}` : "";
        els.tacticalSummaryText.textContent = `场攻 ${tac.boardFaceDamage} / 敌 ${tac.oppEffectiveHp}${extra}${sugTxt}`;
      }

      els.tacticalWarnings.innerHTML = (tac.warnings || [])
        .map(
          (w) =>
            `<span class="tactical-warning-chip ${esc(w.severity || "warn")}">${esc(w.label)}</span>`
        )
        .join("");

      const stepsToShow = tac.hasLethal
        ? tac.lethalSteps || []
        : sug && Array.isArray(sug.steps)
          ? sug.steps
          : [];
      const hasSteps = stepsToShow.length > 0;
      const isSuggestMode = !tac.hasLethal && Boolean(sug);

      els.tacticalStepsToggle.hidden = !hasSteps;
      els.tacticalStepsToggle.classList.toggle("suggest", isSuggestMode);
      els.tacticalStepsBox.classList.toggle("suggest", isSuggestMode);
      const coachEnabled = !latestAiCoach || latestAiCoach.enabled !== false;
      els.aiCoachBtn.hidden = Boolean(tac.hasLethal) || !coachEnabled;

      if (hasSteps) {
        if (tac.hasLethal) {
          els.tacticalStepsToggle.textContent = tacticalStepsOpen ? "收起步骤" : "查看步骤";
        } else {
          els.tacticalStepsToggle.textContent = tacticalStepsOpen ? "收起建议" : "出牌建议";
        }
        els.tacticalStepsBox.hidden = !tacticalStepsOpen;
        const contextHtml = tac.boardContext
          ? `<div class="tactical-context">${esc(tac.boardContext)}</div>`
          : "";
        const reasonHtml =
          isSuggestMode && sug.reason
            ? `<div class="tactical-reason">思路：${esc(sug.reason)}</div>`
            : "";
        els.tacticalStepsList.innerHTML =
          contextHtml +
          reasonHtml +
          stepsToShow
            .map(
              (step, i) =>
                `<div class="tactical-step-item"><span class="tactical-step-idx">${pad2(i + 1)}</span><span>${esc(step)}</span></div>`
            )
            .join("");
      } else {
        tacticalStepsOpen = false;
        els.tacticalStepsBox.hidden = true;
      }

      syncAiCoachBtn(latestAiCoach);
      syncHeight();
    }

    function setCoach(coach) {
      latestAiCoach = coach || latestAiCoach;
    }

    function getTactical() {
      return latestTactical;
    }

    function isStepsOpen() {
      return tacticalStepsOpen;
    }

    /**
     * 迷你条徽标点开时用：当前确有步骤可看才展开并重渲染。
     * @returns {boolean} 是否真的展开了
     */
    function openStepsForCurrent() {
      const tac = latestTactical;
      if (!tac) return false;
      const sug = tac.playSuggestion;
      const hasSteps =
        Boolean(tac.hasLethal) || Boolean(sug && Array.isArray(sug.steps) && sug.steps.length > 0);
      if (!hasSteps) return false;
      tacticalStepsOpen = true;
      renderTactical(tac);
      return true;
    }

    function toggleSteps() {
      tacticalStepsOpen = !tacticalStepsOpen;
      if (latestTactical) renderTactical(latestTactical);
    }

    return {
      renderTactical,
      syncAiCoachBtn,
      setCoach,
      getTactical,
      isStepsOpen,
      openStepsForCurrent,
      toggleSteps,
    };
  }

  return { createTacticalView };
});
