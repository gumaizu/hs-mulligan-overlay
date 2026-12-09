"use strict";

const H = require("../helpers");
const { DeviationTracker, FIXTURES_DIR, PowerLogParser, assert, fs, os, path } = H;

module.exports = async function (ctx) {
  console.log("\n=== 10. 出牌事件与回合偏差对齐断言 (Plan D) ===");

  // 10A: parser 只把「本地玩家 HAND->PLAY/SECRET」认定为打出
  const devFixturePath = path.join(FIXTURES_DIR, "sample_play_deviation.log");
  const devLines = fs.readFileSync(devFixturePath, "utf8").split(/\r?\n/).filter(Boolean);
  const devParser = new PowerLogParser();
  const playedEvents = [];
  devParser.on("card:played", (p) => playedEvents.push(p));
  for (const line of devLines) devParser.feedLine(line);

  assert.deepStrictEqual(
    playedEvents.map((p) => p.cardId),
    ["CS2_029", "CS2_032"],
    "只有本地玩家 HAND->PLAY 才算打出：弃牌(HAND->GRAVE)与对手出牌必须排除"
  );
  assert.strictEqual(playedEvents[0].cost, 4, "打出事件必须带已知费用，供偏差判定区分真实 0 费与未上报");
  assert.strictEqual(playedEvents[0].turn, 1, "打出事件应记录 displayTurn");
  assert.strictEqual(playedEvents[1].turn, 2, "第二回合的出牌应归到 displayTurn=2");

  // 10B: 回合对齐 + 关键决策点偏差判定
  const devTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-dev-"));
  const devLogPath = path.join(devTmpDir, "deviation-log.jsonl");
  const mkDevBoard = (over = {}) => ({
    active: true,
    isMyTurn: true,
    turn: 2,
    displayTurn: 1,
    availableMana: 3,
    friendlyMinions: [],
    opponentMinions: [],
    friendlyHand: [],
    handCount: 1,
    ...over,
  });
  const mkDevTactical = (plan, hasLethal = false) => ({
    active: true,
    isMyTurn: true,
    hasLethal,
    playSuggestion: hasLethal ? null : { summary: "", steps: [], reason: "", plan },
  });

  const devTracker = new DeviationTracker({ filePath: devLogPath });
  devTracker.reset();
  devTracker.onState({
    board: mkDevBoard(),
    tactical: mkDevTactical({
      plays: [{ cardId: "CS2_029", name: "火球术", cost: 4, isHeroPower: false }],
      useCoin: false,
      tradeSteps: [],
    }),
  });
  devTracker.onState({ board: mkDevBoard({ isMyTurn: false }), tactical: null });
  const devGame1 = devTracker.endGame({ result: "loss", turns: 2, fingerprint: "seed:dev1" });
  assert.strictEqual(devGame1.added, true, "有可评估回合的对局应落盘");
  assert.strictEqual(devGame1.record.evaluatedTurns, 1);
  assert.strictEqual(devGame1.record.deviatedTurns, 1);
  assert.deepStrictEqual(
    devGame1.record.deviations[0].kinds,
    ["pass"],
    "有牌可打却完全不动 → 判为空过"
  );
  assert.deepStrictEqual(
    devGame1.record.deviations[0].missed,
    ["火球术"],
    "建议未采纳只作参考数据保留，不再计入偏差类型"
  );

  // 打满费用、按建议出牌 → 不应产生任何偏差
  devTracker.reset();
  devTracker.onState({
    board: mkDevBoard({ turn: 4, displayTurn: 2 }),
    tactical: mkDevTactical({
      plays: [{ cardId: "CS2_029", name: "火球术", cost: 4, isHeroPower: false }],
      useCoin: false,
      tradeSteps: [],
    }),
  });
  devTracker.onCardPlayed({ cardId: "CS2_029", name: "火球术", cost: 4, isCoinCard: false });
  devTracker.onState({
    board: mkDevBoard({ turn: 5, displayTurn: 3, isMyTurn: false, availableMana: 0 }),
    tactical: null,
  });
  const devGame2 = devTracker.endGame({ result: "win", turns: 6, fingerprint: "seed:dev2" });
  assert.strictEqual(devGame2.record.evaluatedTurns, 1);
  assert.strictEqual(devGame2.record.deviatedTurns, 0, "打满费用且按建议出牌不应记录偏差");

  const devReport = devTracker.getReport();
  assert.strictEqual(devReport.games, 2);
  assert.strictEqual(devReport.evaluatedTurns, 2);
  assert.strictEqual(devReport.deviatedTurns, 1);
  assert.strictEqual(devReport.deviationRate, 50);
  assert.strictEqual(devReport.byKind.pass, 1);
  assert.strictEqual(
    devReport.byKind.wasted_mana,
    undefined,
    "『剩法力没打完』已降级为风格标记，不得再出现在偏差统计里"
  );
  assert.strictEqual(
    devReport.byKind.missed,
    undefined,
    "已废弃的 missed/off_plan 类型不得再出现在统计中"
  );
  assert.strictEqual(devReport.byKind.off_plan, undefined);
  assert.strictEqual(devReport.winrate.withDev.winrate, 0, "有偏差场次胜率应按胜负单独聚合");
  assert.strictEqual(devReport.winrate.withoutDev.winrate, 100);
  assert.deepStrictEqual(devReport.topMissed[0], { name: "火球术", count: 1 });

  // 「回合结束时还剩法力」不再算偏差，只记为风格标记 heldManaTurns。
  // 实战：10 费只花 6 费剩 4（引擎自己的方案也只花 6 费）→ 未过半，不算留手。
  const devHalf = new DeviationTracker({ filePath: null });
  devHalf.reset();
  devHalf.onState({
    board: mkDevBoard({ turn: 12, displayTurn: 6, availableMana: 10, handCount: 2 }),
    tactical: mkDevTactical({
      plays: [
        { cardId: "CS2_029", name: "火球术", cost: 4, isHeroPower: false },
        { cardId: "CS2_032", name: "烈焰风暴", cost: 2, isHeroPower: false },
      ],
      useCoin: false,
      tradeSteps: [],
    }),
  });
  devHalf.onCardPlayed({ cardId: "CS2_029", name: "火球术", cost: 4, isCoinCard: false });
  devHalf.onCardPlayed({ cardId: "CS2_032", name: "烈焰风暴", cost: 2, isCoinCard: false });
  devHalf.onState({
    board: mkDevBoard({ turn: 13, displayTurn: 6, isMyTurn: false, availableMana: 4 }),
    tactical: null,
  });
  const halfGame = devHalf.endGame({ result: "loss" });
  assert.strictEqual(halfGame.record.evaluatedTurns, 1);
  assert.strictEqual(halfGame.record.deviatedTurns, 0, "剩 4/10 费不得判成偏差");
  assert.strictEqual(halfGame.record.heldManaTurns.length, 0, "剩 4/10 费（未过半）不算留手");

  // 只用英雄技能、剩 8/10 费 → 记为留手回合（不计偏差），
  // 且必须记下英雄技能已使用，否则"只点技能"与"什么都没做"在下游无法区分。
  const devHp = new DeviationTracker({ filePath: null });
  devHp.reset();
  devHp.onState({
    board: mkDevBoard({ turn: 18, displayTurn: 9, availableMana: 10, handCount: 1 }),
    tactical: mkDevTactical({
      plays: [
        { cardId: "BE_855", name: "始生怪熊", cost: 3, isHeroPower: false },
        { cardId: "HERO_06bp", name: "变形", cost: 2, isHeroPower: true },
      ],
      useCoin: false,
      tradeSteps: [],
    }),
  });
  devHp.onHeroPowerUsed();
  devHp.onState({
    board: mkDevBoard({ turn: 19, displayTurn: 9, isMyTurn: false, availableMana: 8 }),
    tactical: null,
  });
  const hpGame = devHp.endGame({ result: "loss" });
  assert.strictEqual(hpGame.record.deviatedTurns, 0, "留手是选择，不是偏差");
  assert.strictEqual(hpGame.record.heldManaTurns.length, 1, "剩 8/10 费应记为留手回合");
  assert.strictEqual(
    hpGame.record.heldManaTurns[0].heroPowerUsed,
    true,
    "英雄技能使用情况必须落盘，否则无法区分『只点技能』和『空过』"
  );

  // 空手牌 + 无英雄技能可点 → 没有可执行动作，既不算空过也不算留手
  const devEmpty = new DeviationTracker({ filePath: null });
  devEmpty.reset();
  devEmpty.onState({
    board: mkDevBoard({ availableMana: 5, handCount: 0 }),
    tactical: mkDevTactical({
      plays: [{ cardId: "CS2_029", name: "火球术", cost: 4, isHeroPower: false }],
      useCoin: false,
      tradeSteps: [],
    }),
  });
  devEmpty.onState({ board: mkDevBoard({ isMyTurn: false, availableMana: 5 }), tactical: null });
  const emptyGame = devEmpty.endGame({ result: "loss" });
  assert.strictEqual(emptyGame.record.evaluatedTurns, 1);
  assert.strictEqual(emptyGame.record.deviatedTurns, 0, "空手牌时无可执行动作，不得判成空过");
  assert.strictEqual(emptyGame.record.heldManaTurns.length, 0, "空手牌留费不算留手");

  // 留手必须在报表里单独成一栏，且与偏差率完全分开
  const hpReport = devHp.getReport();
  assert.strictEqual(hpReport.heldMana.turns, 1, "留手回合数应进入报表");
  assert.strictEqual(hpReport.heldMana.winrateWithHold, 0, "留手场次胜率按胜负单独聚合");
  assert.strictEqual(hpReport.heldMana.winrateWithoutHold, null, "没有非留手场次时胜率应为 null");
  assert.strictEqual(hpReport.deviationRate, 0, "留手不得影响偏差率");

  // 赢在自己回合：没有"对手回合开始"那一跳来关回合，只能由 endGame 关；
  // 而最后一次法力变化可能比 100ms 节流推送更晚。真实对局（任务法 seed:1936374491）：
  // 12 法力 → 花 1（已推送）→ 花 5（未推送）→ 59ms 后获胜，manaLeft 记成 11，实际 7。
  const devFinalBoard = new DeviationTracker({ filePath: null });
  devFinalBoard.reset();
  devFinalBoard.onState({
    board: mkDevBoard({ availableMana: 12, handCount: 5 }),
    tactical: mkDevTactical({
      plays: [{ cardId: "CS2_032", name: "烈焰风暴", cost: 7, isHeroPower: false }],
      useCoin: false,
      tradeSteps: [],
    }),
  });
  devFinalBoard.onCardPlayed({ cardId: "CS2_029", name: "火球术", cost: 4, isCoinCard: false });
  devFinalBoard.onState({
    board: mkDevBoard({ availableMana: 11, handCount: 4 }),
    tactical: null,
  });
  devFinalBoard.onCardPlayed({ cardId: "CS2_032", name: "烈焰风暴", cost: 7, isCoinCard: false });
  const finalBoardGame = devFinalBoard.endGame({
    result: "win",
    finalBoard: mkDevBoard({ availableMana: 7, handCount: 2, isMyTurn: true }),
  });
  assert.strictEqual(finalBoardGame.record.heldManaTurns.length, 1, "剩 7/12 仍应记为留手回合");
  assert.strictEqual(finalBoardGame.record.heldManaTurns[0].mana, 12, "回合开始法力应为 12");
  assert.strictEqual(
    finalBoardGame.record.heldManaTurns[0].manaLeft,
    7,
    "赢在自己回合时必须用最终盘面关闭回合，不得沿用上一次推送的旧盘面（真实对局误记成 11）"
  );
  // 落盘证据：这次关回合确实比上一次推送更新，事后可统计误伤次数
  assert.deepStrictEqual(
    finalBoardGame.record.boardRefresh,
    { used: true, manaFrom: 11, manaTo: 7, changed: true },
    "关回合的盘面刷新情况必须落盘"
  );
  // 正常结束（对手回合开始前就关掉）的对局没有旧盘面对比，字段应为 null
  assert.strictEqual(devGame1.record.boardRefresh, null, "非自回合结束的对局不得写入 boardRefresh");

  // 空过偏差：有可打动作却结束回合
  const devPass = new DeviationTracker({ filePath: null });
  devPass.reset();
  devPass.onState({
    board: mkDevBoard(),
    tactical: mkDevTactical({
      plays: [{ cardId: "CS2_029", name: "火球术", cost: 4, isHeroPower: false }],
      useCoin: false,
      tradeSteps: [],
    }),
  });
  devPass.onState({ board: mkDevBoard({ isMyTurn: false }), tactical: null });
  const passGame = devPass.endGame({ result: "loss" });
  assert.deepStrictEqual(
    passGame.record.deviations[0].kinds,
    ["pass"],
    "有牌可打却完全不动 → 只记空过一次，不应同时记空费"
  );

  // 换怪偏差：存在合法攻击者，却没换掉任何敌方随从
  const devTrade = new DeviationTracker({ filePath: null });
  devTrade.reset();
  const tradeBoard = mkDevBoard({
    opponentMinions: [{ id: 55, health: 2, damage: 0 }],
    friendlyMinions: [
      { id: 77, atk: 3, health: 3, justPlayed: false, exhausted: false, numAttacksThisTurn: 0 },
    ],
  });
  devTrade.onState({
    board: tradeBoard,
    tactical: mkDevTactical({
      plays: [{ cardId: "CS2_029", name: "火球术", cost: 4, isHeroPower: false }],
      useCoin: false,
      tradeSteps: ["换掉 55"],
    }),
  });
  devTrade.onCardPlayed({ cardId: "CS2_029", name: "火球术", cost: 4, isCoinCard: false });
  devTrade.onState({
    board: { ...tradeBoard, isMyTurn: false, availableMana: 0 },
    tactical: null,
  });
  const tradeGame = devTrade.endGame({ result: "loss" });
  assert.ok(
    tradeGame.record.deviations[0].kinds.includes("trade"),
    "有合法攻击者却没换怪应记为该换没换"
  );
  assert.strictEqual(tradeGame.record.deviations[0].eligibleAttackers, 1);
  assert.strictEqual(tradeGame.record.deviations[0].enemyMinionsKilled, 0);

  // 召唤失调：随从当回合打出且无冲锋/突袭 → 物理上无法攻击，绝不能判「该换没换」
  const devSick = new DeviationTracker({ filePath: null });
  devSick.reset();
  const sickBoard = mkDevBoard({
    opponentMinions: [{ id: 55, health: 2, damage: 0 }],
    friendlyMinions: [
      { id: 77, atk: 3, health: 3, justPlayed: true, exhausted: true, numAttacksThisTurn: 0 },
    ],
  });
  devSick.onState({
    board: sickBoard,
    tactical: mkDevTactical({
      plays: [{ cardId: "CS2_029", name: "火球术", cost: 4, isHeroPower: false }],
      useCoin: false,
      tradeSteps: ["换掉 55"],
    }),
  });
  devSick.onCardPlayed({ cardId: "CS2_029", name: "火球术", cost: 4, isCoinCard: false });
  devSick.onState({
    board: { ...sickBoard, isMyTurn: false, availableMana: 0 },
    tactical: null,
  });
  const sickGame = devSick.endGame({ result: "loss" });
  assert.strictEqual(
    sickGame.record.deviatedTurns,
    0,
    "召唤失调的随从不得被判为该换没换（这是真实对局里踩过的误判）"
  );
  assert.strictEqual(sickGame.record.evaluatedTurns, 1, "该回合仍应计入可评估回合数");

  // 突袭随从当回合可攻击随从，但打不了脸 —— 有合法攻击者，因此仍可判换怪
  const devRush = new DeviationTracker({ filePath: null });
  devRush.reset();
  const rushBoard = mkDevBoard({
    opponentMinions: [{ id: 55, health: 2, damage: 0 }],
    friendlyMinions: [
      { id: 88, atk: 2, health: 2, justPlayed: true, exhausted: true, rush: true, numAttacksThisTurn: 0 },
    ],
  });
  devRush.onState({
    board: rushBoard,
    tactical: mkDevTactical({
      plays: [{ cardId: "CS2_029", name: "火球术", cost: 4, isHeroPower: false }],
      useCoin: false,
      tradeSteps: ["换掉 55"],
    }),
  });
  devRush.onCardPlayed({ cardId: "CS2_029", name: "火球术", cost: 4, isCoinCard: false });
  devRush.onState({ board: { ...rushBoard, isMyTurn: false, availableMana: 0 }, tactical: null });
  const rushGame = devRush.endGame({ result: "loss" });
  assert.ok(
    rushGame.record.deviations[0].kinds.includes("trade"),
    "突袭随从当回合就能攻击，该换没换必须判出来"
  );

  // 跳币偏差：只有"跳了币却还有法力没用完"才算浪费。
  // 引擎没建议跳币 ≠ 跳币是错的——用它打出引擎没考虑到的更贵线路，是另一条方案。
  const devCoinWaste = new DeviationTracker({ filePath: null });
  devCoinWaste.reset();
  devCoinWaste.onState({
    board: mkDevBoard({ availableMana: 4, handCount: 2 }),
    tactical: mkDevTactical({
      plays: [{ cardId: "CS2_029", name: "火球术", cost: 4, isHeroPower: false }],
      useCoin: false,
      tradeSteps: [],
    }),
  });
  devCoinWaste.onCardPlayed({ cardId: "GAME_005", name: "幸运币", cost: 0, isCoinCard: true });
  devCoinWaste.onCardPlayed({ cardId: "CS2_032", name: "烈焰风暴", cost: 4, isCoinCard: false });
  devCoinWaste.onState({
    board: mkDevBoard({ isMyTurn: false, availableMana: 1 }),
    tactical: null,
  });
  const coinWasteGame = devCoinWaste.endGame({ result: "win" });
  assert.deepStrictEqual(
    coinWasteGame.record.deviations[0].kinds,
    ["coin"],
    "跳币后还剩 1 费 → 幸运币白跳"
  );
  assert.ok(
    !coinWasteGame.record.deviations[0].offPlan.includes("幸运币"),
    "幸运币不得被当成计划外卡牌"
  );
  assert.deepStrictEqual(
    coinWasteGame.record.deviations[0].offPlan,
    ["烈焰风暴"],
    "引擎没建议过的牌才算计划外"
  );

  // 实战回归：10 费 + 2 枚幸运币打出 3 费 + 9 费，剩 0 费 —— 两枚币都吃干净了，
  // 旧规则（"引擎不建议跳币"）把它误判成跳币偏差。
  const devCoinOk = new DeviationTracker({ filePath: null });
  devCoinOk.reset();
  devCoinOk.onState({
    board: mkDevBoard({ availableMana: 10, handCount: 3 }),
    tactical: mkDevTactical({
      plays: [{ cardId: "BE_855", name: "始生怪熊", cost: 3, isHeroPower: false }],
      useCoin: false,
      tradeSteps: [],
    }),
  });
  devCoinOk.onCardPlayed({ cardId: "GAME_005", name: "幸运币", cost: 0, isCoinCard: true });
  devCoinOk.onCardPlayed({ cardId: "GAME_005", name: "幸运币", cost: 0, isCoinCard: true });
  devCoinOk.onCardPlayed({ cardId: "JAIL_866", name: "致命配方", cost: 3, isCoinCard: false });
  devCoinOk.onCardPlayed({ cardId: "EDR_480", name: "戈德林", cost: 9, isCoinCard: false });
  devCoinOk.onState({
    board: mkDevBoard({ isMyTurn: false, availableMana: 0 }),
    tactical: null,
  });
  const coinOkGame = devCoinOk.endGame({ result: "loss" });
  assert.strictEqual(
    coinOkGame.record.deviatedTurns,
    0,
    "跳币把法力吃干净（12 费打满）不得判成跳币浪费"
  );

  Object.assign(ctx, { devTmpDir, devLogPath, mkDevBoard, mkDevTactical, hpReport });
};
