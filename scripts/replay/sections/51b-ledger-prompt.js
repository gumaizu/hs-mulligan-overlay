"use strict";

const {
  assert,
  TrackerEngine,
  buildCardIdIndex,
  buildDbfIdIndex,
  encodeSyntheticDeck,
} = require("../helpers");
const { buildBoardSnapshot } = require("../../../src/core/boardSnapshot");
const { buildCoachPrompt, NORMAL_PROMPT_BUDGET } = require("../../../src/core/aiCoach");
const { buildDiscoverPrompt, MAX_DISCOVER_PROMPT_CHARS } = require("../../../src/core/discoverCoach");

/**
 * 51b. D85 对局台账（下）：TrackerEngine 接线 + 出牌 / 发现两条 Prompt 注入。
 *
 * 为什么拆出来：台账本体（状态机 + 两行摘要）在 51 节，接线与 Prompt 是另一层，
 * 塞在一起会顶破 20KB 红线。口径与 51 节共用同一份实现，不重复断言。
 */

function putEntity(entities, id, cardId, zone, extra = {}) {
  entities.set(id, {
    id,
    cardId,
    cardType: extra.cardType || "SPELL",
    controller: extra.controller == null ? 1 : extra.controller,
    initialController: extra.controller == null ? 1 : extra.controller,
    zone,
    zonePos: extra.zonePos || id,
    entityName: extra.name || "",
    isCoinCard: Boolean(extra.isCoinCard),
    isCreated: Boolean(extra.isCreated),
  });
  return entities;
}

function mkBs({ mana = 5, hand = [] } = {}) {
  return buildBoardSnapshot(
    {
      active: true,
      phase: "IN_GAME",
      turn: 6,
      displayTurn: 6,
      isMyTurn: true,
      availableMana: mana,
      resources: mana,
      opponentResources: mana,
      friendlyHand: hand,
      friendlyHero: { health: 30, damage: 0, armor: 0, atk: 0 },
      opponentHero: { health: 30, damage: 0, armor: 0 },
      opponentMinions: [],
    },
    { cardIdIndex: null }
  );
}

module.exports = async function runSection51b() {
  console.log("\n=== 51b. D85 台账接线与 Prompt 注入 ===");

  // -------------------------------------------------------------------------
  // 6) TrackerEngine 集成：快照透传 + 牌库行 / 已交行 + 回溯与 IDLE 清空
  // -------------------------------------------------------------------------
  {
    const rawDbfMap = {
      "600001": ["L_AOE", "横扫", 4, "S", 0, 1, 0],
      "600002": ["L_FIRE", "火球术", 4, "S", 0, 1, 0],
      "600003": ["L_MINION", "冰风雪人", 2, "M", 0, 0, 0],
      "600004": ["O_AOE", "烈焰风暴", 7, "S", 0, 1, 0],
    };
    const cardIdIndex = buildCardIdIndex(rawDbfMap);
    const dbfIdIndex = buildDbfIdIndex(rawDbfMap);
    const deckCode = encodeSyntheticDeck({
      format: 2,
      hero: 637,
      cardsMap: new Map([
        [600001, 2],
        [600002, 2],
        [600003, 2],
      ]),
    });
    const cardTextIndex = new Map([
      ["L_AOE", "对所有敌方随从造成4点伤害。"],
      ["L_FIRE", "造成6点伤害。"],
      ["L_MINION", ""],
      ["O_AOE", "对所有敌方随从造成4点伤害。"],
    ]);

    const mkState = (turn = 4) => {
      const entities = new Map();
      putEntity(entities, 1, "HERO_01", "PLAY", { cardType: "HERO", zonePos: 0 });
      putEntity(entities, 2, "HERO_08", "PLAY", { cardType: "HERO", controller: 2, zonePos: 0 });
      putEntity(entities, 10, "L_AOE", "DECK");
      putEntity(entities, 11, "L_AOE", "DECK");
      putEntity(entities, 12, "L_FIRE", "DECK");
      putEntity(entities, 13, "L_MINION", "DECK");
      putEntity(entities, 20, "L_FIRE", "HAND");
      putEntity(entities, 30, "L_MINION", "HAND");
      // 对手已经在场上的一张群解：从对手已出牌口径直接进「已交」
      putEntity(entities, 40, "O_AOE", "PLAY", { controller: 2 });
      return {
        phase: "IN_GAME",
        ignoredMode: false,
        turn,
        displayTurn: turn,
        localPlayerId: 1,
        players: new Map([
          [1, { playerId: 1, heroEntityId: 1, isCurrentPlayer: true }],
          [2, { playerId: 2, heroEntityId: 2, isCurrentPlayer: false }],
        ]),
        entities,
        friendlyClassZh: "法师",
        opponentClassZh: "法师",
        oppDiscardCount: 0,
      };
    };

    const engine = new TrackerEngine();
    assert(
      engine.setInitialDeckFromCode(deckCode, { dbfIdIndex, deckName: "测试法" }) === true,
      "合成卡组应能解码"
    );

    const state = mkState(4);
    const snap1 = engine.buildSnapshot({ parserState: state, cardIdIndex, dbfIdIndex, cardTextIndex });
    assert(snap1.player.deckCount === 4, `首帧牌库应为 4，实际 ${snap1.player.deckCount}`);
    assert(snap1.ledger.mode === "deck", "有初始卡组时台账应为 deck 模式");
    assert(snap1.ledger.myPlayedTotal === 0, "首帧不该有已出牌");
    assert(snap1.ledger.lines.deck.includes("【牌库】剩4："), `牌库行不符：${snap1.ledger.lines.deck}`);
    assert(snap1.ledger.lines.deck.includes("横扫x2"), `牌库行应点出横扫：${snap1.ledger.lines.deck}`);
    assert(snap1.ledger.lines.deck.includes("火球术x1"), `另一张火球还在库里：${snap1.ledger.lines.deck}`);
    assert(snap1.ledger.lines.played.includes("敌 烈焰风暴x1"), `已交行应带对手群解：${snap1.ledger.lines.played}`);

    // 抽到第二张火球：牌库 4 → 3，火球剩余归零（抽上来就不再是「牌库里还剩」）
    const state2 = mkState(5);
    putEntity(state2.entities, 12, "L_FIRE", "HAND");
    const snap2 = engine.buildSnapshot({ parserState: state2, cardIdIndex, dbfIdIndex, cardTextIndex });
    assert(snap2.player.deckCount === 3, `抽牌后牌库应为 3，实际 ${snap2.player.deckCount}`);
    assert(!snap2.ledger.lines.deck.includes("火球术"), `火球已抽干，不该再出现在牌库行：${snap2.ledger.lines.deck}`);
    assert(snap2.ledger.myPlayedTotal === 0, "只是抽到手里，还不算打出");

    // 把抽到的火球打出去：牌库张数不变，但已交行多出我方火球
    const state3 = mkState(5);
    putEntity(state3.entities, 12, "L_FIRE", "PLAY");
    const snap3 = engine.buildSnapshot({ parserState: state3, cardIdIndex, dbfIdIndex, cardTextIndex });
    assert(snap3.ledger.myPlayedTotal === 1, `应记 1 张已出牌，实际 ${snap3.ledger.myPlayedTotal}`);
    assert(snap3.ledger.myPlayed[0].cardId === "L_FIRE", "记到的应是火球术");
    assert(snap3.ledger.lines.played.includes("我 火球术x1"), `已交行应带我方火球：${snap3.ledger.lines.played}`);
    assert(
      snap3.ledger.lines.text === `${snap3.ledger.lines.deck}\n${snap3.ledger.lines.played}`,
      "text 应是两行按顺序拼接"
    );

    // 回溯：回合倒退 → 台账清零（牌库剩余量仍按当前实体算）
    const snap4 = engine.buildSnapshot({
      parserState: mkState(2),
      cardIdIndex,
      dbfIdIndex,
      cardTextIndex,
    });
    assert(snap4.ledger.myPlayedTotal === 0, `回溯后已出牌应清零，实际 ${snap4.ledger.myPlayedTotal}`);

    // 非对局：快照带空形状，不抛错
    const idleState = mkState(9);
    idleState.phase = "IDLE";
    const idle = engine.buildSnapshot({ parserState: idleState, cardIdIndex, dbfIdIndex, cardTextIndex });
    assert(idle.active === false, "IDLE 应返回 inactive 快照");
    assert(idle.ledger.lines.text === "", "IDLE 的台账行必须为空");
    assert(idle.ledger.myPlayedTotal === 0, "IDLE 的已出牌必须清零");

    // 无初始卡组：降级成「已知牌」，绝不报错
    const degraded = new TrackerEngine();
    const seenSnap = degraded.buildSnapshot({ parserState: mkState(3), cardIdIndex, cardTextIndex });
    assert(seenSnap.ledger.mode === "seen", "没有初始卡组时台账应降级为 seen");
    assert(seenSnap.ledger.lines.deck.startsWith("【已知牌】"), `降级牌库行不符：${seenSnap.ledger.lines.deck}`);
    assert(!seenSnap.ledger.lines.deck.includes("剩"), "降级行不得出现「剩 N 张」这种确定性措辞");
    console.log("  [PASS] TrackerEngine 快照透传：抽牌扣库 / 打出计次 / 回溯与 IDLE 清空 / 无卡组降级");
  }

  // -------------------------------------------------------------------------
  // 7) 出牌 Prompt 注入：位置在【手牌】之后、【备选】之前
  // -------------------------------------------------------------------------
  {
    const boardSnapshot = mkBs({ hand: [{ id: 1, cardId: "T_FIRE", cost: 4, entityName: "火球术" }] });
    const ledgerLines = "【牌库】剩3：横扫x2 冰风雪人x1\n【已交】我 火球术x1｜敌 烈焰风暴x1";
    const withLedger = buildCoachPrompt({ boardSnapshot, deckName: "控制法", ledgerLines });
    const without = buildCoachPrompt({ boardSnapshot, deckName: "控制法" });

    assert(withLedger.includes("【牌库】剩3"), "出牌 Prompt 应带牌库行");
    assert(withLedger.includes("【已交】"), "出牌 Prompt 应带已交行");
    assert(
      withLedger.indexOf("【手牌】") < withLedger.indexOf("【牌库】"),
      "台账必须排在【手牌】之后"
    );
    assert(
      withLedger.indexOf("【已交】") < withLedger.indexOf("【备选】"),
      "台账必须排在【备选】之前"
    );
    assert(!without.includes("【牌库】"), "没有台账时不得出现空行");
    assert(withLedger.length <= NORMAL_PROMPT_BUDGET, `注入后仍不得超 1200 字，实际 ${withLedger.length}`);

    // 预算吃紧时台账先让位，steps 规则必须还在
    const heavy = buildCoachPrompt({
      boardSnapshot,
      deckName: "控制法",
      playbookHint: "按费拍怪，留解牌等对面铺场，血量低于 12 时优先解场而不是抢脸。",
      beatdownLine: "【定位】我方防守方，优先活下来",
      handReadLine: "【读牌】烈焰风暴 捏了 5 回合，手里揣着群解，铺场留后手",
      lineCompareBlock: "【备选对比】A 解场控场 / B 抢脸压血，差值：场攻 +4，手牌 -2",
      ledgerLines,
    });
    assert(heavy.includes("steps 每条一句直白操作命令"), "steps 规则永远不许被挤掉");
    assert(heavy.length <= NORMAL_PROMPT_BUDGET, `重局面也不得超 1200 字，实际 ${heavy.length}`);
    console.log("  [PASS] 出牌 Prompt：手牌后 / 备选前注入 + 空串零字数 + 超预算先让位");
  }

  // -------------------------------------------------------------------------
  // 8) 发现 Prompt 注入：位置在【场面】之后、【候选】之前
  // -------------------------------------------------------------------------
  {
    const boardSnapshot = mkBs({ hand: [{ id: 1, cardId: "T_FIRE", cost: 4, entityName: "火球术" }] });
    const candidates = [
      { index: 1, cardId: "T_AOE", name: "横扫", cost: 4, typeLabel: "法术", effect: "对所有敌方随从造成4点伤害。" },
      { index: 2, cardId: "T_HEAL", name: "治疗之触", cost: 3, typeLabel: "法术", effect: "恢复8点生命。" },
      { index: 3, cardId: "T_MINION", name: "冰风雪人", cost: 2, typeLabel: "随从", effect: "4/5" },
    ];
    const ledgerLines = "【牌库】剩3：横扫x2 冰风雪人x1\n【已交】我 火球术x1｜敌 烈焰风暴x1";
    const withLedger = buildDiscoverPrompt({ boardSnapshot, candidates, deckName: "控制法", ledgerLines });
    const without = buildDiscoverPrompt({ boardSnapshot, candidates, deckName: "控制法" });

    assert(withLedger.includes("【牌库】剩3"), "发现 Prompt 应带牌库行");
    assert(withLedger.indexOf("【场面】") < withLedger.indexOf("【牌库】"), "台账必须排在【场面】之后");
    assert(withLedger.indexOf("【已交】") < withLedger.indexOf("【候选】"), "台账必须排在【候选】之前");
    assert(!without.includes("【牌库】"), "没有台账时发现 Prompt 不得多一行");
    assert(
      withLedger.length <= MAX_DISCOVER_PROMPT_CHARS,
      `发现 Prompt 不得超 ${MAX_DISCOVER_PROMPT_CHARS} 字，实际 ${withLedger.length}`
    );
    // 候选必须完整保留：台账挤掉候选就是负收益
    assert(withLedger.includes("3. [2费] 冰风雪人"), "三张候选都必须完整保留");
    console.log("  [PASS] 发现 Prompt：场面后 / 候选前注入 + 候选完整保留 + 不超 1000 字");
  }
};
