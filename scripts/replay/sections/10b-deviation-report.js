"use strict";

const H = require("../helpers");
const { DeviationTracker, assert, evaluateBoard, fs, path } = H;

module.exports = async function (ctx) {
  const { offlineCardIdx, makeHero, devTmpDir, devLogPath, mkDevBoard, mkDevTactical, hpReport } = ctx;
  // 漏斩杀：本回合出现斩杀机会却没赢下 → 记录
  const devLethal = new DeviationTracker({ filePath: null });
  devLethal.reset();
  devLethal.onState({ board: mkDevBoard(), tactical: mkDevTactical(null, true) });
  devLethal.onState({ board: mkDevBoard({ isMyTurn: false }), tactical: null });
  const lethalLoss = devLethal.endGame({ result: "loss" });
  assert.strictEqual(lethalLoss.added, true, "错失斩杀应被记录");
  assert.deepStrictEqual(lethalLoss.record.deviations[0].kinds, ["missed_lethal"]);

  // 本回合赢下的斩杀不算漏斩杀
  const devLethalWin = new DeviationTracker({ filePath: null });
  devLethalWin.reset();
  devLethalWin.onState({ board: mkDevBoard(), tactical: mkDevTactical(null, true) });
  const lethalWin = devLethalWin.endGame({ result: "win" });
  assert.strictEqual(lethalWin.added, false, "本回合赢下的斩杀不应记成漏斩杀");
  assert.strictEqual(lethalWin.reason, "no_evaluated_turns");

  // 旧 schema（单方案对照模型）记录必须被忽略，不得污染统计
  const legacyPath = path.join(devTmpDir, "legacy.jsonl");
  fs.writeFileSync(
    legacyPath,
    `${JSON.stringify({ fingerprint: "old", deviations: [{ turn: 1, kinds: ["missed"] }] })}\n`,
    "utf8"
  );
  const legacyTracker = new DeviationTracker({ filePath: legacyPath });
  assert.strictEqual(legacyTracker.records.length, 0, "无 schema 的旧记录不得进入统计");

  // 落盘为 JSONL 并可重新加载
  const devReload = new DeviationTracker({ filePath: devLogPath });
  assert.strictEqual(devReload.records.length, 2, "偏差记录应以 JSONL 持久化并可重载");
  assert.strictEqual(devReload.getReport().games, 2);

  // 留手胜率必须带样本门槛：两侧各 5 局才给结论。
  // 反例（3 局全输 → 0% vs 0%）在真实数据上出现过，那种数字不能当结论展示。
  assert.strictEqual(hpReport.heldMana.minGamesPerSide, 5, "样本门槛必须是 5 局");
  assert.strictEqual(
    hpReport.heldMana.sampleSufficient,
    false,
    "1 局留手样本远不够，不得声称有结论"
  );
  assert.strictEqual(hpReport.heldMana.gamesWithoutHold, 0);

  const heldSamplePath = path.join(devTmpDir, "held-sample.jsonl");
  const mkHeldRec = (i, withHold, result) =>
    JSON.stringify({
      schema: 2,
      fingerprint: `seed:held-${i}`,
      dateKey: "2026-12-08",
      timestamp: 1796700000000 + i,
      deckName: "样本测试",
      result,
      evaluatedTurns: 5,
      deviatedTurns: 0,
      deviations: [],
      heldManaTurns: withHold
        ? [{ turn: 3, mana: 10, manaLeft: 6, suggested: [], played: [], heroPowerUsed: false }]
        : [],
    });
  const heldLines = [];
  for (let i = 0; i < 5; i++) heldLines.push(mkHeldRec(i, true, "win"));
  for (let i = 5; i < 10; i++) heldLines.push(mkHeldRec(i, false, "loss"));
  fs.writeFileSync(heldSamplePath, `${heldLines.join("\n")}\n`, "utf8");
  const heldSampleReport = new DeviationTracker({ filePath: heldSamplePath }).getReport();
  assert.strictEqual(heldSampleReport.heldMana.gamesWithHold, 5);
  assert.strictEqual(heldSampleReport.heldMana.gamesWithoutHold, 5);
  assert.strictEqual(
    heldSampleReport.heldMana.sampleSufficient,
    true,
    "两侧各 5 局应判定样本足够"
  );
  assert.strictEqual(heldSampleReport.heldMana.winrateWithHold, 100, "5 胜 0 负 → 100%");
  assert.strictEqual(heldSampleReport.heldMana.winrateWithoutHold, 0, "0 胜 5 负 → 0%");
  fs.rmSync(devTmpDir, { recursive: true, force: true });

  // 10C: planTurnPlay 必须回传结构化 plan 供对齐使用
  const planBoard = {
    active: true,
    isMyTurn: true,
    availableMana: 4,
    friendlyHero: makeHero(64, 30, 0, 0),
    opponentHero: makeHero(66, 30, 0, 0),
    friendlyHeroPower: { id: 69, cardId: "HERO_08bp", cost: 2, exhausted: true },
    friendlyMinions: [],
    opponentMinions: [],
    friendlyHand: [{ id: 401, cardId: "CORE_CS2_029", cost: 4, cardType: "SPELL" }],
    handCount: 1,
  };
  const planTactical = evaluateBoard(planBoard, { cardIdIndex: offlineCardIdx });
  const structuredPlan = planTactical.playSuggestion.plan;
  assert.ok(Array.isArray(structuredPlan.plays), "playSuggestion.plan.plays 必须是数组");
  assert.strictEqual(structuredPlan.plays[0].cardId, "CORE_CS2_029");
  assert.strictEqual(structuredPlan.plays[0].cost, 4);
  assert.strictEqual(structuredPlan.useCoin, false);
  assert.ok(Array.isArray(structuredPlan.tradeSteps));
  assert.ok(
    planTactical.playSuggestion.summary && planTactical.playSuggestion.steps.length > 0,
    "结构化 plan 不能破坏原有 summary/steps 文案输出"
  );
  console.log("  [PASS] 出牌事件过滤 + 四类偏差 + 留手风格标记 + 召唤失调豁免 + 漏斩杀 + JSONL 持久化 + 结构化 plan");

};
