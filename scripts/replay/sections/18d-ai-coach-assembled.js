"use strict";

const { assert, PowerLogParser } = require("../helpers");
const {
  formatCardDynamicState,
  MAX_DYNAMIC_STATE_CHARS,
} = require("../../../src/core/coachContext");
const { buildCoachPrompt } = require("../../../src/core/aiCoach");
const { getCardEffectText } = require("../../../src/core/cardTextIndex");
const { buildBoardSnapshot } = require("../../../src/core/tacticalEngine");

/**
 * 18d. D39 黑暗帝国「拼装」随从解析与 Prompt 注入。
 *   三个 tag（ASSEMBLED_MINION / CRAFTABLE_SECOND_HALF_DBID / 4973）→ 实体 →
 *   快照 assembled{dbId, cardId, name} → Prompt `[拼装:组件名/效果摘要]`；
 *   缺词库时静默降级成 `[拼装]`。
 * 从 18c 拆出，守住单文件 <= 20KB 红线。
 */
module.exports = async function runSection18d({ snap, tac, cardIdIndex }) {
  // 11) 黑暗帝国「拼装」（D39）：三个 tag 落库 → 快照挂 assembled → Prompt 标注
  {
    const parser = new PowerLogParser();
    const P = "D 12:00:00.0000000 GameState.DebugPrintPower() - ";
    const lines = [
      `${P}CREATE_GAME`,
      `${P}    GameEntity EntityID=1`,
      `${P}    Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]`,
      `${P}        tag=HERO_ENTITY value=4`,
      `${P}    Player EntityID=3 PlayerID=2 GameAccountId=[hi=2 lo=2]`,
      `${P}        tag=HERO_ENTITY value=5`,
      `${P}FULL_ENTITY - Creating ID=4 CardID=HERO_08`,
      `${P}    tag=CONTROLLER value=1`,
      `${P}    tag=CARDTYPE value=HERO`,
      `${P}    tag=HEALTH value=30`,
      `${P}    tag=ZONE value=PLAY`,
      `${P}FULL_ENTITY - Creating ID=5 CardID=HERO_05`,
      `${P}    tag=CONTROLLER value=2`,
      `${P}    tag=CARDTYPE value=HERO`,
      `${P}    tag=HEALTH value=30`,
      `${P}    tag=ZONE value=PLAY`,
      // 组件实体（暮光神锤），拼装时留在 SETASIDE
      `${P}FULL_ENTITY - Creating ID=169 CardID=CORE_OG_031`,
      `${P}    tag=CONTROLLER value=1`,
      `${P}    tag=CARDTYPE value=MINION`,
      `${P}    tag=ZONE value=SETASIDE`,
      // 拼装产物（鸭妈妈）
      `${P}FULL_ENTITY - Creating ID=167 CardID=EDR_492`,
      `${P}    tag=CONTROLLER value=1`,
      `${P}    tag=CARDTYPE value=MINION`,
      `${P}    tag=COST value=4`,
      `${P}    tag=ATK value=2`,
      `${P}    tag=HEALTH value=3`,
      `${P}    tag=ZONE value=HAND`,
      `${P}    tag=ZONE_POSITION value=1`,
      `${P}TAG_CHANGE Entity=167 tag=CRAFTABLE_SECOND_HALF_DBID value=126892`,
      `${P}TAG_CHANGE Entity=167 tag=4973 value=169`,
      `${P}TAG_CHANGE Entity=167 tag=ASSEMBLED_MINION value=1`,
      `${P}TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_READY`,
      `${P}TAG_CHANGE Entity=GameEntity tag=TURN value=3`,
      `${P}TAG_CHANGE Entity=PlayerOne#1234 tag=CURRENT_PLAYER value=1`,
    ];
    for (const line of lines) parser.feedLine(line);
    parser.localPlayerId = 1;
    parser.phase = "IN_GAME";

    const bs = parser.getBoardState();
    const asm = bs.friendlyHand[0] && bs.friendlyHand[0].assembled;
    assert(
      asm && asm.dbId === 126892 && asm.componentId === 169 && asm.componentCardId === "CORE_OG_031",
      `拼装三 tag 应落到实体并带上组件 cardId，实际 ${JSON.stringify(asm)}`
    );

    // dbfId 反查：126892 → 暮光神锤
    const dbfIdx = new Map([[126892, { dbfId: 126892, cardId: "CORE_OG_031", name: "暮光神锤" }]]);
    // 文本索引按 normalizeCardId 归一（CORE_OG_031 → OG_031），与真实加载一致
    const textIdx = new Map([["OG_031", "亡语：召唤一个4/2的元素。"]]);
    const asmSnap = buildBoardSnapshot(bs, { cardIdIndex: new Map(), dbfIdIndex: dbfIdx });
    const asmCard = asmSnap.me.hand[0];
    assert(
      asmCard.assembled && asmCard.assembled.cardId === "CORE_OG_031" && asmCard.assembled.name === "暮光神锤",
      `dbfId 应反查出组件中文名，实际 ${JSON.stringify(asmCard.assembled)}`
    );
    const asmTxt = formatCardDynamicState(asmCard, asmCard.base, (id) =>
      getCardEffectText(id, textIdx)
    );
    assert(
      asmTxt.includes("[拼装:暮光神锤/亡语：召唤一个4"),
      `拼装标注应带组件名与效果摘要，实际 ${JSON.stringify(asmTxt)}`
    );
    assert(
      asmTxt.length <= MAX_DYNAMIC_STATE_CHARS,
      `拼装标注整体不得超过 ${MAX_DYNAMIC_STATE_CHARS} 字，实际 ${asmTxt.length}`
    );

    // 缺词库（没有 dbfIdIndex、组件实体也已离场）→ 静默降级成 [拼装]
    const noLibSnap = buildBoardSnapshot(bs, { cardIdIndex: new Map() });
    const noLibCard = noLibSnap.me.hand[0];
    assert(
      noLibCard.assembled && noLibCard.assembled.name === "",
      `缺词库时 assembled 仍在但名字为空，实际 ${JSON.stringify(noLibCard.assembled)}`
    );
    assert(
      formatCardDynamicState(noLibCard, noLibCard.base, () => "") === "[拼装]",
      `缺词库应静默降级成「[拼装]」，实际 ${JSON.stringify(formatCardDynamicState(noLibCard, noLibCard.base, () => ""))}`
    );

    // Prompt 级：手牌行里真的出现拼装标注
    const asmPrompt = buildCoachPrompt({
      boardSnapshot: { ...asmSnap, mana: { ...asmSnap.mana, avail: 4 } },
      tactical: tac,
      cardTextIndex: textIdx,
    });
    assert(
      asmPrompt.includes("[拼装:暮光神锤"),
      `Prompt 手牌行应带拼装标注，实际 ${asmPrompt.split("\n").find((l) => l.includes("【手牌】"))}`
    );
  }

  console.log("[18d] 通过!");
};
