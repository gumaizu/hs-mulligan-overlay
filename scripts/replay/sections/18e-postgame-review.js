"use strict";

const { assert } = require("../helpers");
const {
  PostgameReviewTracker,
  selectKeyTurns,
  buildFallbackReview,
  buildPostgamePrompt,
  parsePostgameResponse,
  formatBoardBrief,
  splitSteps,
  MAX_DIFF_CHARS,
  MAX_TAKEAWAY_CHARS,
  MAX_REVIEW_TURNS,
} = require("../../../src/core/postgameReview");
const { CoachController } = require("../../../src/main/coachController");

/**
 * 18e. D40 局后关键分歧回合复盘。
 *   ① 局中记录：每回合「盘面简报 + 当时建议 + 实际打出的牌」→ 回合结束判分歧
 *   ② 筛选：漏斩置顶 > 中后期高费 > 前期，最多 3 条，无分歧静默跳过
 *   ③ 局后单次请求：Prompt 拼装 / 严格解析（编造回合号丢弃）/ 模型挂了走本地兜底
 * 独立成节（不塞进 18/18b~18d），因为它是「跨对局」的另一条链路。
 */

function mkSnap({
  turn = 3,
  displayTurn = 2,
  isMyTurn = true,
  active = true,
  mana = 3,
  maxMana = 3,
  hand = ["火球术", "寒冰箭"],
  minions = [],
  oppMinions = [],
  hp = 30,
  oppHp = 30,
} = {}) {
  return {
    active,
    isMyTurn,
    turn,
    displayTurn,
    mana: { avail: mana, max: maxMana },
    availableMana: mana,
    me: {
      hp,
      armor: 0,
      hand: hand.map((name, i) => ({ id: `h${i}`, name, cost: 2 })),
      minions,
    },
    opp: { hp: oppHp, armor: 0, minions: oppMinions },
  };
}

function coachReady(turn, steps, pick = "A") {
  // D41 起建议是 steps 数组；这里仍传箭头字符串，顺带验证后场记录对旧形态的兼容
  const list = Array.isArray(steps) ? steps : String(steps).split(/\s*(?:→|->)\s*/).filter(Boolean);
  return { status: "ready", steps: list, pick, signature: `T${turn}|1|M3|HP1`, latencyMs: 900 };
}

function endTurn(tracker, snap) {
  tracker.onState({ boardSnapshot: { ...snap, isMyTurn: false }, tactical: null, coachState: null });
}

module.exports = async function runSection18e() {
  // 1) 三种分歧各来一个：前期空过 / 中期核心牌没打 / 后期漏斩
  {
    const tracker = new PostgameReviewTracker();

    // T2（displayTurn 2 / 原始 turn 3）：有建议，一张没打 → pass
    const t2 = mkSnap({ turn: 3, displayTurn: 2, mana: 2, maxMana: 2 });
    tracker.onState({ boardSnapshot: t2, tactical: { hasLethal: false }, coachState: coachReady(3, "火球术 → 英雄技能") });
    endTurn(tracker, t2);

    // T6（turn 11）：6 费，建议先烈焰风暴，实际打寒冰箭 → core_missed（中后期高费）
    const t6 = mkSnap({ turn: 11, displayTurn: 6, mana: 6, maxMana: 6, hand: ["烈焰风暴", "寒冰箭"] });
    tracker.onState({
      boardSnapshot: t6,
      tactical: { hasLethal: false },
      coachState: coachReady(11, "烈焰风暴 → 火球术"),
    });
    tracker.onCardPlayed({ cardId: "CS2_024", name: "寒冰箭", cost: 2 });
    endTurn(tracker, t6);

    // T8（turn 15）：能斩没斩 → missed_lethal
    const t8 = mkSnap({ turn: 15, displayTurn: 8, mana: 8, maxMana: 8, oppHp: 5 });
    tracker.onState({
      boardSnapshot: t8,
      tactical: { hasLethal: true, lethalSteps: ["火球术打脸", "英雄技能补刀"] },
      coachState: null,
    });
    endTurn(tracker, t8);

    const { turns } = tracker.endGame({ result: "loss" });
    assert(turns.length === 3, `三个分歧回合都应入选，实际 ${turns.length}`);
    assert(
      turns[0].reason === "missed_lethal" && turns[0].turn === 8,
      `漏斩必须置顶，实际 ${turns.map((t) => `${t.turn}:${t.reason}`).join(",")}`
    );
    assert(
      turns[1].reason === "core_missed" && turns[1].turn === 6,
      `中后期核心牌没打排第二，实际 ${turns[1].turn}:${turns[1].reason}`
    );
    assert(turns[2].reason === "pass" && turns[2].turn === 2, `前期空过垫底，实际 ${turns[2].turn}`);
    assert(
      turns[1].brief.includes("T6") && turns[1].adviceText.includes("烈焰风暴"),
      `每回合要带盘面简报与当时建议，实际 ${JSON.stringify(turns[1])}`
    );
    assert(turns[1].playedText === "寒冰箭", `实际打出的牌要记录，实际 ${turns[1].playedText}`);
    assert(tracker.divergences.length === 0, "endGame 后本局分歧队列必须清空");
  }

  // 2) 超过 3 条：按优先级砍到 3，且砍掉的是最不重要的一条
  {
    const tracker = new PostgameReviewTracker();
    const turns = [
      { turn: 3, displayTurn: 2, mana: 2 },
      { turn: 7, displayTurn: 4, mana: 4 },
      { turn: 11, displayTurn: 6, mana: 6 },
      { turn: 13, displayTurn: 7, mana: 7 },
    ];
    for (const t of turns) {
      const snap = mkSnap({ turn: t.turn, displayTurn: t.displayTurn, mana: t.mana, maxMana: t.mana });
      tracker.onState({
        boardSnapshot: snap,
        tactical: { hasLethal: false },
        coachState: coachReady(t.turn, "火球术 → 英雄技能"),
      });
      endTurn(tracker, snap);
    }
    const picked = tracker.endGame({ result: "loss" }).turns;
    assert(picked.length === MAX_REVIEW_TURNS, `最多 ${MAX_REVIEW_TURNS} 条，实际 ${picked.length}`);
    assert(
      picked.map((p) => p.turn).join(",") === "7,6,4",
      `应按「高费关键回合优先、同档靠后优先」取 7/6/4，实际 ${picked.map((p) => p.turn).join(",")}`
    );
  }

  // 3) 无分歧：建议怎么打就怎么打 → 静默跳过（不请求、不出卡）
  {
    const tracker = new PostgameReviewTracker();
    const snap = mkSnap({ turn: 5, displayTurn: 3, mana: 3, hand: ["火球术"] });
    tracker.onState({
      boardSnapshot: snap,
      tactical: { hasLethal: false },
      coachState: coachReady(5, "火球术 → 英雄技能"),
    });
    tracker.onCardPlayed({ cardId: "CS2_029", name: "火球术", cost: 4 });
    tracker.onHeroPowerUsed();
    endTurn(tracker, snap);
    const { turns } = tracker.endGame({ result: "win" });
    assert(turns.length === 0, `无分歧必须返回空，实际 ${JSON.stringify(turns)}`);
  }

  // 4) 赢在自己回合：上一帧先把回合收掉了也不能误判漏斩
  {
    const tracker = new PostgameReviewTracker();
    const snap = mkSnap({ turn: 9, displayTurn: 5, mana: 5, oppHp: 3 });
    tracker.onState({
      boardSnapshot: snap,
      tactical: { hasLethal: true, lethalSteps: ["火球术打脸"] },
      coachState: null,
    });
    endTurn(tracker, snap); // 先被非我方回合收口（gameEnded=false）
    const { turns } = tracker.endGame({ result: "win" });
    assert(
      !turns.some((t) => t.reason === "missed_lethal"),
      `赢了就不可能是漏斩，实际 ${JSON.stringify(turns)}`
    );
  }

  // 5) 旧回合的 ready 建议不能算到本回合头上（静默重算会滞留上一条）
  {
    const tracker = new PostgameReviewTracker();
    const snap = mkSnap({ turn: 7, displayTurn: 4, mana: 4, hand: ["火球术"] });
    tracker.onState({
      boardSnapshot: snap,
      tactical: { hasLethal: false },
      coachState: coachReady(5, "火球术 → 英雄技能"), // 签名是 T5，不是本回合
    });
    endTurn(tracker, snap);
    assert(
      tracker.endGame({ result: "loss" }).turns.length === 0,
      "签名对不上本回合的建议必须忽略（否则会把上一回合的建议算到这一回合）"
    );
  }

  // 6) 局后 Prompt：局况 + 每回合「建议 / 实际」都在，且要求原样回合号
  {
    const turns = [
      { turn: 8, brief: "T8 费8/8 血12 vs 5 | 我场 空 | 敌场 3/2步兵", adviceText: "火球术 → 英雄技能", playedText: "寒冰箭" },
    ];
    const prompt = buildPostgamePrompt({ turns, result: "loss", deckName: "任务法", oppClassZh: "星舰法" });
    assert(prompt.includes("负") && prompt.includes("任务法") && prompt.includes("星舰法"), "Prompt 要带局况");
    assert(prompt.includes("【T8】") && prompt.includes("建议: 火球术") && prompt.includes("实际: 寒冰箭"), "Prompt 要带建议与实际");
    assert(prompt.includes("原样照抄给你的回合号"), "Prompt 必须禁止模型自己编号");
  }

  // 7) 严格解析：编造回合号丢弃 / 条数封顶 / 超长截断 / 垃圾返回 null
  {
    const given = [{ turn: 8 }, { turn: 6 }, { turn: 2 }];
    const raw =
      "```json\n" +
      JSON.stringify({
        turns: [
          { turn: 8, diff: "建议先火球再点技能，你打了寒冰箭", takeaway: "能斩就斩" },
          { turn: 6, diff: "x".repeat(120), takeaway: "y".repeat(80) },
          { turn: 99, diff: "编出来的回合", takeaway: "编出来的建议" },
          { turn: 2, diff: "建议铺场，你空过", takeaway: "有费别空过" },
        ],
      }) +
      "\n```";
    const parsed = parsePostgameResponse(raw, { turns: given });
    assert(parsed && parsed.source === "ai", "合法 JSON 应解析成功");
    assert(parsed.items.length === 3, `最多 ${MAX_REVIEW_TURNS} 条，实际 ${parsed.items.length}`);
    assert(
      !parsed.items.some((it) => it.turn === 99),
      "模型编造的回合号必须丢弃"
    );
    assert(
      parsed.items.every((it) => it.diff.length <= MAX_DIFF_CHARS && it.takeaway.length <= MAX_TAKEAWAY_CHARS),
      `diff/takeaway 必须按 ${MAX_DIFF_CHARS}/${MAX_TAKEAWAY_CHARS} 字截断，实际 ${JSON.stringify(parsed.items[1])}`
    );
    assert(parsePostgameResponse("模型今天不想说话", { turns: given }) === null, "非 JSON 必须返回 null");
    assert(parsePostgameResponse('{"turns":[]}', { turns: given }) === null, "空数组必须返回 null");
    assert(
      parsePostgameResponse('{"turns":[{"turn":42,"diff":"a","takeaway":"b"}]}', { turns: given }) === null,
      "全部回合号都不认识时必须返回 null（宁可不给，也不能凭空造回合）"
    );
  }

  // 8) 本地兜底：只复述记录过的事实，不编造
  {
    const turns = [
      { turn: 8, reason: "missed_lethal", adviceText: "火球术 → 英雄技能", playedText: "寒冰箭" },
      { turn: 6, reason: "pass", adviceText: "烈焰风暴", playedText: "空过" },
    ];
    const fb = buildFallbackReview(turns);
    assert(fb.length === 2 && fb[0].turn === 8, "兜底条数/回合号应与记录一致");
    assert(fb[0].diff.includes("建议") && fb[0].diff.includes("实际"), `兜底要写清建议 vs 实际，实际 ${fb[0].diff}`);
    assert(fb[0].takeaway.length <= MAX_TAKEAWAY_CHARS && fb[1].takeaway.length <= MAX_TAKEAWAY_CHARS, "兜底要点也要限长");
  }

  // 9) 简报与拆步：数字/名字压缩，空过类占位不算「建议」
  {
    const brief = formatBoardBrief(
      mkSnap({
        turn: 11,
        displayTurn: 6,
        mana: 6,
        maxMana: 6,
        minions: [{ atk: 3, hp: 2, name: "步兵" }],
        oppMinions: [{ atk: 5, hp: 5, name: "石像", taunt: true }],
      })
    );
    assert(brief.includes("T6") && brief.includes("3/2步兵") && brief.includes("5/5石像墙"), `简报格式不对：${brief}`);
    assert(splitSteps("1. 打出火球术 → 2. 英雄技能").join("|") === "火球术|英雄技能", "拆步要去序号与「打出」");
    assert(splitSteps("空过 / 结束回合").length === 0, "空过类占位不能算建议");
  }

  // 10) 控制器：加载态 → 模型失败静默降级本地 → 收起/下一局清空
  {
    const makeCtrl = (res) => {
      const ctrl = new CoachController({
        configStore: { getAll: () => ({ aiCoachEnabled: true, aiCoachModel: "qwen2.5:7b" }) },
        ollamaClient: {
          baseUrl: "http://127.0.0.1:11434",
          model: "qwen2.5:7b",
          configure() {},
          cancelInFlight() {},
          generatePostgameReview: async () => res,
        },
        autoDelayMs: 5,
      });
      return ctrl;
    };
    const turns = [{ turn: 8, reason: "missed_lethal", adviceText: "火球术", playedText: "寒冰箭" }];

    const offlineCtrl = makeCtrl({ ok: false, status: "offline", latencyMs: 12 });
    await offlineCtrl.startPostgameReview({ turns, result: "loss" });
    const offlineState = offlineCtrl.getState().postgame;
    assert(offlineState && offlineState.status === "ready", "模型失败也要出卡片（不能什么都不给）");
    assert(offlineState.source === "local" && offlineState.items.length === 1, `失败应降级本地，实际 ${JSON.stringify(offlineState)}`);
    offlineCtrl.clearPostgame();
    assert(offlineCtrl.getState().postgame === null, "收起后 postgame 必须为 null");
    offlineCtrl.dispose();

    const aiCtrl = makeCtrl({
      ok: true,
      status: "ready",
      latencyMs: 2100,
      model: "qwen2.5:7b",
      advice: { source: "ai", items: [{ turn: 8, diff: "d", takeaway: "t" }] },
    });
    await aiCtrl.startPostgameReview({ turns, result: "loss" });
    const aiState = aiCtrl.getState().postgame;
    assert(aiState.source === "ai" && aiState.items[0].turn === 8, `模型成功应直接用模型结果，实际 ${JSON.stringify(aiState)}`);
    aiCtrl.reset();
    assert(aiCtrl.getState().postgame === null, "下一局开局（reset）必须自动清空复盘卡");
    aiCtrl.dispose();
  }

  // 11) selectKeyTurns 去重：同一回合多条只留一条
  {
    const picked = selectKeyTurns([
      { turn: 6, tier: 1, reason: "core_missed" },
      { turn: 6, tier: 1, reason: "off_plan" },
      { turn: 4, tier: 2, reason: "pass" },
    ]);
    assert(picked.length === 2, `同一回合应去重，实际 ${picked.length}`);
  }

  // 12) 只攻击不打牌不算空过：判据靠解析器原始盘面的 numAttacksThisTurn
  //     （压缩快照里没有这个字段，所以 onState 必须额外收 board）
  {
    const tracker = new PostgameReviewTracker();
    const snap = mkSnap({ turn: 5, displayTurn: 3, mana: 3, hand: ["火球术"] });
    tracker.onState({
      boardSnapshot: snap,
      tactical: { hasLethal: false },
      coachState: coachReady(5, "火球术 → 英雄技能"),
      board: {
        active: true,
        isMyTurn: true,
        turn: 5,
        displayTurn: 3,
        availableMana: 3,
        friendlyMinions: [{ id: 7, numAttacksThisTurn: 1 }],
      },
    });
    endTurn(tracker, snap);
    assert(
      tracker.endGame({ result: "loss" }).turns.length === 0,
      "有随从攻击过就不能判「空过」"
    );
  }

  console.log("[18e] 通过!");
};
