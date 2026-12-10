"use strict";

const { assert } = require("../helpers");
const { buildBoardSnapshot } = require("../../../src/core/boardSnapshot");
const {
  POSTURE_DEFEND,
  POSTURE_TWO_TURN_LETHAL,
  POSTURE_RACE,
  POSTURE_TEMPO,
  POSTURE_LABEL,
  MY_HP_DANGER,
  MY_HP_HEALTHY,
  OPP_LOW_HP,
  effectiveHp,
  boardAttack,
  estimateBurn,
  nextMana,
  derivePosture,
  buildKeyTurnWarning,
  buildPostureLine,
  attachPosture,
} = require("../../../src/core/tacticalPosture");
const { buildCoachPrompt } = require("../../../src/core/aiCoach");
const { buildDiscoverPrompt, MAX_DISCOVER_PROMPT_CHARS } = require("../../../src/core/discoverCoach");

/**
 * 18i. D45 自主战术定调（四态 + 防关键回合）。
 *
 *   ① 四态判定各自命中，且「保命 > 叫杀 > 抢血 > 运营」的优先级不能给反；
 *   ② 两回合叫杀的口径 = 本回合明面伤 + 下回合可补直伤 ≥ 敌有效血（不建模对手回血）；
 *   ③ 防关键回合：有明牌解牌优先报牌名，否则按职业费用段报固定回合；
 *   ④ 姿态要同时透传出牌 Prompt 与发现 Prompt，且不突破各自的长度上限；
 *   ⑤ 非我方回合 / 对手已死 / 空快照一律不产生姿态。
 */

function mkBs({ minions = [], oppMinions = [], myHp = 30, oppHp = 30, oppArmor = 0, hand = [], mana = 0, isMyTurn = true } = {}) {
  return {
    active: true,
    phase: "IN_GAME",
    turn: 8,
    displayTurn: 8,
    isMyTurn,
    availableMana: mana,
    resources: mana,
    friendlyMinions: minions,
    friendlyHand: hand,
    friendlyHero: { health: myHp, damage: 0, armor: 0, atk: 0 },
    opponentMinions: oppMinions,
    opponentHero: { health: oppHp, damage: 0, armor: oppArmor },
  };
}

const minion = (id, name, atk, health, extra = {}) => ({ id, entityName: name, atk, health, ...extra });
const snapOf = (bs) => buildBoardSnapshot(bs, { cardIdIndex: null });

/** 假词库：只需 get(cardId) → { text }，与 cardTextIndex 的接口一致。 */
function mkTextIndex(map) {
  return { get: (id) => (map[id] ? { text: map[id] } : null) };
}

module.exports = async function runSection18i() {
  console.log("\n=== 18i. D45 战术定调（四态 / 两回合叫杀 / 防关键回合）断言 ===");

  // -------------------------------------------------------------------------
  // 1) 小工具：有效血量 / 场攻 / 下回合法力
  // -------------------------------------------------------------------------
  {
    const snap = snapOf(mkBs({ oppHp: 20, oppArmor: 5, minions: [minion(1, "甲", 3, 3)] }));
    assert(effectiveHp(snap.opp) === 25, `敌有效血量应为 25，实际 ${effectiveHp(snap.opp)}`);
    assert(boardAttack(snap.me) === 3, `我方场攻应为 3，实际 ${boardAttack(snap.me)}`);
    assert(nextMana(snap, "me") === 1, `0 水晶时下回合应为 1，实际 ${nextMana(snap, "me")}`);

    const capped = snapOf(mkBs({ mana: 10 }));
    assert(nextMana(capped, "me") === 10, "法力封顶 10，不得出现 11 费");
  }

  // -------------------------------------------------------------------------
  // 2) DEFEND 保命：血线见底 / 敌方场攻压过来
  // -------------------------------------------------------------------------
  {
    const lowHp = derivePosture({ boardSnapshot: snapOf(mkBs({ myHp: MY_HP_DANGER })) });
    assert(lowHp && lowHp.code === POSTURE_DEFEND, `血 ${MY_HP_DANGER} 必须判保命，实际 ${lowHp && lowHp.code}`);
    assert(lowHp.label === "保命", `标签应为「保命」，实际 ${lowHp.label}`);

    // 敌方 3 个 4/4 压过来，我方场上只有 1 个 2/2
    const pressed = derivePosture({
      boardSnapshot: snapOf(
        mkBs({
          myHp: 24,
          minions: [minion(1, "小怪", 2, 2)],
          oppMinions: [minion(11, "大怪", 4, 4), minion(12, "大怪", 4, 4), minion(13, "大怪", 4, 4)],
        })
      ),
    });
    assert(pressed.code === POSTURE_DEFEND, `被 12 场攻压住必须保命，实际 ${pressed.code}`);

    // 血线健康、对面场攻小 → 不能误判保命
    const calm = derivePosture({
      boardSnapshot: snapOf(mkBs({ myHp: 28, minions: [minion(1, "甲", 2, 2)], oppMinions: [minion(11, "乙", 1, 1)] })),
    });
    assert(calm.code !== POSTURE_DEFEND, "血线健康且没被压时不得判保命");
  }

  // -------------------------------------------------------------------------
  // 3) TWO_TURN_LETHAL 叫杀：本回合明面伤 + 下回合补伤够杀
  // -------------------------------------------------------------------------
  {
    const texts = mkTextIndex({
      "CS2_029": "造成 6 点伤害。", // 火球
      "CS2_024": "造成 3 点伤害并冻结。", // 寒冰箭
    });
    // 场攻 10，敌 16 血：本回合 10 伤（≥ 16*0.6=10），下回合手里火球 6 伤 → 10+6 ≥ 16
    const lethalish = derivePosture({
      boardSnapshot: snapOf(
        mkBs({
          oppHp: 16,
          mana: 4,
          minions: [minion(1, "甲", 5, 5), minion(2, "乙", 5, 5)],
          hand: [
            { cardId: "CS2_029", entityName: "火球术", cost: 4 },
            { cardId: "CS2_024", entityName: "寒冰箭", cost: 2 },
          ],
        })
      ),
      tactical: { active: true, hasLethal: false, boardFaceDamage: 10, maxTotalDamage: 10 },
      cardTextIndex: texts,
    });
    assert(
      lethalish.code === POSTURE_TWO_TURN_LETHAL,
      `10 场攻 + 下回合 6 直伤 vs 16 血必须判叫杀，实际 ${lethalish.code}`
    );
    assert(lethalish.label === "叫杀", `标签应为「叫杀」，实际 ${lethalish.label}`);
    assert(/两回合|够杀/.test(lethalish.reason), `叫杀理由要说清两回合，实际 ${lethalish.reason}`);

    // 同上但手里没直伤 → 不叫杀
    const noBurn = derivePosture({
      boardSnapshot: snapOf(
        mkBs({
          oppHp: 16,
          mana: 4,
          minions: [minion(1, "甲", 5, 5), minion(2, "乙", 5, 5)],
          hand: [{ cardId: "EX1_001", entityName: "普通随从", cost: 4 }],
        })
      ),
      tactical: { active: true, hasLethal: false, boardFaceDamage: 10, maxTotalDamage: 10 },
      cardTextIndex: texts,
    });
    assert(noBurn.code !== POSTURE_TWO_TURN_LETHAL, "手里没有补伤牌时不得判两回合叫杀");

    // 优先级：本回合已经能两回合收（10 场攻 + 火球 6 ≥ 16），
    // 即使对手场攻也够反杀（12 场攻 + 5 法力），也必须判叫杀而不是被抢血抢走。
    const bothSides = derivePosture({
      boardSnapshot: snapOf(
        mkBs({
          myHp: 20,
          oppHp: 16,
          mana: 4,
          minions: [minion(1, "甲", 5, 5), minion(2, "乙", 5, 5)],
          oppMinions: [minion(11, "大怪", 6, 6), minion(12, "大怪", 6, 6)],
          hand: [{ cardId: "CS2_029", entityName: "火球术", cost: 4 }],
        })
      ),
      tactical: { active: true, hasLethal: false, boardFaceDamage: 10, maxTotalDamage: 10 },
      cardTextIndex: texts,
    });
    assert(
      bothSides.code === POSTURE_TWO_TURN_LETHAL,
      `双方都能叫杀时优先判我方叫杀，实际 ${bothSides.code}`
    );

    // 明面伤太远（< 60%）→ 也不叫杀
    const far = derivePosture({
      boardSnapshot: snapOf(
        mkBs({
          oppHp: 30,
          mana: 4,
          minions: [minion(1, "甲", 3, 3)],
          hand: [{ cardId: "CS2_029", entityName: "火球术", cost: 4 }],
        })
      ),
      tactical: { active: true, hasLethal: false, boardFaceDamage: 3, maxTotalDamage: 9 },
      cardTextIndex: texts,
    });
    assert(far.code !== POSTURE_TWO_TURN_LETHAL, "明面伤不到敌血 60% 时不得叫杀");

    // estimateBurn 的硬闸：法力不够就一分不算
    const broke = snapOf(mkBs({ mana: 0, hand: [{ cardId: "CS2_029", entityName: "火球术", cost: 4 }] }));
    assert(estimateBurn(broke, texts) === 0, "法力不够时补伤估算必须是 0，不能凭空造伤害");
  }

  // -------------------------------------------------------------------------
  // 4) RACE 抢血：对手低血 + 我血线健康；对手先手叫杀；对面是组合技
  // -------------------------------------------------------------------------
  {
    // 抢血的两条口径分开验：
    //   a) 对面低血 + 我血线健康 + 我方场攻不落下风（但两回合收不掉，否则会被②短路成叫杀）
    const lowOpp = derivePosture({
      boardSnapshot: snapOf(
        mkBs({ myHp: 26, oppHp: OPP_LOW_HP, minions: [minion(1, "甲", 2, 2)], oppMinions: [minion(11, "乙", 1, 1)] })
      ),
    });
    assert(lowOpp.code === POSTURE_RACE, `对面 ${OPP_LOW_HP} 血且我血线健康必须抢血，实际 ${lowOpp.code}`);
    assert(lowOpp.label === "抢血", `标签应为「抢血」，实际 ${lowOpp.label}`);

    //   b) 对面血还厚，但他下回合就能反杀（场攻 12 × 2 + 5 法力补伤 > 我 26 血的 60%）。
    //      场攻不落太多（我方 3 vs 敌 12，差 9 未到保命的「差 3 以上且被压」之外的临界），
    //      所以这条验的是「反杀线」而不是「保命线」。
    const pressedBack = derivePosture({
      boardSnapshot: snapOf(
        mkBs({
          myHp: MY_HP_HEALTHY + 8,
          oppHp: 28,
          minions: [minion(1, "甲", 4, 4), minion(2, "乙", 4, 4)],
          oppMinions: [minion(11, "大怪", 6, 6), minion(12, "大怪", 6, 6)],
          mana: 6,
        })
      ),
    });
    assert(
      pressedBack.code === POSTURE_RACE,
      `对手下回合能反杀时必须抢血，实际 ${pressedBack.code}`
    );

    // 组合技对手：拖不得
    const combo = derivePosture({
      boardSnapshot: snapOf(mkBs({ myHp: 26, oppHp: 26, minions: [minion(1, "甲", 3, 3)] })),
      oppArchetype: "任务法",
    });
    assert(combo.code === POSTURE_RACE, `对面是组合技必须抢血，实际 ${combo.code}`);
  }

  // -------------------------------------------------------------------------
  // 5) TEMPO 运营：常态兜底
  // -------------------------------------------------------------------------
  {
    const tempo = derivePosture({
      boardSnapshot: snapOf(
        mkBs({ myHp: 28, oppHp: 28, minions: [minion(1, "甲", 3, 3)], oppMinions: [minion(11, "乙", 3, 3)] })
      ),
    });
    assert(tempo.code === POSTURE_TEMPO, `常态应判运营，实际 ${tempo.code}`);
    assert(tempo.label === "运营", `标签应为「运营」，实际 ${tempo.label}`);
    assert(Object.values(POSTURE_LABEL).includes(tempo.label), "四态标签必须来自同一张表");
  }

  // -------------------------------------------------------------------------
  // 6) 不产生姿态的三种情况
  // -------------------------------------------------------------------------
  {
    assert(derivePosture({ boardSnapshot: null }) === null, "空快照不得产生姿态");
    assert(
      derivePosture({ boardSnapshot: snapOf(mkBs({ isMyTurn: false })) }) === null,
      "对手回合不得产生姿态（姿态只在轮到我时才有意义）"
    );
    // 对手 0 血：compactHero 的 `Number(h.health) || 30` 会把 0 兜成 30（快照层既有口径），
    // 所以这里直接喂快照形态的 opp，验的是「血+甲为 0 时不出姿态」这条判定本身。
    assert(
      derivePosture({
        boardSnapshot: { active: true, isMyTurn: true, me: { hp: 30, armor: 0, minions: [] }, opp: { hp: 0, armor: 0, minions: [] } },
      }) === null,
      "对手已死不得产生姿态"
    );
    assert(derivePosture({ boardSnapshot: { active: false } }) === null, "未开局不得产生姿态");
  }

  // -------------------------------------------------------------------------
  // 7) 防关键回合：明牌解牌优先，否则按职业费用段
  // -------------------------------------------------------------------------
  {
    // 没配职业（对手是未知职业）时不能瞎报模板 → 走兜底返回字符串
    const unknownCls = buildKeyTurnWarning({ boardSnapshot: snapOf(mkBs({ mana: 4 })) });
    assert(unknownCls === "", `没有职业也没有墙/明牌时必须返回空串，实际 ${unknownCls}`);

    // 明确 6 费法师
    const mageSnap = snapOf(mkBs({ mana: 5 }));
    mageSnap.opp.classZh = "法师";
    const mageWarn = buildKeyTurnWarning({ boardSnapshot: mageSnap });
    assert(mageWarn.includes("法师") && mageWarn.includes("烈焰风暴"), `6 费法师要报烈焰风暴，实际 ${mageWarn}`);

    // 战士 6 费 → 5 费档的绝命乱斗（取命中的最大费用）
    const warSnap = snapOf(mkBs({ mana: 5 }));
    warSnap.opp.classZh = "战士";
    const warWarn = buildKeyTurnWarning({ boardSnapshot: warSnap });
    assert(warWarn.includes("乱斗"), `战士 6 费要报乱斗，实际 ${warWarn}`);

    // 明牌解牌优先于职业模板
    const knownWarn = buildKeyTurnWarning({
      boardSnapshot: mageSnap,
      oppKeyCards: [{ name: "暴风雪", cost: 6, state: "unseen" }],
    });
    assert(knownWarn.includes("暴风雪"), `明牌解牌要优先报牌名，实际 ${knownWarn}`);
    assert(!knownWarn.includes("烈焰风暴"), "报了明牌解牌就不该再报职业模板");

    // 已打出的牌不算
    const playedWarn = buildKeyTurnWarning({
      boardSnapshot: mageSnap,
      oppKeyCards: [{ name: "暴风雪", cost: 6, state: "played" }],
    });
    assert(!playedWarn.includes("暴风雪"), "已经打出的解牌不能再当威胁报");

    // 没职业但有墙 → 报墙
    const wallSnap = snapOf(mkBs({ oppMinions: [minion(11, "墙", 2, 8, { taunt: true })] }));
    const wallWarn = buildKeyTurnWarning({ boardSnapshot: wallSnap });
    assert(wallWarn.includes("墙"), `有嘲讽时要报过墙压力，实际 ${wallWarn}`);
  }

  // -------------------------------------------------------------------------
  // 8) Prompt 透传：出牌 + 发现
  // -------------------------------------------------------------------------
  {
    const snap = snapOf(
      mkBs({ myHp: 10, minions: [minion(1, "甲", 2, 2)], oppMinions: [minion(11, "乙", 5, 5)], mana: 3 })
    );
    snap.opp.classZh = "法师";
    // 5 水晶 → 对手下回合 6 费，法师 6 费档（烈焰风暴）才会命中
    snap.mana.oppMax = 5;

    const coachPrompt = buildCoachPrompt({
      boardSnapshot: snap,
      tactical: { active: true, hasLethal: false, maxTotalDamage: 2, oppEffectiveHp: 28, boardFaceDamage: 2 },
      deckName: "节奏法",
    });
    assert(coachPrompt.includes("【战术 · 保命】"), `出牌 Prompt 必须带【战术 · 保命】`);
    assert(coachPrompt.includes("防关键回合："), "出牌 Prompt 必须带防关键回合预警");
    assert(
      coachPrompt.indexOf("【战术") < coachPrompt.indexOf("steps 每条一句"),
      "姿态要排在 steps 规则之前（7B 先读到才记得住）"
    );

    // 远离斩杀线时也要有姿态（运营），不是只有危险时才注入
    const calmPrompt = buildCoachPrompt({
      boardSnapshot: snapOf(mkBs({ myHp: 29, oppHp: 29, mana: 3, minions: [minion(1, "甲", 2, 2)] })),
      tactical: { active: true, hasLethal: false, maxTotalDamage: 2, oppEffectiveHp: 29, boardFaceDamage: 2 },
    });
    assert(calmPrompt.includes("【战术 · 运营】"), "常态也要注入运营姿态，否则模型没有第一优先级");

    const candidates = [
      { cost: 1, name: "冰霜震击", typeLabel: "法术", effect: "造成 1 点伤害并冻结" },
      { cost: 5, name: "烈焰风暴", typeLabel: "法术", effect: "对所有敌方随从造成 4 点伤害" },
      { cost: 2, name: "寒冰箭", typeLabel: "法术", effect: "造成 3 点伤害并冻结" },
    ];
    const digPrompt = buildDiscoverPrompt({
      boardSnapshot: snap,
      candidates,
      deckName: "节奏法",
      tactical: { active: true, hasLethal: false, maxTotalDamage: 2, oppEffectiveHp: 28 },
    });
    assert(digPrompt.includes("【战术 · 保命】"), "发现 Prompt 也要带战术定调");
    assert(!digPrompt.includes("防关键回合"), "发现 Prompt 只有 1000 字预算，不重复职业预警");
    assert(
      digPrompt.length <= MAX_DISCOVER_PROMPT_CHARS,
      `发现 Prompt 仍需 <= ${MAX_DISCOVER_PROMPT_CHARS} 字符，实际 ${digPrompt.length}`
    );
  }

  // -------------------------------------------------------------------------
  // 9) attachPosture / buildPostureLine
  // -------------------------------------------------------------------------
  {
    const tactical = { active: true, hasLethal: false, warnings: [] };
    attachPosture(tactical, { code: POSTURE_RACE, label: "抢血", reason: "抢脸", burn: 3 });
    assert(tactical.posture && tactical.posture.label === "抢血", "attachPosture 应挂两字标签");
    assert(tactical.posture.reason === "抢脸", "attachPosture 应挂理由");
    assert(!("burn" in tactical.posture), "挂到 tactical 上的姿态只留 code/label/reason，别把中间量塞给渲染层");

    attachPosture(tactical, null);
    assert(tactical.posture === null, "传 null 时姿态必须清空（否则上一回合的标签会粘住）");

    const line = buildPostureLine({ code: POSTURE_TEMPO, label: "运营" }, "");
    assert(line.startsWith("【战术 · 运营】"), `姿态行格式固定，实际 ${line}`);
    assert(!line.includes("防关键回合"), "没有预警时不要留空尾巴");
  }

  console.log("[18i] 通过!");
};
