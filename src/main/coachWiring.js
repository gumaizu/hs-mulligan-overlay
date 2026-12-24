"use strict";

/**
 * D86：教练三件套的装配（从 `main.js` 拆出，`main.js` 已顶到 20KB 红线）。
 *
 * 只做接线，不含业务判断：
 *   · 本地 7B / 云端 / 后台前瞻三个客户端（前瞻必须独立实例，避免互相 cancel）；
 *   · `CoachController` 的装配与两条回调（状态推送 / 留牌结论）。
 */

const { CoachController } = require("./coachController");
const { createCoachClients } = require("./coachClients");

/**
 * @param {object} args
 * @param {object} args.state            主进程共享状态（写 ollamaClient / cloudClient / coachController / mulliganAi）
 * @param {string} [args.userDataDir]    权重与偏好落盘目录；空串 = 纯内存
 * @param {boolean} [args.smokeTest]     冒烟模式：延迟拉长、不联网
 * @param {Function} [args.onPanelChange] 留牌结论到达后刷新面板（主进程传 `pushPanelState`）
 */
function setupCoach({ state, userDataDir = "", smokeTest = false, cloudFetch = null, onPanelChange = null } = {}) {
  const clients = createCoachClients({ configStore: state.configStore, smokeTest, cloudFetch });
  state.ollamaClient = clients.ollamaClient;
  state.cloudClient = clients.cloudClient;

  state.coachController = new CoachController({
    configStore: state.configStore,
    ollamaClient: clients.ollamaClient,
    cloudClient: clients.cloudClient,
    // D86：后台前瞻走独立客户端，绝不与出牌请求互相 cancel。
    backgroundClient: clients.backgroundClient,
    // 留牌也走独立客户端：mulligan:start 随后的空盘面守门不能掐掉留牌请求。
    mulliganClient: clients.mulliganClient,
    userDataDir,
    autoDelayMs: smokeTest ? 600000 : 200,
    discoverDelayMs: smokeTest ? 600000 : 120,
    onMulliganAdvice: (advice) => {
      state.mulliganAi = advice;
      if (typeof onPanelChange === "function") onPanelChange();
    },
    onStateChange: (coachState) => {
      if (state.windowManager) {
        state.windowManager.sendTrackerSide("player", "coach:state", coachState);
      }
      // 教练/云端异步返回时日志可能已静止，必须主动刷新贴牌条。
      if (typeof state._syncSlotStrip === "function") state._syncSlotStrip();
    },
  });

  return state.coachController;
}

module.exports = { setupCoach };
