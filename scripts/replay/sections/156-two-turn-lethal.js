"use strict";

const { assert } = require("../helpers");
const {
  analyzeTwoTurnLethal,
  buildTwoTurnLethalLine,
} = require("../../../src/core/twoTurnLethal");
const { planCoachRequest, MODE_JUDGE, MODE_FULL } = require("../../../src/main/coachDispatch");
const { MAX_JUDGE_PROMPT } = require("../../../src/core/judgeMode");
const { MAX_PROMPT_CHARS } = require("../../../src/core/aiCoach");

/** 156. 二段斩杀（两回合叫杀）确定性估算：稳叫杀/嘲讽/武器耐久/差血联动牌库/零注入/接线。 */

const META = {
  FIREBALL: { name: "火球术", type: "SPELL", cost: 4, text: "造成6点伤害。" },
  VANILLA: { name: "白板随从", type: "MINION", cost: 3, attack: 2, text: "白板" },
};
const db = { getCardMeta: (id) => META[id] || null };

function snap(over = {}) {
  const base = {
    active: true,
    isMyTurn: true,
    turn: 6,
    mana: { avail: 0, max: 0 },
    me: {
      hp: 30,
      armor: 0,
      atk: 0,
      rem: 0,
      spellPower: 0,
      hand: [],
      minions: [],
      weapon: null,
      heroPower: null,
    },
    opp: { hp: 30, armor: 0, minions: [] },
  };
  return {
    ...base,
    ...over,
    mana: { ...base.mana, ...(over.mana || {}) },
    me: { ...base.me, ...(over.me || {}) },
    opp: { ...base.opp, ...(over.opp || {}) },
  };
}

function testSafeLethal() {
  // a) 稳叫杀：扣最高攻 1 怪后仍够杀
  const s = snap({
    mana: { avail: 2, max: 2 },
    me: {
      minions: [
        { atk: 5, hp: 5, rem: 1 },
        { atk: 3, hp: 3, rem: 1 },
      ],
    },
    opp: { hp: 6 },
  });
  const r = analyzeTwoTurnLethal(s, { tactical: { hasLethal: false } });
  assert(r && r.idealTwoTurn === 16 && r.safeTwoTurn === 6, `a) 双档总伤异常: ${JSON.stringify(r)}`);
  const line = buildTwoTurnLethalLine(s, { tactical: { hasLethal: false } });
  assert(
    line === "【二段斩杀】稳叫杀:本回合压至3血，下回合保底6(溢0，已扣最高攻1怪)",
    `a) 稳叫杀行异常: ${line}`
  );
}

function testTauntLoss() {
  // b) 嘲讽过墙损耗：4+2 场攻需用 4 攻怪清 3 血嘲讽，只余 2 打脸
  const s = snap({
    me: {
      minions: [
        { atk: 4, hp: 4, rem: 1 },
        { atk: 2, hp: 2, rem: 1 },
      ],
    },
    opp: { hp: 8, minions: [{ atk: 1, hp: 3, taunt: true }] },
  });
  const r = analyzeTwoTurnLethal(s, {});
  assert(r && r.idealTwoTurn === 8, `b) 过墙后理想总伤应为 8（无损为 12），实际: ${JSON.stringify(r)}`);
  assert(r.safeTwoTurn === 0, `b) 扣最高攻后过不了墙应为 0，实际: ${r.safeTwoTurn}`);
  const line = buildTwoTurnLethalLine(s, {});
  assert(
    line === "【二段斩杀】可叫杀(怕单解/奶):理想总伤8/保底0 vs 敌8",
    `b) 可叫杀行异常: ${line}`
  );
}

function testWeaponDurability() {
  // c) 武器耐久 2：跨两回合各 1 刀；耐久 1 只算 1 刀
  const mk = (durability) =>
    snap({
      me: { rem: 1, weapon: { atk: 3, durability } },
      opp: { hp: 6 },
    });
  const d2 = analyzeTwoTurnLethal(mk(2), {});
  assert(d2 && d2.idealTwoTurn === 6 && d2.safeTwoTurn === 6, `c) 耐久2应为6伤: ${JSON.stringify(d2)}`);
  const d1 = analyzeTwoTurnLethal(mk(1), {});
  assert(d1 && d1.idealTwoTurn === 3, `c) 耐久1应为3伤: ${JSON.stringify(d1)}`);
  const l2 = buildTwoTurnLethalLine(mk(2), {});
  assert(l2.includes("稳叫杀") && l2.includes("保底6"), `c) 耐久2应稳叫杀: ${l2}`);
  assert(buildTwoTurnLethalLine(mk(1), {}) === "", "c) 耐久1且无牌库应零注入");
}

function testDeckOuts() {
  // d) 差血联动 myDeck 直伤抽牌率
  const s = snap({
    me: { minions: [{ atk: 3, hp: 3, rem: 1 }] },
    opp: { hp: 10 },
  });
  const r = analyzeTwoTurnLethal(s, { myDeck: { cards: [{ cardId: "FIREBALL", remain: 1 }, { cardId: "VANILLA", remain: 3 }] }, db });
  assert(r && r.idealTwoTurn === 6 && r.effOppHp === 10 && r.outs === 1 && r.pct === 25, `d) 牌库直伤率异常: ${JSON.stringify(r)}`);
  const line = buildTwoTurnLethalLine(s, { myDeck: { cards: [{ cardId: "FIREBALL", remain: 1 }, { cardId: "VANILLA", remain: 3 }] }, db });
  assert(
    line === "【二段斩杀】差4血(理想总伤6 vs 敌10)；牌库直伤1张(25%)",
    `d) 差血行异常: ${line}`
  );
  const noOut = buildTwoTurnLethalLine(s, { myDeck: { cards: [{ cardId: "VANILLA", remain: 2 }] }, db });
  assert(noOut === "【二段斩杀】差4血(理想总伤6 vs 敌10)", `d) 无直伤不应带后缀: ${noOut}`);
  assert(buildTwoTurnLethalLine(s, {}) === "", "d) 无 myDeck 应零注入");
  // maxChars 截断
  const clipped = buildTwoTurnLethalLine(s, { myDeck: { cards: [{ cardId: "FIREBALL", remain: 1 }, { cardId: "VANILLA", remain: 3 }] }, db }, 12);
  assert(clipped.length === 12 && clipped.endsWith("…"), `d) maxChars 截断异常: ${clipped}`);
}

function testZeroInjection() {
  // e) 本回合已必杀 / 远离射程 / 非我方回合 → ""
  const lethalSnap = snap({
    me: { minions: [{ atk: 5, hp: 5, rem: 1 }, { atk: 3, hp: 3, rem: 1 }] },
    opp: { hp: 6 },
  });
  assert(buildTwoTurnLethalLine(lethalSnap, { tactical: { hasLethal: true } }) === "", "e) 本回合已必杀应零注入");
  const far = snap({ me: { minions: [{ atk: 2, hp: 2, rem: 1 }] }, opp: { hp: 30 } });
  assert(buildTwoTurnLethalLine(far, { myDeck: { cards: [{ cardId: "FIREBALL", remain: 4 }] }, db }) === "", "e) 远离射程应零注入");
  assert(buildTwoTurnLethalLine({ ...lethalSnap, isMyTurn: false }, {}) === "", "e) 非我方回合应零注入");
  assert(buildTwoTurnLethalLine(null, {}) === "", "e) 空盘面应零注入");
}

function testWiring() {
  // f) judge 与 full 均注入 twoTurnLine，且 Prompt 含跨回合检查准则
  const s = snap({
    mana: { avail: 2, max: 2 },
    me: {
      minions: [
        { atk: 5, hp: 5, rem: 1 },
        { atk: 3, hp: 3, rem: 1 },
      ],
    },
    opp: { hp: 6 },
  });
  const expected = "【二段斩杀】稳叫杀:本回合压至3血，下回合保底6(溢0，已扣最高攻1怪)";

  const full = planCoachRequest({
    ctx: { boardSnapshot: s, tactical: { hasLethal: false }, myDeck: { cards: [] } },
  });
  assert(full.mode === MODE_FULL, `f) 应走 full，实际 ${full.mode}`);
  assert(full.prompt.includes(expected), "f) full 模式应注入 twoTurnLine");
  assert(full.prompt.includes("跨回合节奏"), "f) full Prompt 应含跨回合节奏准则");

  const lineCompare = { primary: { id: "A" }, alternative: { id: "B" }, promptBlock: "【备选对比】A=打脸；B=解场。" };
  const judged = planCoachRequest({
    ctx: { boardSnapshot: s, tactical: { hasLethal: false }, myDeck: { cards: [] } },
    lineCompare,
  });
  assert(judged.mode === MODE_JUDGE, `f) 应走 judge，实际 ${judged.mode}`);
  assert(judged.prompt.includes(expected), "f) judge 模式应注入 twoTurnLine");
  assert(judged.prompt.includes("跨回合关键点"), "f) judge Prompt 应含跨回合检查准则");
  assert(judged.prompt.includes("watch_out"), "f) judge Prompt 应保留 watch_out 协议");
  assert(judged.prompt.includes("对手视角") && judged.prompt.length <= MAX_JUDGE_PROMPT, `f) judge Prompt 应含对手视角且不超预算: ${judged.prompt.length}/${MAX_JUDGE_PROMPT}`);
  assert(full.prompt.includes("对手视角") && full.prompt.length <= MAX_PROMPT_CHARS, `f) coach Prompt 应含对手视角且不超预算: ${full.prompt.length}/${MAX_PROMPT_CHARS}`);
}

module.exports = async function testTwoTurnLethal() {
  testSafeLethal();
  testTauntLoss();
  testWeaponDurability();
  testDeckOuts();
  testZeroInjection();
  testWiring();
  console.log("  [PASS] 二段斩杀：稳叫杀扣最高攻1怪 · 嘲讽过墙损耗 · 武器耐久2vs1 · 差血联动牌库直伤率 · 零注入 · full+judge 注入");
};
