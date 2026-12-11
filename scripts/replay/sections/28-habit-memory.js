"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert, mkEls } = require("../helpers");

const {
  HABIT_KINDS,
  HABIT_LABELS,
  ANCHOR_TEXTS,
  ANCHOR_MIN_COUNT,
  MAX_ANCHOR_CHARS,
  detectHabits,
  detectTurnHabits,
  buildHabitAnchor,
  HabitMemory,
} = require("../../../src/core/habitMemory");
const { DeviationTracker } = require("../../../src/core/deviationTracker");
const { buildCoachPrompt, NORMAL_PROMPT_BUDGET } = require("../../../src/core/aiCoach");
const { evaluateBoard } = require("../../../src/core/tacticalEngine");
const { buildBoardSnapshot } = require("../../../src/core/boardSnapshot");
const format = require("../../../src/renderer/format");
const domRefs = require("../../../src/renderer/domRefs");
const { createPanelViews } = require("../../../src/renderer/panelViews");

/**
 * 28. D55 正向稳健习惯记忆。
 *
 * 这本账只记做对的，所以断言的重点是**克制**：
 *   同类单局只算 1 次、累计不到 2 次不许出话、锚点 ≤25 字、
 *   锚点不许把常规 Prompt 顶破预算、复盘卡没命中就整块不渲染。
 * 负面路径（失误）一律不在这里出现 —— 那是 deviationTracker 的账。
 */

function testKindsAndLabels() {
  assert(HABIT_KINDS.length === 4, "只允许四类正向习惯");
  for (const kind of HABIT_KINDS) {
    assert(Boolean(HABIT_LABELS[kind]), `${kind} 要有中文短标签`);
    assert(Boolean(ANCHOR_TEXTS[kind]), `${kind} 要有锚点文案`);
    assert(ANCHOR_TEXTS[kind].length <= MAX_ANCHOR_CHARS, `${kind} 锚点必须 <= ${MAX_ANCHOR_CHARS} 字`);
    // 锚点是「鼓励别改」不是「教学」：不许出现问号、感叹号与说教词
    assert(!/[?？!！]/.test(ANCHOR_TEXTS[kind]), `${kind} 锚点不许带问号/感叹号`);
    assert(!/应该|必须|记住|别再/.test(ANCHOR_TEXTS[kind]), `${kind} 锚点不许说教`);
  }
}

function testDetectHabits() {
  // 1) 干净斩杀：必斩 + 这回合结束 + 赢
  assert(
    detectHabits({ sawLethal: true, gameEnded: true, result: "win" }).includes("CLEAN_LETHAL"),
    "必斩且当回合赢 = 干净斩杀"
  );
  assert(
    !detectHabits({ sawLethal: true, gameEnded: false, result: "win" }).includes("CLEAN_LETHAL"),
    "赢了但不是这回合结束的，不算干净斩杀"
  );
  assert(
    !detectHabits({ sawLethal: true, gameEnded: true, result: "loss" }).includes("CLEAN_LETHAL"),
    "没赢就不算"
  );
  assert(!detectHabits({ sawLethal: true }).includes("CLEAN_LETHAL"), "缺字段按未命中处理");

  // 2) 先找牌再打：发现必须在出牌之前，且这回合确实出了牌
  assert(
    detectHabits({ sawDiscover: true, discoverBeforePlay: true, playedCount: 1 }).includes("DISCOVER_FIRST"),
    "先发现后出牌 = 先找再打"
  );
  assert(
    !detectHabits({ sawDiscover: true, discoverBeforePlay: false, playedCount: 2 }).includes("DISCOVER_FIRST"),
    "先出牌再发现不算"
  );
  assert(
    !detectHabits({ sawDiscover: true, discoverBeforePlay: true, playedCount: 0 }).includes("DISCOVER_FIRST"),
    "只发现不出牌不算"
  );

  // 3) 关键回合不盲铺：有预警 + 新下随从 ≤1 + 场面没堆起来
  assert(
    detectHabits({ keyTurnWarning: "防烈焰风暴", newMinions: 1, boardMinionsAfter: 3 }).includes(
      "RESPECTED_PLAY_AROUND"
    ),
    "有预警且没盲铺 = 防住了"
  );
  assert(
    !detectHabits({ keyTurnWarning: "防烈焰风暴", newMinions: 3, boardMinionsAfter: 4 }).includes(
      "RESPECTED_PLAY_AROUND"
    ),
    "一口气铺三个就不算"
  );
  assert(
    !detectHabits({ keyTurnWarning: "", newMinions: 0, boardMinionsAfter: 2 }).includes(
      "RESPECTED_PLAY_AROUND"
    ),
    "没预警就没有「防住」这回事"
  );

  // 4) 保命回合控场：姿态是保命且真的解掉了东西
  assert(
    detectHabits({ postureCode: "DEFEND", enemyMinionsKilled: 1 }).includes("DISCIPLINED_DEFEND"),
    "保命姿态下解掉随从 = 控场"
  );
  assert(
    !detectHabits({ postureCode: "DEFEND", enemyMinionsKilled: 0 }).includes("DISCIPLINED_DEFEND"),
    "空喊保命不算"
  );
  assert(
    !detectHabits({ postureCode: "RACE", enemyMinionsKilled: 2 }).includes("DISCIPLINED_DEFEND"),
    "抢血姿态不算保命"
  );

  // 5) 脏输入：不许抛错，空对象给空数组
  assert(Array.isArray(detectHabits()), "无参调用要给空数组");
  assert(detectHabits(null).length === 0, "null 输入给空数组");
}

function testDetectTurnHabits() {
  const turn = {
    sawLethal: true,
    sawDiscover: true,
    discoverBeforePlay: true,
    plays: [{ cardId: "A", isCoinCard: false }, { cardId: "GAME_005", isCoinCard: true }],
    postureCode: "DEFEND",
    keyTurn: true,
    minionsAtStart: 2,
    oppMinionIds: new Set(["e1", "e2"]),
    lastBoard: { friendlyMinions: [{ id: 1 }, { id: 2 }], opponentMinions: [{ id: "e1" }] },
  };
  const kinds = detectTurnHabits(turn, { gameEnded: true, result: "win" });
  assert(kinds.includes("CLEAN_LETHAL"), "openTurn 结构应能判出干净斩杀");
  assert(kinds.includes("DISCOVER_FIRST"), "币不算出牌，所以仍算先找再打");
  assert(kinds.includes("DISCIPLINED_DEFEND"), "解掉 e2 且姿态保命 = 控场");
  assert(kinds.includes("RESPECTED_PLAY_AROUND"), "有预警且新下 0 个、场面 2 个 = 没盲铺");
}

function testAnchor() {
  // 1) 累计 < 2 一律不出锚点（一次是巧合，两次才是习惯）
  const one = { counts: { DISCIPLINED_DEFEND: 1 } };
  assert(buildHabitAnchor(one, { kinds: ["DISCIPLINED_DEFEND"] }) === "", "只命中 1 次不许出话");

  // 2) 累计 >= 2 但当前场景不命中，也不出
  const two = { counts: { DISCIPLINED_DEFEND: 2 } };
  assert(buildHabitAnchor(two, { kinds: ["CLEAN_LETHAL"] }) === "", "场景不命中不许出话");
  assert(buildHabitAnchor(two, {}) === "", "没有当前场景就不出话");

  // 3) 两条都满足才出，且就是那句固定的文案
  assert(
    buildHabitAnchor(two, { kinds: ["DISCIPLINED_DEFEND"] }) === ANCHOR_TEXTS.DISCIPLINED_DEFEND,
    "累计够且场景命中才出锚点"
  );

  // 4) 多类同时命中取累计次数最高的，只给一句
  const mixed = { counts: { DISCIPLINED_DEFEND: 2, CLEAN_LETHAL: 5 } };
  const text = buildHabitAnchor(mixed, { kinds: ["DISCIPLINED_DEFEND", "CLEAN_LETHAL"] });
  assert(text === ANCHOR_TEXTS.CLEAN_LETHAL, "取次数最高的那一类");

  // 5) 脏数据：counts 缺失 / 负数 / 字符串都不许炸，也不许出话
  assert(buildHabitAnchor(null, { kinds: ["CLEAN_LETHAL"] }) === "", "无记忆不出话");
  assert(buildHabitAnchor({ counts: { CLEAN_LETHAL: -3 } }, { kinds: ["CLEAN_LETHAL"] }) === "", "负数不算数");
  assert(buildHabitAnchor({ counts: { CLEAN_LETHAL: "x" } }, { kinds: ["CLEAN_LETHAL"] }) === "", "非数字不算数");
  assert(
    buildHabitAnchor({ counts: { CLEAN_LETHAL: 2 } }, { kinds: "CLEAN_LETHAL" }).length <= MAX_ANCHOR_CHARS,
    "kinds 传错类型也不许炸"
  );
  assert(ANCHOR_MIN_COUNT === 2, "门槛写死为 2");
}

function testPersistence() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-habit-"));
  const filePath = path.join(dir, "habit-memory.json");

  // 1) 首启无文件 → 空态
  const mem = new HabitMemory({ filePath });
  assert(mem.snapshot().games === 0, "首次启动应是空态");
  assert(mem.snapshot().counts.CLEAN_LETHAL === 0, "四类计数都要初始化");

  // 2) 记一局：同类去重，落盘后新实例能读回来
  mem.recordGame(["CLEAN_LETHAL", "CLEAN_LETHAL", "DISCOVER_FIRST"], 1000);
  const snap = mem.snapshot();
  assert(snap.counts.CLEAN_LETHAL === 1, "同类单局只算 1 次");
  assert(snap.counts.DISCOVER_FIRST === 1, "不同类各算各的");
  assert(snap.lastAt.CLEAN_LETHAL === 1000, "要记最近命中时间");
  assert(snap.games === 1, "只记 1 局");

  const reload = new HabitMemory({ filePath });
  assert(reload.snapshot().counts.CLEAN_LETHAL === 1, "落盘后应能读回");
  assert(reload.snapshot().games === 1, "局数也要读回");

  // 3) 未知 kind 一律忽略（防止拼错字符串污染账本）
  reload.recordGame(["NOT_A_KIND"], 2000);
  assert(reload.snapshot().games === 1, "没命中任何合法习惯时不算一局");

  // 4) 损坏 JSON → 安全回退空态，且下次写盘能自愈
  fs.writeFileSync(filePath, "{ 这不是 JSON", "utf8");
  const broken = new HabitMemory({ filePath });
  assert(broken.snapshot().games === 0, "损坏文件回退空态");
  assert(broken.snapshot().counts.CLEAN_LETHAL === 0, "损坏文件不许带出半截数据");
  broken.recordGame(["CLEAN_LETHAL"], 3000);
  assert(new HabitMemory({ filePath }).snapshot().counts.CLEAN_LETHAL === 1, "写盘应覆盖坏文件");

  // 5) 无路径模式：只在内存里，不报错
  const memOnly = new HabitMemory({ filePath: null });
  memOnly.recordGame(["CLEAN_LETHAL"], 4000);
  assert(memOnly.snapshot().counts.CLEAN_LETHAL === 1, "无路径也要能记");
  assert(memOnly.reset().removedGames === 1, "reset 要报清掉了几局");
  assert(memOnly.snapshot().games === 0, "reset 后归零");

  fs.rmSync(dir, { recursive: true, force: true });
}

function testTrackerIntegration() {
  const mem = new HabitMemory({ filePath: null });
  const tracker = new DeviationTracker({ filePath: null, habitMemory: mem });
  const board = {
    active: true,
    isMyTurn: true,
    turn: 6,
    displayTurn: 6,
    availableMana: 3,
    friendlyHand: [],
    friendlyMinions: [{ id: 1, atk: 2, health: 2 }],
    opponentMinions: [{ id: 9, atk: 2, health: 2 }],
    opponentHero: { health: 10, damage: 0, armor: 0 },
  };
  tracker.onState({ board, tactical: { hasLethal: true, posture: { code: "DEFEND" } } });
  tracker.onDiscoverStart();
  tracker.onCardPlayed({ cardId: "X1", name: "火球术", cost: 3 });
  // 第二回合再解掉对面随从 → 保命控场
  tracker.onState({
    board: { ...board, friendlyMinions: [{ id: 1, atk: 2, health: 2 }, { id: 2 }], opponentMinions: [] },
    tactical: { hasLethal: true, posture: { code: "DEFEND" } },
  });
  const res = tracker.endGame({ result: "win", fingerprint: "g1" });
  const habits = res.habits || (res.record && res.record.habits) || [];
  assert(habits.includes("CLEAN_LETHAL"), "整链路应判出干净斩杀");
  assert(habits.includes("DISCOVER_FIRST"), "整链路应判出先找再打");
  assert(habits.includes("DISCIPLINED_DEFEND"), "整链路应判出保命控场");
  assert(new Set(habits).size === habits.length, "本局命中不许重复");
  assert(mem.snapshot().counts.CLEAN_LETHAL === 1, "习惯要落到记忆里");
  assert(mem.snapshot().games === 1, "只算一局");

  // 没有注入 habitMemory 时：不炸、只是不记账
  const bare = new DeviationTracker({ filePath: null });
  bare.onState({ board, tactical: { hasLethal: true } });
  const bareRes = bare.endGame({ result: "win" });
  assert(Boolean(bareRes), "没注入记忆也要正常结算");
}

function testPromptBudget() {
  const cardIdIndex = new Map();
  // 紧凑盘面：常规 Prompt 约 860 字，留得下一行锚点 —— 这样「注入」与「守预算」两边都测得到。
  const compactBoard = {
    turn: 4,
    displayTurn: 4,
    isMyTurn: true,
    active: true,
    availableMana: 2,
    handCount: 1,
    friendlyHero: { id: 1, health: 28, damage: 0, armor: 0, atk: 0 },
    opponentHero: { id: 2, health: 30, damage: 0, armor: 0, atk: 0 },
    friendlyMinions: [{ id: 101, atk: 2, health: 2, damage: 0, entityName: "新兵" }],
    opponentMinions: [],
    friendlyLocations: [],
    friendlyHand: [{ id: 302, cardId: "TEST_M1", cardType: "MINION", cost: 2 }],
  };
  const tac = evaluateBoard(compactBoard, { cardIdIndex });
  const snap = buildBoardSnapshot(compactBoard, { cardIdIndex });
  const base = buildCoachPrompt({ boardSnapshot: snap, tactical: tac, deckName: "法师", oppArchetype: "萨满" });
  const withAnchor = buildCoachPrompt({
    boardSnapshot: snap,
    tactical: tac,
    deckName: "法师",
    oppArchetype: "萨满",
    habitAnchor: ANCHOR_TEXTS.DISCIPLINED_DEFEND,
  });

  // 1) 常规局面绝不顶破 950
  assert(
    withAnchor.length <= NORMAL_PROMPT_BUDGET,
    `常规 Prompt 必须 <= ${NORMAL_PROMPT_BUDGET}，实际 ${withAnchor.length}`
  );
  assert(base.length <= NORMAL_PROMPT_BUDGET, "不带锚点当然也不许超");

  // 2) 有空间时必须真的注入，且只多一行
  assert(withAnchor.includes("【习惯】"), "预算够时必须注入锚点");
  assert(withAnchor.includes(ANCHOR_TEXTS.DISCIPLINED_DEFEND), "注入的是原句");
  assert(
    withAnchor.length - base.length === "【习惯】".length + ANCHOR_TEXTS.DISCIPLINED_DEFEND.length + 1,
    "锚点只多一行（含换行）"
  );

  // 3) 空间不够时宁可丢锚点：D57 把预算提到 1200 后，用「满手十张 + 长效果文本」把 base 顶到线外。
  const fatTexts = new Map();
  for (let i = 1; i <= 10; i++) {
    fatTexts.set(`TEST_S${i}`, "造成3点伤害并抽一张牌，如果你的手牌里有龙则改为造成6点伤害并抽两张牌");
  }
  const fatBoard = Object.assign({}, compactBoard, {
    handCount: 10,
    friendlyHand: Array.from({ length: 10 }, (_, i) => ({
      id: 300 + i,
      cardId: `TEST_S${i}`,
      cardType: "SPELL",
      cost: 2,
    })),
  });
  const fatTac = evaluateBoard(fatBoard, { cardIdIndex });
  const fatSnap = buildBoardSnapshot(fatBoard, { cardIdIndex });
  const fatBase = buildCoachPrompt({
    boardSnapshot: fatSnap,
    tactical: fatTac,
    deckName: "法师",
    oppArchetype: "萨满",
    cardTextIndex: fatTexts,
  });
  const fatWith = buildCoachPrompt({
    boardSnapshot: fatSnap,
    tactical: fatTac,
    deckName: "法师",
    oppArchetype: "萨满",
    cardTextIndex: fatTexts,
    habitAnchor: ANCHOR_TEXTS.DISCIPLINED_DEFEND,
  });
  const anchorLen = "【习惯】".length + ANCHOR_TEXTS.DISCIPLINED_DEFEND.length + 1;
  assert(fatBase.length + anchorLen > NORMAL_PROMPT_BUDGET, `临界夹具要足够满（实际 ${fatBase.length}）`);
  assert(fatWith.length === fatBase.length, "空间不够时锚点被丢掉，Prompt 回到原样");
  assert(!fatWith.includes("【习惯】"), "丢掉就是真丢掉，不留空行");

  // 4) 锚点必须紧跟姿态，且不抢 steps 规则的位置
  const postureIdx = withAnchor.indexOf("【战术");
  const habitIdx = withAnchor.indexOf("【习惯】");
  const stepsIdx = withAnchor.indexOf("steps 每条一句");
  assert(postureIdx >= 0 && habitIdx > postureIdx, "锚点排在姿态之后");
  assert(stepsIdx > habitIdx, "锚点不许插到 steps 规则后面");

  // 5) 空串 / 空白串等于没有这行
  const blank = buildCoachPrompt({
    boardSnapshot: snap,
    tactical: tac,
    deckName: "法师",
    oppArchetype: "萨满",
    habitAnchor: "   ",
  });
  assert(!blank.includes("【习惯】"), "空白锚点不该出现");
  assert(blank.length === base.length, "空白锚点不该改变长度");
}

function testPostgameCard() {
  const els = mkEls(domRefs.IDS);
  const view = createPanelViews({
    els,
    format,
    api: {},
    doc: { activeElement: null, getElementById: () => null },
    onDeckPicked: async () => {},
  });

  // 1) 有亮点：渲染细边框小标签
  view.renderPostgame({
    mode: "postgame",
    status: "ready",
    result: "win",
    items: [{ turn: 4, diff: "该换没换", takeaway: "先解场" }],
    highlights: ["干净斩杀", "保命控场"],
  });
  assert(els.postgameBody.innerHTML.includes("postgame-highlights"), "有亮点要有区块");
  assert(els.postgameBody.innerHTML.includes("干净斩杀"), "亮点标签要渲染");
  assert(els.postgameBody.innerHTML.includes("先解场"), "原有复盘条目不能丢");
  assert(
    els.postgameBody.innerHTML.indexOf("postgame-highlights") <
      els.postgameBody.innerHTML.indexOf("postgame-item"),
    "亮点排在复盘条目之前"
  );

  // 2) 无亮点：整块不渲染，不留空占位
  view.renderPostgame({ mode: "postgame", status: "ready", result: "loss", items: [], highlights: [] });
  assert(!els.postgameBody.innerHTML.includes("postgame-highlights"), "无亮点不许渲染区块");
  assert(els.postgameBody.innerHTML.includes("没抓到明显分歧"), "空复盘仍给兜底文案");

  // 3) 字段缺失 / 类型不对：不许炸，也不许渲染空壳
  view.renderPostgame({ mode: "postgame", status: "ready", result: "tie", items: null, highlights: null });
  assert(!els.postgameBody.innerHTML.includes("postgame-highlights"), "缺字段不许渲染区块");
  view.renderPostgame({ mode: "postgame", status: "ready", highlights: "不是数组" });
  assert(!els.postgameBody.innerHTML.includes("postgame-highlights"), "类型不对也不许炸");

  // 4) 加载态不受影响
  view.renderPostgame({ mode: "postgame", status: "loading", highlights: ["干净斩杀"] });
  assert(els.postgameTitle.textContent.includes("回看中"), "加载态标题不变");
}

module.exports = async function testHabitMemory() {
  console.log("\n=== 28. D55 正向稳健习惯记忆（四类判定 / 锚点克制 / 落盘容错 / 预算）断言 ===");
  testKindsAndLabels();
  testDetectHabits();
  testDetectTurnHabits();
  testAnchor();
  testPersistence();
  testTrackerIntegration();
  testPromptBudget();
  testPostgameCard();
  console.log("  [PASS] 四类只记正面 + 单局去重 + 累计<2 不出话 + 损坏 JSON 回退 + Prompt 预算守卫 + 复盘两态");
};
