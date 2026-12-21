"use strict";

const { assert } = require("../helpers");
const { parseTutorFilter, buildTutorPromptLine } = require("../../../src/core/tutorPredictor");
const { buildCoachPrompt } = require("../../../src/core/aiCoach");
const { planCoachRequest, MODE_JUDGE, MODE_FULL } = require("../../../src/main/coachDispatch");

/** 155. 定向检索（Tutor）确定性预测：正则解析 + 牌库过滤 + 单行注入。 */

const META = {
  DINO_411: { name: "神圣布蛋者", type: "MINION", attack: 1, cost: 2, text: "战吼：抽一张攻击力为0的随从牌。" },
  CATA_565: { name: "天空之墙哨兵", type: "MINION", attack: 0, cost: 2, text: "嘲讽。战吼：兆示{0}。" },
  GIL_531: { name: "女巫的学徒", type: "MINION", attack: 0, cost: 0, mechanics: ["BATTLECRY", "TAUNT"], text: "嘲讽，战吼：随机将一张萨满祭司法术牌置入你的手牌。" },
  ZERO_B: { name: "零攻甲", type: "MINION", attack: 0, cost: 1, text: "白板" },
  ZERO_C: { name: "零攻乙", type: "MINION", attack: 0, cost: 2, text: "白板" },
  FIREBALL: { name: "火球术", type: "SPELL", cost: 4, text: "造成6点伤害。" },
  SPELL1: { name: "一费法术", type: "SPELL", cost: 1, text: "抽一张牌。" },
  SPELL3: { name: "三费法术", type: "SPELL", cost: 3, text: "造成3点伤害。" },
  DR_MINION: { name: "亡语随从", type: "MINION", attack: 2, cost: 3, mechanics: ["DEATHRATTLE"], text: "亡语：召唤一个1/1。" },
  VANILLA: { name: "白板随从", type: "MINION", attack: 2, cost: 3, text: "白板" },
  TAUNT_MINION: { name: "嘲讽随从", type: "MINION", attack: 1, cost: 2, mechanics: ["TAUNT"], text: "嘲讽。" },
  WEAPON1: { name: "一费武器", type: "WEAPON", cost: 1, attack: 1, text: "" },
  HAND_COST: { name: "费用导师", type: "MINION", cost: 3, attack: 2, text: "战吼：抽一张法力值消耗为（1）的法术牌。" },
  HAND_KW: { name: "亡语导师", type: "MINION", cost: 3, attack: 2, text: "战吼：抽一张亡语随从牌。" },
  HAND_TYPE: { name: "武器导师", type: "MINION", cost: 3, attack: 2, text: "战吼：抽一张武器牌。" },
};

const db = { getCardMeta: (id) => META[id] || null };
const snapWith = (hand) => ({ active: true, isMyTurn: true, turn: 3, mana: { avail: 4, max: 4 }, me: { hp: 30, armor: 0, hand, minions: [] }, opp: { hp: 30, armor: 0, minions: [] } });
const eggHand = () => [{ cardId: "DINO_411", name: "神圣布蛋者", cost: 2 }];

function testParse() {
  assert(parseTutorFilter("战吼：抽一张攻击力为0的随从牌。").kind === "attack", "应识别攻击力约束");
  assert(parseTutorFilter("战吼：抽一张攻击力为0的随从牌。").attack === 0, "攻击力数值应为 0");
  assert(parseTutorFilter("抽一张0点攻击力的随从牌。").attack === 0, "应识别「0点攻击力」写法");
  const cost = parseTutorFilter("战吼：抽一张法力值消耗为（1）的法术牌。");
  assert(cost.kind === "cost" && cost.cost === 1 && cost.cardType === "SPELL" && cost.op === "eq", "应识别费用约束");
  assert(parseTutorFilter("抽一张法力值消耗为(3)或以下的随从牌。").op === "lte", "应识别或以下");
  assert(parseTutorFilter("抽一张法力值消耗小于或等于（3）点的法术牌。").op === "lte", "应识别小于或等于");
  const kw = parseTutorFilter("战吼：抽一张亡语随从牌。");
  assert(kw.kind === "keyword" && kw.keyword === "亡语" && kw.mechanic === "DEATHRATTLE", "应识别关键词约束");
  const ty = parseTutorFilter("战吼：抽一张武器牌。");
  assert(ty.kind === "type" && ty.cardType === "WEAPON", "应识别类别约束");
  assert(parseTutorFilter("造成6点伤害。") === null, "非抽牌文本应返回 null");
  assert(parseTutorFilter("抽一张牌，使其法力值消耗为（1）点。") === null, "改费句不应误判为费用定向");
  assert(parseTutorFilter("抽一张牌。消灭一个2点攻击力的随从。") === null, "跨句「点攻击力」不应误判为攻击力定向");
  const atk0 = parseTutorFilter("抽一张0点攻击力的随从。");
  assert(atk0 && atk0.kind === "attack" && atk0.attack === 0, "「抽一张0点攻击力的随从」应识别为攻击力 0 定向");
}

function testAttackTutor() {
  // a) 攻击力定向：哨兵已抽走（remain 0），牌库剩 1 张 0 攻女巫的学徒
  const deck = [
    { cardId: "CATA_565", remain: 0 },
    { cardId: "GIL_531", remain: 1 },
  ];
  const line = buildTutorPromptLine(snapWith(eggHand()), { myDeck: { cards: deck }, db });
  assert(line === "【定向抽】神圣布蛋者必抽:女巫的学徒", `a) 实际: ${line}`);

  // 兼容数组 / remaining / remainCopies 形态
  const arrLine = buildTutorPromptLine(snapWith(eggHand()), { myDeck: [{ cardId: "GIL_531", count: 1 }], db });
  assert(arrLine === "【定向抽】神圣布蛋者必抽:女巫的学徒", `数组 myDeck 应兼容，实际: ${arrLine}`);
  const remLine = buildTutorPromptLine(snapWith(eggHand()), { myDeck: { remaining: [{ cardId: "GIL_531", remainCopies: 2 }] }, db });
  assert(remLine === "【定向抽】神圣布蛋者必抽:女巫的学徒", `remaining 应兼容，实际: ${remLine}`);

  // 2~3 张 → 仅抽
  const two = buildTutorPromptLine(snapWith(eggHand()), {
    myDeck: { cards: [{ cardId: "ZERO_B", remain: 1 }, { cardId: "GIL_531", remain: 1 }] },
    db,
  });
  assert(two === "【定向抽】神圣布蛋者仅抽:零攻甲/女巫的学徒", `2~3 张应输出仅抽，实际: ${two}`);

  // b) 0 张匹配 → 抽空（牌库至少 1 张查到 meta）
  const empty = buildTutorPromptLine(snapWith(eggHand()), {
    myDeck: { cards: [{ cardId: "CATA_565", remain: 0 }, { cardId: "GIL_531", remain: 0 }, { cardId: "FIREBALL", remain: 1 }] },
    db,
  });
  assert(empty === "【定向抽】神圣布蛋者抽空(无匹配)", `b) 实际: ${empty}`);
}

function testCostKeywordType() {
  // c) 费用约束：1 费法术
  const cost = buildTutorPromptLine(snapWith([{ cardId: "HAND_COST", name: "费用导师" }]), {
    myDeck: { cards: [{ cardId: "SPELL3", remain: 1 }, { cardId: "SPELL1", remain: 1 }, { cardId: "VANILLA", remain: 1 }] },
    db,
  });
  assert(cost === "【定向抽】费用导师必抽:一费法术", `c) 费用约束实际: ${cost}`);

  // c) 关键词约束：亡语
  const kw = buildTutorPromptLine(snapWith([{ cardId: "HAND_KW", name: "亡语导师" }]), {
    myDeck: { cards: [{ cardId: "VANILLA", remain: 1 }, { cardId: "DR_MINION", remain: 1 }] },
    db,
  });
  assert(kw === "【定向抽】亡语导师必抽:亡语随从", `c) 关键词约束实际: ${kw}`);

  // 类别约束：武器
  const ty = buildTutorPromptLine(snapWith([{ cardId: "HAND_TYPE", name: "武器导师" }]), {
    myDeck: { cards: [{ cardId: "FIREBALL", remain: 1 }, { cardId: "WEAPON1", remain: 1 }] },
    db,
  });
  assert(ty === "【定向抽】武器导师必抽:一费武器", `类别约束实际: ${ty}`);
}

function testZeroInjection() {
  // d) 池子 >= 4 张 → 忽略
  const wide = buildTutorPromptLine(snapWith(eggHand()), {
    myDeck: { cards: [{ cardId: "ZERO_B", remain: 1 }, { cardId: "ZERO_C", remain: 1 }, { cardId: "GIL_531", remain: 1 }, { cardId: "CATA_565", remain: 1 }] },
    db,
  });
  assert(wide === "", `d) >=4 张应返回空串，实际: ${wide}`);
  // 无 myDeck / 空牌库 / 无手牌
  assert(buildTutorPromptLine(snapWith(eggHand()), { myDeck: null, db }) === "", "无 myDeck 应零注入");
  assert(buildTutorPromptLine(snapWith(eggHand()), { myDeck: { cards: [] }, db }) === "", "空牌库应零注入");
  assert(buildTutorPromptLine(snapWith([]), { myDeck: { cards: [{ cardId: "GIL_531", remain: 1 }] }, db }) === "", "无手牌应零注入");
  assert(buildTutorPromptLine(null, { myDeck: { cards: [{ cardId: "GIL_531", remain: 1 }] }, db }) === "", "无盘面应零注入");

  // e) db 缺失 meta 安全跳过，不误报抽空
  const missing = buildTutorPromptLine(snapWith(eggHand()), { myDeck: { cards: [{ cardId: "NO_SUCH_CARD", remain: 1 }] }, db });
  assert(missing === "", `e) 缺 meta 应跳过，实际: ${missing}`);
  const noDb = buildTutorPromptLine(snapWith(eggHand()), { myDeck: { cards: [{ cardId: "GIL_531", remain: 1 }] }, db: { getCardMeta: () => null } });
  assert(noDb === "", `e) db 无数据应跳过，实际: ${noDb}`);

  // maxChars 截断
  const long = buildTutorPromptLine(snapWith([{ cardId: "HAND_COST", name: "很长的定向检索卡牌名称" }]), {
    myDeck: { cards: [{ cardId: "SPELL1", remain: 1 }] },
    db,
    maxChars: 12,
  });
  assert(long.length <= 12 && long.endsWith("…"), `maxChars 截断异常: ${long}`);
}

function testWiring() {
  const deck = { cards: [{ cardId: "GIL_531", remain: 1 }] };
  const snap = snapWith(eggHand());
  const tac = { hasLethal: false };

  // aiCoach：空 tutorLine 零字符变化；非空插入 header
  const base = buildCoachPrompt({ boardSnapshot: snap, tactical: tac, myDeck: deck });
  const empty = buildCoachPrompt({ boardSnapshot: snap, tactical: tac, myDeck: deck, tutorLine: "" });
  assert(base === empty, "空 tutorLine 不应改变 Prompt 一个字符");
  const withLine = buildCoachPrompt({ boardSnapshot: snap, tactical: tac, myDeck: deck, tutorLine: "【定向抽】神圣布蛋者必抽:女巫的学徒" });
  assert(withLine.includes("【定向抽】神圣布蛋者必抽:女巫的学徒"), "tutorLine 应进入 full Prompt");

  // dispatch full 模式透传
  const full = planCoachRequest({ ctx: { boardSnapshot: snap, tactical: tac, myDeck: deck } });
  assert(full.mode === MODE_FULL, `应走 full 模式，实际 ${full.mode}`);
  assert(full.prompt.includes("【定向抽】神圣布蛋者必抽:女巫的学徒"), "full 模式应含定向抽行");

  // dispatch judge 模式拼入 intelSnippet
  const lineCompare = { primary: { id: "A" }, alternative: { id: "B" }, promptBlock: "【备选对比】A=解场；B=打脸。" };
  const judged = planCoachRequest({ ctx: { boardSnapshot: snap, myDeck: deck }, lineCompare });
  assert(judged.mode === MODE_JUDGE, `应走 judge 模式，实际 ${judged.mode}`);
  assert(judged.prompt.includes("【定向抽】神圣布蛋者必抽:女巫的学徒"), "judge 模式应含定向抽行");
}

module.exports = async function testTutorPredictor() {
  testParse();
  testAttackTutor();
  testCostKeywordType();
  testZeroInjection();
  testWiring();
  console.log("  [PASS] 定向检索预测：攻击力/费用/类别/关键词解析 · 必抽/仅抽/抽空/零注入 · 缺失 meta 跳过 · full+judge 注入");
};
