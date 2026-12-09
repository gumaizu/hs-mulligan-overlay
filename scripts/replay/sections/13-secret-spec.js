"use strict";

const H = require("../helpers");
const { assert, encodeSyntheticDeck } = H;

/**
 * 13. 奥秘规格表（生成物）+ 候选集排序（D18/D19/D21）。
 *
 * 规格表是 `scripts/gen-secret-spec.js` 的产物，这里只验「生成结果没退化 + 判据没错」；
 * 候选集排序是运行期唯一一段真逻辑，边界比数据更值得钉死。
 */
module.exports = async function () {
  console.log("\n=== 13. 奥秘规格表（生成器规则 + 生成数据 + 候选集）断言 ===");

  const { isSecretCard, STANDARD_SETS } = require("../../gen-secret-spec");
  const {
    SECRET_SPEC,
    SECRET_BY_CLASS,
    getSecretSpec,
    isSecretCardId,
    listSecretCandidates,
  } = require("../../../src/core/secretSpec");
  const { collectSecrets, applySecretCandidates, CANDIDATE_LIMIT } = require("../../../src/core/secretAdvisor");

  // 13A: 生成结果不得退化 —— 生成器改坏时会产出空表或只剩一两个职业
  const allIds = Object.keys(SECRET_SPEC);
  assert.ok(allIds.length >= 100, `奥秘规格表条目过少（${allIds.length}），生成器可能已损坏`);
  const classes = Object.keys(SECRET_BY_CLASS).sort();
  assert.deepStrictEqual(classes, ["HUNTER", "MAGE", "PALADIN", "ROGUE"], `职业集合不对：${classes}`);
  const standardTotal = allIds.filter((id) => SECRET_SPEC[id][3] === 1).length;
  assert.ok(standardTotal >= 25, `标准奥秘过少（${standardTotal}），STANDARD_SETS 可能漏了某个系列`);
  assert.ok(standardTotal < allIds.length, "标准数量不应等于总数，否则说明过滤没生效");

  // 13B: 已知牌 —— 标准/狂野两条印刷必须同时存在，且都指向同一张牌
  const cases = [
    ["CORE_LOOT_101", "爆炸符文", 3, "MAGE", 1],
    ["LOOT_101", "爆炸符文", 3, "MAGE", 0],
    ["CORE_EX1_289", "寒冰护体", 3, "MAGE", 1],
    ["CORE_LOOT_204", "诈死", 2, "ROGUE", 1],
    ["CORE_EX1_610", "爆炸陷阱", 2, "HUNTER", 1],
    ["CORE_EX1_130", "崇高牺牲", 1, "PALADIN", 1],
  ];
  for (const [id, name, cost, cls, std] of cases) {
    const spec = getSecretSpec(id);
    assert.ok(spec, `${name}（${id}）应在规格表里`);
    assert.strictEqual(spec[0], name, `${id} 的名称应为 ${name}`);
    assert.strictEqual(spec[1], cost, `${id} 的费用应为 ${cost}`);
    assert.strictEqual(spec[2], cls, `${id} 的职业应为 ${cls}`);
    assert.strictEqual(spec[3], std, `${id} 的标准标记应为 ${std}`);
    assert.strictEqual(isSecretCardId(id), true);
  }

  // 13C: 非奥秘法术绝不能进表 —— 进了就等于凭空给玩家一个假候选
  for (const [id, name] of [
    ["CORE_CS2_029", "火球术"],
    ["CORE_CS2_028", "暴风雪"],
    ["CORE_CS2_024", "冰霜箭"],
    ["EX1_246", "妖术"],
  ]) {
    assert.strictEqual(getSecretSpec(id), null, `${name}（${id}）不是奥秘，不得进表`);
    assert.strictEqual(isSecretCardId(id), false);
  }
  assert.strictEqual(isSecretCardId(""), false);
  assert.strictEqual(isSecretCardId("NOT_A_CARD"), false);

  // 13D: 判据只看「可收集 + 法术 + mechanics 含 SECRET」三个条件
  const mk = (over) => Object.assign({ id: "T1", collectible: true, type: "SPELL", mechanics: ["SECRET"] }, over);
  assert.strictEqual(isSecretCard(mk({})), true, "标准奥秘应通过");
  assert.strictEqual(isSecretCard(mk({ collectible: false })), false, "不可收集的不算");
  assert.strictEqual(isSecretCard(mk({ type: "MINION" })), false, "随从不算");
  assert.strictEqual(isSecretCard(mk({ mechanics: [] })), false, "没有 SECRET 机制的不算");
  assert.strictEqual(isSecretCard(null), false);
  // 任务/支线也占 SECRET 区，但它们没有 SECRET 机制，所以天然被排除
  assert.strictEqual(isSecretCard(mk({ mechanics: ["QUEST"] })), false, "任务不是奥秘");
  assert.ok(STANDARD_SETS.has("CORE_HIDDEN"), "CORE_HIDDEN 必须在标准集合里（镜像实体等只在这个 set）");

  // 13E: 每个职业池：费用唯一、名称去重、代表 cardId 都能回查
  for (const cls of classes) {
    const pool = listSecretCandidates(cls);
    assert.ok(pool.length >= 3, `${cls} 的候选池过小（${pool.length}）`);
    const nameSet = new Set();
    for (const [name, cost, std, cardId] of pool) {
      assert.ok(name && Number.isFinite(cost), `${cls} 池里有脏数据：${JSON.stringify([name, cost])}`);
      assert.ok(!nameSet.has(name), `${cls} 池里名称重复：${name}`);
      nameSet.add(name);
      assert.strictEqual(std === 1 || std === 0, true, `${cls}/${name} 的标准标记应为 0/1`);
      const spec = getSecretSpec(cardId);
      assert.ok(spec, `${cls}/${name} 的代表 cardId（${cardId}）不在规格表里`);
      assert.strictEqual(spec[0], name, `${cls}/${name} 的代表 cardId 指向了另一张牌（${spec[0]}）`);
      assert.strictEqual(spec[2], cls, `${cls}/${name} 的代表 cardId 职业不符（${spec[2]}）`);
    }
  }
  // 同职业同费用是实测事实（法师全是 3 费），所以「职业 + 费用」本身收不窄候选
  const mageCosts = new Set(listSecretCandidates("MAGE").map((x) => x[1]));
  assert.strictEqual(mageCosts.size, 1, `法师奥秘费用应唯一，实际：${[...mageCosts]}`);

  // 13F: 候选集优先按构筑 —— 只列这套牌真的带了的奥秘
  const dbfIdx = new Map([
    [900001, { cardId: "CORE_LOOT_101", name: "爆炸符文", cost: 3 }],
    [900002, { cardId: "CORE_CS2_029", name: "火球术", cost: 4 }],
    [900003, { cardId: "CORE_EX1_610", name: "爆炸陷阱", cost: 2 }],
  ]);
  const deckCode = encodeSyntheticDeck({
    cardsMap: new Map([[900001, 2], [900002, 2]]),
  });
  const mkSecrets = (active, triggered = []) =>
    collectSecrets({ activeSecrets: active, triggeredSecrets: triggered, fallbackClassZh: "法师" });

  const inDeck = applySecretCandidates(mkSecrets([{ id: 11, classEnum: "MAGE", cost: 3 }]), {
    deckCode,
    dbfIdIndex: dbfIdx,
  });
  assert.strictEqual(inDeck.active[0].source, "deck", "构筑里带奥秘时应走构筑分支");
  assert.strictEqual(inDeck.active[0].candidates.length, 1);
  assert.strictEqual(inDeck.active[0].candidates[0].cardId, "CORE_LOOT_101");
  assert.strictEqual(inDeck.active[0].candidates[0].inDeck, true);
  assert.strictEqual(inDeck.active[0].hiddenCount, 0);
  assert.strictEqual(
    inDeck.active[0].candidates.some((c) => c.cardId === "CORE_CS2_029"),
    false,
    "非奥秘的构筑牌不得混进候选"
  );

  // 13G: 构筑里没奥秘 → 退回标准池，超额的收进 hiddenCount，且全部非标准印刷都被过滤掉
  const poolOnly = applySecretCandidates(mkSecrets([{ id: 12, classEnum: "MAGE", cost: 3 }]), {
    deckCode: encodeSyntheticDeck({ cardsMap: new Map([[900002, 2]]) }),
    dbfIdIndex: dbfIdx,
  });
  const ps = poolOnly.active[0];
  assert.strictEqual(ps.source, "pool", "构筑没带奥秘时应退回标准池");
  assert.strictEqual(ps.candidates.length, CANDIDATE_LIMIT);
  assert.ok(ps.poolTotal > CANDIDATE_LIMIT, `标准法师奥秘应多于 ${CANDIDATE_LIMIT} 张，实际 ${ps.poolTotal}`);
  assert.strictEqual(ps.hiddenCount, ps.poolTotal - CANDIDATE_LIMIT);
  for (const c of ps.candidates) {
    assert.strictEqual(c.inDeck, false);
    assert.strictEqual(c.cost, 3, "候选费用应与挂着的那张一致");
    assert.strictEqual(getSecretSpec(c.cardId)[3], 1, `${c.name} 是狂野印刷，不该出现在标准池里`);
  }

  // 13H: 职业不符的构筑奥秘不算数 —— 双职业卡组里挂着的是法师的，就不能列猎人的
  const wrongClass = applySecretCandidates(mkSecrets([{ id: 13, classEnum: "MAGE", cost: 2 }]), {
    deckCode: encodeSyntheticDeck({ cardsMap: new Map([[900003, 2]]) }),
    dbfIdIndex: dbfIdx,
  });
  assert.strictEqual(wrongClass.active[0].source, "pool", "构筑里只有猎人奥秘时，法师奥秘应退回池");
  assert.strictEqual(
    wrongClass.active[0].candidates.some((c) => c.cardId === "CORE_EX1_610"),
    false,
    "猎人奥秘不得出现在法师候选里"
  );

  // 13I: 触发过的从候选里剔除（D19）—— 它已经在「已触发」那行单独显示
  const withTriggered = applySecretCandidates(
    mkSecrets(
      [{ id: 14, classEnum: "MAGE", cost: 3 }],
      [{ id: 99, cardId: "CORE_LOOT_101", classEnum: "MAGE" }]
    ),
    { deckCode, dbfIdIndex: dbfIdx }
  );
  assert.strictEqual(withTriggered.active[0].source, "pool", "唯一那张构筑奥秘已触发，应退回池");
  assert.strictEqual(
    withTriggered.active[0].candidates.some((c) => c.cardId === "CORE_LOOT_101"),
    false,
    "已触发的奥秘不得再出现在候选里"
  );

  // 13J: 费用对不上时宁可放宽，也不能空着 —— 空候选等于告诉玩家「不可能」
  const oddCost = applySecretCandidates(mkSecrets([{ id: 15, classEnum: "MAGE", cost: 5 }]), {
    deckCode: "",
    dbfIdIndex: dbfIdx,
  });
  assert.strictEqual(oddCost.active[0].source, "pool");
  assert.strictEqual(oddCost.active[0].candidates.length, CANDIDATE_LIMIT, "费用对不上时应放宽费用而不是清空");

  // 13K: 职业完全未知 → 无候选，且不报错（不能凭空空给一堆猜测）；
  //      但只要对手主职业已知，就该用它补出职业，别让候选空着
  const filled = mkSecrets([{ id: 16, classEnum: null, cost: 3 }]);
  assert.strictEqual(filled.active[0].classEnum, "MAGE", "实体没带 CLASS 时应退回对手主职业");
  assert.strictEqual(filled.active[0].classZh, "法师");

  const noClass = applySecretCandidates(
    collectSecrets({ activeSecrets: [{ id: 17, classEnum: null, cost: 3 }], fallbackClassZh: "" }),
    { deckCode: "", dbfIdIndex: dbfIdx }
  );
  assert.strictEqual(noClass.active[0].candidates.length, 0, "职业未知时不得给候选");
  assert.strictEqual(noClass.active[0].source, "");
  // 没有奥秘时原样返回、不炸（预测器还没跑、或对局里压根没奥秘的常态路径）
  const empty = { active: [] };
  assert.strictEqual(applySecretCandidates(empty), empty);
  assert.doesNotThrow(() => applySecretCandidates(null));
  assert.doesNotThrow(() => applySecretCandidates({ active: [{}] }, { deckCode: "", dbfIdIndex: null }));

  console.log(
    "  [PASS] 奥秘规格表（生成器判据 + 标准/狂野双印刷 + 四职业池）+ 候选集（构筑优先/池兜底/触发剔除/费用放宽）"
  );
};
