"use strict";

const assert = require("assert");

const { packEnrichedPromptBlocks, sanitizePromptText } = require("../../../src/core/promptContextPacker");
const { annotateSimCandidates } = require("../../../src/core/turnSimCandidates");
const {
  formatCardDynamicState,
  dormantTurnsOf,
} = require("../../../src/core/cardDynamicState");
const { MAX_FREE_PROMPT_CHARS, buildFreePlanPrompt } = require("../../../src/core/freePlan");
const { maybeRunFreePlan } = require("../../../src/main/freePlanCoach");
const { PowerLogParser } = require("../../../src/core/powerParser");
const { buildBoardSnapshot } = require("../../../src/core/boardSnapshot");

/** 72. 结构化 Prompt：机制进度 / 候选分差 / 战局记忆 + 单卡权威状态 + free_plan 端到端。 */

const P = "D 15:10:00.1000000 GameState.DebugPrintPower() - ";
const O = "D 15:10:00.2000000 GameState.DebugPrintOptions() - ";

function makeSnap() {
  return {
    active: true,
    isMyTurn: true,
    turn: 11,
    displayTurn: 6,
    mana: { avail: 6, max: 6, oppMax: 5 },
    me: {
      hp: 24,
      armor: 0,
      handCount: 9,
      heroPower: { cardId: "JAIL_800hp2", name: "兹伊的力量", cost: 0, scriptDataNum1: 5 },
      hand: [
        { id: 1, cardId: "CATA_570", name: "末世特使", cost: 5, type: "M", atk: 5, hp: 5 },
        { id: 2, cardId: "BE_870", name: "癫狂元素", cost: 3, type: "M", atk: 3, hp: 3 },
        { id: 3, cardId: "CATA_489", name: "雷霆动地", cost: 2, type: "S" },
        { id: 4, cardId: "BE_013", name: "克苏恩，帝国之眼", cost: 8, base: { cost: 10 }, type: "M" },
        { id: 5, cardId: "CS2_023", name: "奥术智慧", cost: 3, type: "S" },
      ],
      minions: [
        { id: 10, pos: 1, cardId: "EDR_840T", name: "犬魔之种", atk: 0, hp: 2, dormant: true, dormantTurns: 1 },
      ],
    },
    opp: {
      classZh: "法师",
      hp: 20,
      armor: 0,
      handCount: 5,
      minions: [{ id: 20, pos: 1, cardId: "CATA_570", name: "末世特使", atk: 5, hp: 5 }],
    },
  };
}

const SIM_LINES = [
  { id: "L1", label: "A", attack: "trade", score: 92, plays: [{ name: "末世特使", cardId: "CATA_570", cost: 5 }] },
  {
    id: "L2",
    label: "B",
    attack: "trade",
    score: 68,
    plays: [
      { name: "癫狂元素", cardId: "BE_870", cost: 3 },
      { name: "雷霆动地", cardId: "CATA_489", cost: 2 },
    ],
  },
  { id: "L3", label: "C", attack: "face", score: 41, plays: [{ name: "火球术", cardId: "CS2_029", cost: 4 }] },
  // 与最优解同牌序的重复线：用于验证去重
  { id: "L1b", label: "A2", attack: "face", score: 90, plays: [{ name: "末世特使", cardId: "CATA_570", cost: 5 }] },
];

function makeExtra() {
  return {
    simResult: { lines: SIM_LINES },
    ledgerLines: "【牌库】剩10：奥术智慧x2\n【已交】我 愤怒x1｜敌 烈焰风暴x1",
    oppPlayed: [
      { name: "烈焰风暴", cardId: "CS2_032", cost: 7, count: 1 },
      { name: "寒冰箭", cardId: "CS2_024", cost: 2, count: 2 },
      { name: "大法师的睿智", cardId: "X", cost: 8, count: 2 },
    ],
    myPlayed: [
      { cardId: "BE_013T3", name: "克苏恩的凝视", turn: 5, count: 1 },
      { cardId: "BE_013T4", name: "克苏恩的仆从", turn: 5, count: 1 },
      { cardId: "CATA_570", name: "末世特使", turn: 5, count: 1 },
    ],
    myLastTurn: "末世特使(暗影#5891) D:\\Battle.net\\Hearthstone\\Logs\\Power.log",
    entities: new Map([
      [1, { cardId: "BE_013T3", zone: "GRAVEYARD", controller: 1 }],
      [2, { cardId: "BE_013T1", zone: "PLAY", controller: 2 }],
    ]),
    localPlayerId: 1,
    cardTextIndex: new Map([["CS2_032", "对所有随从造成4点伤害。"]]),
  };
}

function testPackerBlocks() {
  const snap = makeSnap();
  const extra = makeExtra();
  const res = packEnrichedPromptBlocks(snap, extra.simResult, extra);

  assert(res.mechanism.startsWith("【机制】"), "机制块缺失");
  assert(res.mechanism.includes("兆示进度:5/5") && res.mechanism.includes("满层") && res.mechanism.includes("双倍战吼"), `兆示满层提示缺失：${res.mechanism}`);
  assert(res.mechanism.includes("克苏恩组件:2/4") && res.mechanism.includes("凝视") && res.mechanism.includes("仆从"), `克苏恩组件进度缺失：${res.mechanism}`);
  assert(!res.mechanism.includes("愤怒"), "对手实体（controller=2）的克苏恩技能不得计入我方进度");
  assert(res.mechanism.includes("克苏恩减费:2费(现8费)"), `克苏恩减费缺失：${res.mechanism}`);

  assert(res.candidates.startsWith("【候选分差】"), "候选分差块缺失");
  assert(res.candidates.includes("A(92分):末世特使"), `Top1 缺失：${res.candidates}`);
  assert(res.candidates.includes("B(68分,Δ-24):癫狂元素+雷霆动地"), `Top2 分差/摘要缺失：${res.candidates}`);
  assert(res.candidates.includes("C(41分,Δ-51)"), `Top3 缺失：${res.candidates}`);
  assert(!res.candidates.includes("A2"), "同牌序重复路线应去重");

  assert(res.memory.startsWith("【战局记忆】"), "战局记忆块缺失");
  assert(res.memory.includes("敌已交:") && res.memory.includes("烈焰风暴") && res.memory.includes("大法师的睿智x2"), `敌已交关键牌缺失：${res.memory}`);
  assert(res.memory.includes("上回我方:末世特使"), `上回我方缺失：${res.memory}`);
  assert(res.memory.includes("手牌9/10防爆牌预警"), `爆牌预警缺失：${res.memory}`);
  assert(res.memory.includes("敌下回合6费") && res.memory.includes("高危清场"), `高危费用预警缺失：${res.memory}`);
  assert(res.memory.includes("休眠唤醒:犬魔之种1回合后唤醒"), `休眠唤醒预警缺失：${res.memory}`);
  assert(res.warnings.length <= 3, `预警最多 3 条，实际 ${res.warnings.length}`);

  // 去重：敌已交进入【战局记忆】后，台账行不再重复「敌 ...」
  assert(res.ledger.includes("【牌库】剩10") && res.ledger.includes("【已交】我 愤怒x1"), `台账保留项不符：${res.ledger}`);
  assert(!res.ledger.includes("敌 烈焰风暴"), "台账中的敌方段应与战局记忆去重");

  // 隐私脱敏：BattleTag 与本地路径绝不外泄
  assert(!/#\d{3,8}/.test(res.text), `输出泄露 BattleTag：${res.text}`);
  assert(!res.text.includes("Battle.net") && !res.text.includes("D:\\"), `输出泄露本地路径：${res.text}`);
  assert(res.text.includes("玩家") && res.text.includes("[路径]"), "脱敏应替换为「玩家 / [路径]」");
  assert(sanitizePromptText("对手 暗影#5891 C:/Logs/a.log /Users/me/x") === "对手 玩家 [路径] [路径]", "脱敏函数口径不符");

  // 空字段自动省略、不输出空行
  const empty = packEnrichedPromptBlocks({ active: true, me: {}, opp: {} }, null, null);
  assert.deepStrictEqual(empty.lines, [], `缺失字段不应输出任何行：${JSON.stringify(empty.lines)}`);
  assert.strictEqual(empty.text, "", "空上下文 text 必须为空串");
  assert(!res.lines.some((l) => !l.trim()), "lines 不允许包含空行");
  console.log("  [PASS] packEnrichedPromptBlocks：【机制】/【候选分差】/【战局记忆】+ 脱敏与省略");
}

function testTurnSimCandidatesDelta() {
  const ann = annotateSimCandidates({ lines: SIM_LINES }, { limit: 3 });
  assert.strictEqual(ann.length, 3, `Top3 应去重为 3 条，实际 ${ann.length}`);
  assert.strictEqual(ann[0].scoreDelta, 0, "最优解分差应为 0");
  assert.strictEqual(ann[1].scoreDelta, -24, "次优解分差应为 -24");
  assert.strictEqual(ann[2].scoreDelta, -51, "第三名分差应为 -51");
  assert.strictEqual(ann[1].summary, "癫狂元素+雷霆动地", `动作摘要不符：${ann[1].summary}`);
  assert.strictEqual(annotateSimCandidates(null).length, 0, "空推演应返回空数组");
  console.log("  [PASS] turnSimCandidates.annotateSimCandidates：scoreDelta 0/-24/-51 + 去重 + 摘要");
}

function testCardDynamicState() {
  const rushMinion = {
    pos: 2,
    dormant: true,
    dormantTurns: 1,
    rush: true,
    exhausted: true,
    canAttack: true,
    canHitFace: false,
  };
  const txt = formatCardDynamicState(rushMinion, null, null, { minion: true, total: 4 });
  assert(txt.includes("[站位:2/4]"), `站位缺失：${txt}`);
  assert(txt.includes("[休眠1回合]"), `休眠倒计时缺失：${txt}`);
  assert(txt.includes("[突袭·仅解随从]"), `突袭仅解随从缺失：${txt}`);
  assert(!txt.includes("[突袭]"), "已有突袭权限标记时不得再输出泛化 [突袭]");

  const faceTxt = formatCardDynamicState(
    { rush: true, justPlayed: true, canHitFace: true },
    null,
    null,
    { pos: 1, total: 2 }
  );
  assert(faceTxt.includes("[站位:1/2]") && faceTxt.includes("[突袭·可打脸]"), `突袭可打脸缺失：${faceTxt}`);

  // 附魔型休眠倒计时
  const dormantEnch = { dormant: true, enchantments: [{ cardId: "JAIL_850E", scriptDataNum1: 2 }] };
  assert.strictEqual(dormantTurnsOf(dormantEnch), 2, "JAIL_850E 附魔型休眠应读出 2 回合");
  assert(formatCardDynamicState(dormantEnch, null).includes("[休眠2回合]"), "附魔型休眠倒计时未渲染");

  // 不可打出锁定 + 锁手附魔原因
  const locked = formatCardDynamicState(
    { cantPlay: true, enchantments: [{ cardId: "BE_EVENT_100E" }] },
    null
  );
  assert(locked.includes("[不可打出]"), `不可打出缺失：${locked}`);
  assert(locked.includes("锁法术"), `锁手附魔原因缺失：${locked}`);
  const plainLocked = formatCardDynamicState({ cantPlay: true }, null);
  assert.strictEqual(plainLocked, "[不可打出]", `无原因时只输出 [不可打出]，实际 ${plainLocked}`);

  // 向后兼容：无新字段时旧输出一字不变
  assert.strictEqual(formatCardDynamicState({ cost: 2 }, { cost: 4 }), "2费(原4费)");
  assert.strictEqual(formatCardDynamicState({ taunt: true, divineShield: true }, {}), "[嘲讽/圣盾]");
  assert.strictEqual(formatCardDynamicState({}, null), "");
  console.log("  [PASS] cardDynamicState：站位 / 休眠倒计时 / 突袭权限 / 不可打出 + 向后兼容");
}

function testParserAuthorityIntoDynamicState() {
  const parser = new PowerLogParser();
  parser.feedLines([
    `${P}CREATE_GAME`,
    `${P}    GameEntity EntityID=1`,
    `${P}    Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]`,
    `${P}        tag=HERO_ENTITY value=68`,
    `${P}    Player EntityID=3 PlayerID=2 GameAccountId=[hi=1 lo=2]`,
    `${P}        tag=HERO_ENTITY value=69`,
    `${P}FULL_ENTITY - Creating ID=68 CardID=HERO_01`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=HERO`,
    `${P}    tag=ZONE value=PLAY`,
    `${P}    tag=HEALTH value=30`,
    `${P}FULL_ENTITY - Creating ID=69 CardID=HERO_08`,
    `${P}    tag=CONTROLLER value=2`,
    `${P}    tag=CARDTYPE value=HERO`,
    `${P}    tag=ZONE value=PLAY`,
    `${P}    tag=HEALTH value=30`,
    `${P}TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_ACTION`,
    `${P}TAG_CHANGE Entity=GameEntity tag=TURN value=7`,
    `${P}TAG_CHANGE Entity=Me#1 tag=CURRENT_PLAYER value=1`,
    `${P}TAG_CHANGE Entity=Me#1 tag=RESOURCES value=8`,
    `${P}FULL_ENTITY - Creating ID=90 CardID=CS2_029`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=SPELL`,
    `${P}    tag=COST value=4`,
    `${P}    tag=ZONE value=HAND`,
    `${P}    tag=ZONE_POSITION value=1`,
    `${P}FULL_ENTITY - Creating ID=91 CardID=BE_349t`,
    `${P}    tag=CONTROLLER value=1`,
    `${P}    tag=CARDTYPE value=MINION`,
    `${P}    tag=ZONE value=PLAY`,
    `${P}    tag=ZONE_POSITION value=2`,
    `${P}    tag=ATK value=4`,
    `${P}    tag=HEALTH value=4`,
    `${P}    tag=RUSH value=1`,
    `${P}    tag=JUST_PLAYED value=1`,
    `${P}    tag=EXHAUSTED value=1`,
    `${O}id=1`,
    `${O}  option 0 type=END_TURN mainEntity= error=NONE errorParam=`,
    `${O}  option 1 type=POWER mainEntity=[entityName=火球术 id=90 zone=HAND zonePos=1 cardId=CS2_029 player=1] error=REQ_LITERALLY_UNPLAYABLE errorParam=`,
    `${O}  option 2 type=POWER mainEntity=[entityName=震颤元素 id=91 zone=PLAY zonePos=2 cardId=BE_349t player=1] error=NONE errorParam=`,
    `${O}    target 0 entity=[entityName=吉安娜 id=69 zone=PLAY zonePos=0 cardId=HERO_08 player=2] error=NONE`,
  ]);
  parser.localPlayerId = 1;
  parser.opponentPlayerId = 2;
  parser.phase = "IN_GAME";
  parser.mainGameStarted = true;

  const snap = buildBoardSnapshot(parser.getBoardState(), {});
  const spell = snap.me.hand.find((c) => c.id === 90);
  const minion = snap.me.minions.find((m) => m.id === 91);
  assert(spell && spell.cantPlay === true, "DebugPrintOptions 必须把不可打出锁到快照");
  assert(minion && minion.canHitFace === true, "DebugPrintOptions 必须把突袭可打脸锁到快照");

  const spellTxt = formatCardDynamicState(spell, spell.base);
  assert(spellTxt.includes("[不可打出]"), `手牌权威锁定未透传：${spellTxt}`);
  const minionTxt = formatCardDynamicState(minion, null, null, { minion: true, total: 3 });
  assert(minionTxt.includes("[站位:2/3]"), `随从站位未透传：${minionTxt}`);
  assert(minionTxt.includes("[突袭·可打脸]"), `突袭权威可打脸未透传：${minionTxt}`);
  console.log("  [PASS] 6361d22 权威字段 → cardDynamicState：锁手 / 站位 / 突袭可打脸");
}

function testFreePlanEndToEnd() {
  const snap = makeSnap();
  const extra = makeExtra();
  const direct = buildFreePlanPrompt({
    boardSnapshot: snap,
    ledgerLines: extra.ledgerLines,
    cardTextIndex: extra.cardTextIndex,
    deckName: "兆示萨",
    oppArchetype: "克苏恩法",
    extraContext: extra,
  });
  assert(direct.includes("【机制】兆示进度:5/5"), "free_plan 直接构建缺【机制】");
  assert(direct.includes("【候选分差】") && direct.includes("Δ-24"), "free_plan 直接构建缺【候选分差】/Δscore");
  assert(direct.includes("【战局记忆】") && direct.includes("敌已交:") && direct.includes("防爆牌预警"), "free_plan 直接构建缺【战局记忆】");
  assert(direct.includes("【已交】我 愤怒x1") && !direct.includes("｜敌 烈焰风暴"), "free_plan 台账未与战局记忆去重");
  assert(!/#\d{3,8}/.test(direct) && !direct.includes("Battle.net"), "free_plan Prompt 泄露隐私");
  assert(direct.length <= MAX_FREE_PROMPT_CHARS, `free_plan Prompt 超预算：${direct.length}`);

  // 端到端：走 maybeRunFreePlan，捕获真正发给云端的 Prompt
  const prompts = [];
  const ctrl = {
    _runToken: 1,
    _state: { status: "idle" },
    _cache: new Map(),
    cloudClient: {
      configure() {},
      cancelInFlight() {},
      async generateFreePlan(prompt, opts) {
        prompts.push({ prompt, opts });
        return {
          ok: true,
          status: "ready",
          latencyMs: 40,
          model: "test",
          advice: { steps: [{ kind: "play", name: "末世特使", entityId: 1 }], reason: "先下核心" },
        };
      },
    },
    gamePlan: { snapshot: () => ({ anchor: "铺场抢血", triggers: [] }), promptText: () => "" },
    _emitState() {},
  };
  const ctx = {
    boardSnapshot: snap,
    tactical: { hasLethal: false },
    cardTextIndex: extra.cardTextIndex,
    deckName: "兆示萨",
    oppArchetype: "克苏恩法",
    ledgerLines: extra.ledgerLines,
    trackerSnapshot: {
      opponent: { playedCards: extra.oppPlayed },
      ledger: { myPlayed: extra.myPlayed },
    },
    entities: extra.entities,
    localPlayerId: 1,
  };
  return maybeRunFreePlan({
    ctrl,
    ctx,
    cfg: { model: "test", provider: { provider: "gemini", configured: true } },
    signature: "sig-72",
    runToken: 1,
    plan: { mode: "full" },
    anchorLines: "",
    silent: true,
    localSteps: [],
    turnSim: { lines: SIM_LINES },
  }).then((handled) => {
    assert.strictEqual(handled, true, "决胜档应接管本次请求");
    assert.strictEqual(prompts.length, 1, "应只请求云端 1 次");
    const sent = prompts[0].prompt;
    assert(sent.includes("【机制】") && sent.includes("兆示进度:5/5") && sent.includes("克苏恩组件:2/4"), "云端 Prompt 缺【机制】结构化块");
    assert(sent.includes("【候选分差】") && sent.includes("B(68分,Δ-24):癫狂元素+雷霆动地"), "云端 Prompt 缺【候选分差】分差元数据");
    assert(sent.includes("【战局记忆】") && sent.includes("敌已交:") && sent.includes("手牌9/10防爆牌预警"), "云端 Prompt 缺【战局记忆】");
    assert(sent.includes("克苏恩减费:2费(现8费)"), "云端 Prompt 缺克苏恩减费");
    assert(sent.length <= MAX_FREE_PROMPT_CHARS, `云端 Prompt 超预算：${sent.length}`);
    assert(!/#\d{3,8}/.test(sent) && !sent.includes("Battle.net"), "云端 Prompt 泄露隐私");
    console.log(`  [PASS] free_plan 端到端：结构化块进入云端 Prompt（${sent.length} 字）且脱敏`);
  });
}

async function run() {
  console.log("\n[72] Prompt 结构化信息密度升级（机制进度 / 候选分差 / 战局记忆 / 权威单卡状态）");
  testPackerBlocks();
  testTurnSimCandidatesDelta();
  testCardDynamicState();
  testParserAuthorityIntoDynamicState();
  await testFreePlanEndToEnd();
}

module.exports = run;
