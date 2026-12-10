"use strict";

const { assert } = require("../helpers");
const { buildBoardSnapshot } = require("../../../src/core/boardSnapshot");
const {
  MAX_AURA_CHARS,
  MAX_AURA_MINIONS,
  MAX_HINT_NAMES,
  pickAuraText,
  collectAuraMinions,
  buildOppEffectLine,
} = require("../../../src/core/oppEffect");
const { buildCoachPrompt } = require("../../../src/core/aiCoach");
const { buildDiscoverPrompt, MAX_DISCOVER_PROMPT_CHARS } = require("../../../src/core/discoverCoach");

/**
 * 18j. D46 敌方持续效果进 Prompt（法强 / 奥秘候选 / 光环随从）。
 *
 * 真机症状：对面挂了光环/奥秘，AI 教练只写「防下回合5费」，像是完全不知道。
 * 根因是三处都缺——`opp.spellPower` 没汇总、`secretCount` 没进 Prompt、
 * 敌方随从只有身材没有卡面文字。
 *
 * 红线：奥秘只给候选、文案固定带「未鉴定」，不许把候选写成结论。
 */

function mkBs({
  minions = [],
  oppMinions = [],
  oppHp = 30,
  oppArmor = 0,
  oppSpellPower = 0,
  mana = 4,
  isMyTurn = true,
} = {}) {
  return {
    active: true,
    phase: "IN_GAME",
    turn: 6,
    displayTurn: 6,
    isMyTurn,
    availableMana: mana,
    resources: mana,
    friendlyMinions: minions,
    friendlyHand: [],
    friendlyHero: { health: 30, damage: 0, armor: 0, atk: 0 },
    opponentMinions: oppMinions,
    opponentHero: { health: oppHp, damage: 0, armor: oppArmor },
    opponentSpellPower: oppSpellPower,
  };
}

const minion = (id, name, atk, health, cardId = "") => ({ id, entityName: name, atk, health, cardId });

/** 假词库：cardId → { text }，与 cardTextIndex 的 get 接口一致。 */
function mkTextIndex(map) {
  return { get: (id) => (map[id] ? { text: map[id] } : null) };
}

const snapOf = (bs, opts = {}) => buildBoardSnapshot(bs, { cardIdIndex: null, ...opts });

module.exports = async function runSection18j() {
  console.log("\n=== 18j. D46 敌方持续效果（法强 / 奥秘 / 光环）断言 ===");

  // -------------------------------------------------------------------------
  // 1) 法强：对手头像上的闪电徽章
  // -------------------------------------------------------------------------
  {
    const snap = snapOf(mkBs({ oppSpellPower: 2 }));
    assert(snap.opp.spellPower === 2, `快照要带出对手法强，实际 ${snap.opp.spellPower}`);
    assert(snap.me.spellPower === 0, "我方没有法强时仍为 0，不得被对手的值污染");

    const line = buildOppEffectLine({ boardSnapshot: snap });
    assert(line.includes("法强 +2"), `法强行要写 +N，实际 ${line}`);
    assert(line.includes("更疼"), "法强行要说明后果（对面解场/直伤更疼），否则 7B 不知道怎么用");
    assert(line.startsWith("【敌方持续】"), `行格式固定，实际 ${line}`);
  }

  // -------------------------------------------------------------------------
  // 2) 奥秘：只给候选、必须标「未鉴定」
  // -------------------------------------------------------------------------
  {
    const tracker = {
      opponent: {
        secretCount: 1,
        secrets: {
          active: [
            {
              entityId: 9,
              classZh: "法师",
              cost: 3,
              candidates: [{ name: "法术反制", cost: 3 }, { name: "爆炸符文", cost: 3 }],
            },
          ],
        },
      },
    };
    const snap = snapOf(mkBs({}), { trackerSnapshot: tracker });
    assert(snap.opp.secretCount === 1, "奥秘数量要带出");
    assert(
      snap.opp.secretHints.length === 2 && snap.opp.secretHints[0] === "法术反制",
      `候选名要拍平进快照，实际 ${JSON.stringify(snap.opp.secretHints)}`
    );

    const line = buildOppEffectLine({ boardSnapshot: snap });
    assert(line.includes("1 个奥秘"), `要报数量，实际 ${line}`);
    assert(line.includes("未鉴定"), "必须标「未鉴定」——日志不给 cardId，候选不是结论");
    assert(line.includes("法术反制"), "候选名要列出来，否则模型还是不知道防什么");

    // 候选超过上限时截断
    const many = {
      opponent: {
        secretCount: 3,
        secrets: {
          active: [
            { candidates: [{ name: "A" }, { name: "B" }] },
            { candidates: [{ name: "C" }, { name: "D" }] },
          ],
        },
      },
    };
    const manySnap = snapOf(mkBs({}), { trackerSnapshot: many });
    assert(
      manySnap.opp.secretHints.length === MAX_HINT_NAMES,
      `候选最多 ${MAX_HINT_NAMES} 个，实际 ${manySnap.opp.secretHints.length}`
    );

    // 有奥秘但一个候选都没算出来：不能沉默，要说「别当没有」
    const bare = snapOf(mkBs({}), {
      trackerSnapshot: { opponent: { secretCount: 2, secrets: { active: [{}, {}] } } },
    });
    const bareLine = buildOppEffectLine({ boardSnapshot: bare });
    assert(bareLine.includes("2 个奥秘") && bareLine.includes("别当没有"), `无候选时要给警告，实际 ${bareLine}`);
  }

  // -------------------------------------------------------------------------
  // 3) 光环随从：只认卡面真写了「光环」的
  // -------------------------------------------------------------------------
  {
    const texts = mkTextIndex({
      AURA_1: "光环：你的其他随从获得+1/+1。",
      NORMAL_1: "战吼：抽一张牌。",
      AURA_2: "在你的回合结束时，光环：使一个友方随从获得+2攻击力。",
    });

    assert(pickAuraText("光环：你的随从获得+1/+1。").includes("光环"), "卡面含光环要能取出");
    assert(pickAuraText("战吼：抽一张牌。") === "", "不含光环的卡面必须返回空");

    const minions = [
      minion(1, "加速者", 2, 3, "AURA_1"),
      minion(2, "普通怪", 3, 3, "NORMAL_1"),
      minion(3, "第二光环", 1, 1, "AURA_2"),
      minion(4, "第三光环", 1, 1, "AURA_1"),
    ];
    const auras = collectAuraMinions(minions, texts);
    assert(auras.length === MAX_AURA_MINIONS, `光环随从最多列 ${MAX_AURA_MINIONS} 个，实际 ${auras.length}`);
    assert(auras[0].startsWith("加速者(光环"), `格式应为「名字(光环…)」，实际 ${auras[0]}`);
    assert(!auras.join("").includes("普通怪"), "不带光环的随从不得混进来");

    const snap = snapOf(mkBs({ oppMinions: minions }), {});
    const line = buildOppEffectLine({ boardSnapshot: snap, cardTextIndex: texts });
    assert(line.includes("光环：") && line.includes("加速者"), `敌方光环要进这一行，实际 ${line}`);

    // 超长卡面按上限截断（不能把 Prompt 顶破）
    const longText = mkTextIndex({ AURA_1: `光环：${"很长的效果描述".repeat(8)}` });
    const picked = pickAuraText(longText.get("AURA_1").text);
    assert(
      picked.length <= MAX_AURA_CHARS,
      `单条光环文本要 <= ${MAX_AURA_CHARS} 字，实际 ${picked.length}`
    );
  }

  // -------------------------------------------------------------------------
  // 4) 三类叠加 + 都没有时返回空串
  // -------------------------------------------------------------------------
  {
    const tracker = {
      opponent: { secretCount: 1, secrets: { active: [{ candidates: [{ name: "寒冰屏障" }] }] } },
    };
    const texts = mkTextIndex({ AURA_1: "光环：你的随从获得+1攻击力。" });
    const snap = snapOf(
      mkBs({ oppSpellPower: 1, oppMinions: [minion(1, "加速者", 2, 3, "AURA_1")] }),
      { trackerSnapshot: tracker }
    );
    const line = buildOppEffectLine({ boardSnapshot: snap, cardTextIndex: texts });
    assert(line.includes("法强 +1") && line.includes("奥秘") && line.includes("光环"), `三类要能叠加，实际 ${line}`);

    // 干净局面：不返回空标题（否则白占 Prompt 预算）
    const clean = buildOppEffectLine({ boardSnapshot: snapOf(mkBs({})) });
    assert(clean === "", `没有持续效果时必须返回空串，实际 ${JSON.stringify(clean)}`);

    // 快照缺失也不能崩
    assert(buildOppEffectLine({}) === "", "空入参要安全返回空串");
  }

  // -------------------------------------------------------------------------
  // 5) 出牌 Prompt：有就注入，没有就不留空行
  // -------------------------------------------------------------------------
  {
    const tracker = {
      opponent: { secretCount: 1, secrets: { active: [{ candidates: [{ name: "法术反制" }] }] } },
    };
    const withEffect = buildCoachPrompt({
      boardSnapshot: snapOf(mkBs({ oppSpellPower: 1 }), { trackerSnapshot: tracker }),
      tactical: { active: true, hasLethal: false, maxTotalDamage: 2, oppEffectiveHp: 30, boardFaceDamage: 2 },
    });
    assert(withEffect.includes("【敌方持续】"), "有持续效果时出牌 Prompt 必须带【敌方持续】");
    assert(withEffect.includes("法强 +1") && withEffect.includes("法术反制"), "法强与奥秘候选都要写进去");
    assert(
      withEffect.indexOf("【敌方持续】") > withEffect.indexOf("【敌方场】"),
      "【敌方持续】要紧跟【敌方场】，模型才知道说的是对面"
    );

    const without = buildCoachPrompt({
      boardSnapshot: snapOf(mkBs({})),
      tactical: { active: true, hasLethal: false, maxTotalDamage: 2, oppEffectiveHp: 30, boardFaceDamage: 2 },
    });
    assert(!without.includes("【敌方持续】"), "没有持续效果时不得注入空标题");
    assert(!without.includes("【敌方持续】\n【手牌】"), "也不得留空行占位");
  }

  // -------------------------------------------------------------------------
  // 6) 发现 Prompt：同样注入，且不顶破 1000 字
  // -------------------------------------------------------------------------
  {
    const candidates = [
      { cost: 1, name: "冰霜震击", typeLabel: "法术", effect: "造成 1 点伤害并冻结" },
      { cost: 5, name: "烈焰风暴", typeLabel: "法术", effect: "对所有敌方随从造成 4 点伤害" },
      { cost: 2, name: "寒冰箭", typeLabel: "法术", effect: "造成 3 点伤害并冻结" },
    ];
    const tracker = {
      opponent: {
        secretCount: 2,
        secrets: { active: [{ candidates: [{ name: "法术反制" }, { name: "爆炸符文" }] }] },
      },
    };
    const texts = mkTextIndex({ AURA_1: "光环：你的随从获得+1攻击力。" });
    const digPrompt = buildDiscoverPrompt({
      boardSnapshot: snapOf(
        mkBs({ oppSpellPower: 1, oppMinions: [minion(1, "加速者", 2, 3, "AURA_1")] }),
        { trackerSnapshot: tracker }
      ),
      candidates,
      deckName: "节奏法",
      cardTextIndex: texts,
    });
    assert(digPrompt.includes("【敌方持续】"), "发现 Prompt 也要带【敌方持续】");
    assert(digPrompt.includes("法强 +1"), "发现时对面法强同样影响该拿什么");
    assert(
      digPrompt.length <= MAX_DISCOVER_PROMPT_CHARS,
      `加了敌方持续后仍要 <= ${MAX_DISCOVER_PROMPT_CHARS} 字符，实际 ${digPrompt.length}`
    );

    const calm = buildDiscoverPrompt({
      boardSnapshot: snapOf(mkBs({})),
      candidates,
      deckName: "节奏法",
    });
    assert(!calm.includes("【敌方持续】"), "干净局面不得注入");
  }

  console.log("[18j] 通过!");
};
