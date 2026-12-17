"use strict";

const { assert } = require("../helpers");
const { buildSecretProbeAdvice } = require("../../../src/core/secretProbeAdvisor");
const { formatCoachContextSnippet } = require("../../../src/core/decisionIntelBridge");

const spellState = () => ({
  opp: { secretCount: 1, secretHints: [] },
  me: {
    hand: [
      { name: "关键大法术", cost: 6, type: "SPELL", isCore: true },
      { name: "一费杂牌", cost: 1, type: "SPELL" },
    ],
    minions: [],
  },
});

module.exports = async function test116SecretProbeOrder() {
  console.log("\n=== 116. 奥秘最小代价排雷顺序断言 ===");

  // ① 无奥秘：空输出，桥接保留原样（只有那条固定规则）。
  const none = buildSecretProbeAdvice({}, {});
  assert.strictEqual(none.hasSecrets, false, "no secrets flag");
  assert.deepStrictEqual(none, { hasSecrets: false, risks: [], steps: [], summary: "" }, "empty advice");
  const plain = formatCoachContextSnippet({}, [], { state: { opp: {} }, oppSecrets: [] });
  assert.strictEqual(plain, formatCoachContextSnippet({}, [], {}), "bridge unchanged");
  assert.ok(!plain.includes("奥秘排雷"), "no injection without secrets");

  // ② 法术触发候选：最低费杂牌先测，核心高费法术不得入选。
  const spell = buildSecretProbeAdvice(spellState(), {
    oppSecrets: [{ candidates: [{ cardId: "CORE_EX1_287", name: "法术反制", cost: 3 }] }],
  });
  assert.strictEqual(spell.hasSecrets, true, "spell has secrets");
  assert.deepStrictEqual(spell.risks, ["spell"], "spell risk from secretRules");
  assert.ok(spell.steps[0].includes("一费杂牌"), JSON.stringify(spell));
  assert.ok(spell.summary.includes("1费法术") && !spell.summary.includes("关键大法术"), "cheap spell picked");

  // ③ 攻击触发候选：只挑最低攻可动随从，休眠/刚上场/冻结/不能攻击全跳过。
  const atk = buildSecretProbeAdvice(
    {
      opp: { secretCount: 1, minions: [] },
      me: {
        hand: [],
        minions: [
          { name: "高攻大哥", atk: 7 },
          { name: "休眠怪", atk: 1, dormant: true },
          { name: "刚上场", atk: 1, rem: 1 },
          { name: "被冻住", atk: 1, frozen: true },
          { name: "不能动", atk: 1, canAttack: false },
          { name: "一攻杂毛", atk: 1 },
        ],
      },
    },
    { oppSecrets: [{ candidates: [{ cardId: "CORE_EX1_610", name: "爆炸陷阱" }] }] }
  );
  assert.deepStrictEqual(atk.risks, ["attack"], "attack risk from secretRules");
  assert.ok(atk.steps[0].includes("一攻杂毛"), JSON.stringify(atk));
  assert.ok(!atk.summary.includes("7攻"), "no big minion");
  // requires 复用：镜像实体要求对方场不满，场满时随从类触发应被排除。
  const fullBoard = buildSecretProbeAdvice(
    { opp: { secretCount: 1, minions: Array.from({ length: 7 }, () => ({})) }, me: {} },
    { oppSecrets: [{ candidates: [{ cardId: "CORE_EX1_294" }] }] }
  );
  assert.ok(!fullBoard.risks.includes("minion"), "requires oppBoardNotFull honored");

  // ④ 只有数量没有名单：通用保底顺序，绝不点名任何具体奥秘。
  const unknown = buildSecretProbeAdvice({ opp: { secretCount: 1, secretHints: [] }, me: {} }, {});
  assert.strictEqual(unknown.hasSecrets, true, "count-only still has secrets");
  assert.deepStrictEqual(unknown.risks, [], "no fabricated risks");
  assert.ok(unknown.summary.includes("名单未知") && unknown.summary.includes("低费法术"), JSON.stringify(unknown));
  for (const name of ["法术反制", "爆炸陷阱", "镜像实体", "寒冰屏障"]) {
    assert.ok(!unknown.summary.includes(name), `fabricated secret name: ${name}`);
  }

  // ⑤ 桥接端到端：overlayIntel 与 opts 两条上下文路径都注入恰好一行。
  const intel = { oppSecrets: [{ candidates: [{ cardId: "CORE_EX1_287", name: "法术反制" }] }], state: spellState() };
  const injected = formatCoachContextSnippet(intel, [], {});
  assert.strictEqual(injected.split("\n").filter((l) => l.includes("奥秘排雷")).length, 1, "one line only");
  assert.ok(injected.includes("一费杂牌"), JSON.stringify(injected));
  const viaOpts = formatCoachContextSnippet({}, [], { state: spellState(), oppSecrets: intel.oppSecrets });
  assert.ok(viaOpts.includes("奥秘排雷"), "opts context path");

  // ⑥ 空/畸形输入安全兜底，绝不抛错。
  for (const bad of [null, 0, "x", [], true]) {
    assert.doesNotThrow(() => buildSecretProbeAdvice(bad, null), String(bad));
    assert.strictEqual(buildSecretProbeAdvice(bad, null).summary, "", `empty on ${String(bad)}`);
  }
  const junk = buildSecretProbeAdvice({ opp: { secretCount: 1 } }, { oppSecrets: [null, 1, "x", {}] });
  assert.ok(junk.summary.startsWith("奥秘排雷"), "junk candidates stay generic");
  assert.ok(formatCoachContextSnippet(null, null, null).includes("规则:"), "bridge null safe");

  console.log("  [PASS] 无奥秘静默 / 最低费法术 / 最低攻可动随从 / requires 排除 / 名单未知保底 / 桥接注入 / 畸形兜底");
};
