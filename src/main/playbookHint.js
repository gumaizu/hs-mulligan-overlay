"use strict";

/**
 * 卡组攻略 resolver（D59）：把「当前卡组 / 手牌 / 对手职业」收成 core 需要的 context，
 * 出牌（trackerPush）与发现（parserEvents）共用同一份匹配口径。
 *
 * 只做装配，不 require electron；纯函数 `resolvePlaybookHints` 由外层注入。
 * 独立成文件是为了让 `main.js` 继续留在 20,000B 红线内（D51 起它就是硬约束）。
 */
function createPlaybookHint({ state, resolvePlaybookHints }) {
  function resolvePlaybookHint({
    boardSnapshot = null,
    deckName = "",
    deckArchetype = "",
    deckClass = "",
    oppArchetype = "",
    mode = "play",
  } = {}) {
    if (!state || !Array.isArray(state.playbooks) || state.playbooks.length === 0) return "";
    try {
      return resolvePlaybookHints(state.playbooks, {
        deckName,
        deckArchetype,
        deckClass,
        hand: (boardSnapshot && boardSnapshot.me && boardSnapshot.me.hand) || [],
        oppClass: (boardSnapshot && boardSnapshot.opp && boardSnapshot.opp.classZh) || "",
        oppArchetype,
        mode,
      });
    } catch {
      return "";
    }
  }

  return { resolvePlaybookHint };
}

module.exports = { createPlaybookHint };
