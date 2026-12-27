"use strict";

const { assert, fs, os, path } = require("../helpers");
const {
  MAX_BOARD_SUMMARY_CHARS,
  MAX_ACTUAL_PLAY_CHARS,
  MAX_BEST_PLAY_CHARS,
  MAX_TIP_CHARS,
  detectGameBlunder,
} = require("../../../src/core/blunderDetector");
const {
  MAX_LOCAL_BLUNDERS,
  MAX_QUEUE_SIZE,
  BlunderSyncClient,
} = require("../../../src/core/blunderSyncClient");
const { selectBlunderReminder } = require("../../../src/core/blunderAlert");
const { renderOpponentRadarBar } = require("../../../src/renderer/trackerCoach");
const { GUIDE_JARGON_RE } = require("../../../src/core/combatInsightsGuide");

function makeSnap({
  avail = 6,
  myHp = 20,
  myArmor = 0,
  oppHp = 10,
  oppArmor = 0,
  myMinions = [],
  oppMinions = [],
  hand = [],
} = {}) {
  return {
    active: true,
    isMyTurn: true,
    mana: { avail, max: avail },
    me: { hp: myHp, armor: myArmor, minions: myMinions, hand, spellPower: 0 },
    opp: { hp: oppHp, armor: oppArmor, minions: oppMinions },
  };
}

module.exports = async function testBlunderLoop() {
  console.log("\n=== 66. 二期闭环：错斩/伏笔抓捕 / 云端补传队列 / 同对局回流提醒 ===");

  // 1) 三类严苛触发 + 反向防误报 + 单局最多 1 条（最高严重度）+ 脱敏与长度校验
  {
    // 1a. missed_lethal (severity=3) 与单局最高严重度优先（同局含 missed_defense）
    const lethalSnap = makeSnap({
      avail: 4,
      myHp: 8,
      oppHp: 8,
      oppArmor: 2, // 敌有效血量 10
      myMinions: [{ id: "m1", name: "冰风雪人", atk: 4, hp: 5, rem: 1, canHitFace: true }],
      oppMinions: [{ id: "o1", name: "石拳食人魔", atk: 8, hp: 7 }],
      hand: [
        { id: "h1", name: "火球术", cardId: "CS2_029", cost: 4, type: "S", damage: 6 },
        { id: "h2", name: "森金持盾卫士", cardId: "CS2_179", cost: 4, type: "M", atk: 3, hp: 5, taunt: true },
      ],
    });
    const missedLethal = detectGameBlunder({
      matchKey: "match-1",
      mySlug: "yogg-warrior",
      oppSlug: "cthun-shaman",
      oppCls: "萨满祭司",
      result: "loss",
      finalTurn: 9,
      playerNames: ["张三玩家"],
      turns: [
        {
          turn: 7,
          boardSnapshot: lethalSnap,
          actualPlays: [], // 既没斩杀也没架墙
          oppSurvived: true,
          oppKilledUsNextTurn: true,
        },
        {
          turn: 8,
          boardSnapshot: makeSnap({
            avail: 8,
            myHp: 6,
            oppHp: 18,
            oppMinions: [{ id: "o2", name: "海巨人", atk: 8, hp: 8 }],
            hand: [{ id: "h3", name: "焦油爬行者", cost: 3, type: "M", atk: 1, hp: 5, taunt: true }],
          }),
          actualPlays: [],
          oppKilledUsNextTurn: true,
        },
      ],
    });
    assert(
      missedLethal &&
        missedLethal.kind === "missed_lethal" &&
        missedLethal.severity === 3 &&
        missedLethal.oppSlug === "cthun-shaman" &&
        missedLethal.oppCls === "萨满祭司",
      `同局应仅输出最高严重度 missed_lethal，实际 ${JSON.stringify(missedLethal)}`
    );

    // 反向断言：嘲讽挡住且手牌打不满伤害时绝不误报错斩
    const tauntBlocked = detectGameBlunder({
      matchKey: "match-taunt",
      mySlug: "yogg-warrior",
      oppSlug: "cthun-shaman",
      result: "loss",
      finalTurn: 8,
      turns: [
        {
          turn: 7,
          boardSnapshot: makeSnap({
            avail: 4,
            myHp: 25,
            oppHp: 8,
            myMinions: [{ id: "m1", name: "冰风雪人", atk: 4, hp: 5, rem: 1, canHitFace: true }],
            oppMinions: [{ id: "o1", name: "嘲讽怪", atk: 2, hp: 6, taunt: true }],
            hand: [{ id: "h1", name: "火球术", cardId: "CS2_029", cost: 4, type: "S", damage: 6 }],
          }),
          actualPlays: [],
          oppSurvived: true,
        },
      ],
    });
    assert(tauntBlocked === null, "有嘲讽挡住场攻且直伤不足时绝不能误报错斩");

    // 1b. missed_defense (severity=2) + 反向（未致命 / 下回合没死）
    const defSnap = makeSnap({
      avail: 3,
      myHp: 6,
      oppHp: 22,
      oppMinions: [{ id: "o1", name: "库卡隆", atk: 7, hp: 5 }],
      hand: [{ id: "h1", name: "焦油爬行者", cost: 3, type: "M", atk: 1, hp: 5, taunt: true }],
    });
    const missedDef = detectGameBlunder({
      matchKey: "match-def",
      mySlug: "yogg-warrior",
      oppSlug: "aggro-shaman",
      oppCls: "萨满祭司",
      result: "loss",
      finalTurn: 6,
      turns: [{ turn: 5, boardSnapshot: defSnap, actualPlays: [], oppKilledUsNextTurn: true }],
    });
    assert(
      missedDef && missedDef.kind === "missed_defense" && missedDef.severity === 2,
      `明牌被斩且有嘲讽未交导致下回合阵亡应抓捕 missed_defense，实际 ${JSON.stringify(missedDef)}`
    );

    const notDeadNext = detectGameBlunder({
      matchKey: "match-def-no",
      mySlug: "yogg-warrior",
      oppSlug: "aggro-shaman",
      result: "win",
      finalTurn: 9,
      turns: [{ turn: 5, boardSnapshot: defSnap, actualPlays: [], oppKilledUsNextTurn: false }],
    });
    assert(notDeadNext === null, "对手未在下回合击杀我方时不得误报 missed_defense");

    // 1c. major_throw (severity=1) + 反向（回合<4、>2回合后才输、小分差不误报）
    const throwSnap = makeSnap({
      avail: 6,
      myHp: 24,
      oppHp: 25,
      oppMinions: [{ id: "o1", name: "大怪", atk: 6, hp: 6 }],
      hand: [
        { id: "h1", name: "白银之手新兵", cost: 1, type: "M", atk: 1, hp: 1 },
        { id: "h2", name: "石拳食人魔", cost: 6, type: "M", atk: 6, hp: 7 },
      ],
    });
    const majorThrow = detectGameBlunder({
      matchKey: "match-throw",
      mySlug: "yogg-warrior",
      oppSlug: "cthun-shaman",
      oppCls: "萨满祭司",
      result: "loss",
      finalTurn: 7,
      turns: [
        {
          turn: 5,
          boardSnapshot: throwSnap,
          actualPlays: [{ id: "h1", name: "白银之手新兵", cost: 1, type: "M", atk: 1, hp: 1 }],
        },
      ],
    });
    assert(
      majorThrow && majorThrow.kind === "major_throw" && majorThrow.severity === 1,
      `T>=4 极大模拟分差且<=2回合内落败应抓捕 major_throw，实际 ${JSON.stringify(majorThrow)}`
    );

    const noEarlyThrow = detectGameBlunder({
      matchKey: "match-early",
      mySlug: "yogg-warrior",
      oppSlug: "cthun-shaman",
      result: "loss",
      finalTurn: 4,
      turns: [
        {
          turn: 3,
          boardSnapshot: throwSnap,
          actualPlays: [{ id: "h1", name: "白银之手新兵", cost: 1, type: "M", atk: 1, hp: 1 }],
        },
      ],
    });
    assert(noEarlyThrow === null, "回合<4不得触发 major_throw");

    const noLateLossThrow = detectGameBlunder({
      matchKey: "match-far",
      mySlug: "yogg-warrior",
      oppSlug: "cthun-shaman",
      result: "loss",
      finalTurn: 9,
      turns: [
        {
          turn: 5,
          boardSnapshot: throwSnap,
          actualPlays: [{ id: "h1", name: "白银之手新兵", cost: 1, type: "M", atk: 1, hp: 1 }],
        },
      ],
    });
    assert(noLateLossThrow === null, "超过2回合后才输掉不得触发 major_throw");

    const smallGapNoThrow = detectGameBlunder({
      matchKey: "match-small",
      mySlug: "yogg-warrior",
      oppSlug: "cthun-shaman",
      result: "loss",
      finalTurn: 6,
      turns: [
        {
          turn: 5,
          boardSnapshot: makeSnap({
            avail: 2,
            myHp: 25,
            oppHp: 25,
            hand: [
              { id: "h1", name: "狗头人", cost: 2, type: "M", atk: 2, hp: 2 },
              { id: "h2", name: "工程师学徒", cost: 2, type: "M", atk: 1, hp: 1 },
            ],
          }),
          actualPlays: [{ id: "h2", name: "工程师学徒", cost: 2, type: "M", atk: 1, hp: 1 }],
        },
      ],
    });
    assert(smallGapNoThrow === null, "小分差(<65)绝不能误报 major_throw");

    // 1d. 脱敏、字段长度上限、确定性 dedupeKey 与零黑话
    const dirty = detectGameBlunder({
      matchKey: "match-dirty",
      mySlug: "yogg-warrior",
      oppSlug: "cthun-shaman",
      oppCls: "萨满祭司",
      result: "loss",
      finalTurn: 8,
      playerNames: ["SecretPlayer"],
      turns: [
        {
          turn: 8,
          boardSnapshot: makeSnap({
            avail: 4,
            oppHp: 6,
            hand: [{ id: "h1", name: "火球术SecretPlayer", cardId: "CS2_029", cost: 4, type: "S", damage: 6 }],
          }),
          tactical: { hasLethal: true, lethalSteps: ["PlayerOne#5123 打火球术 pp"] },
          actualPlays: [{ name: "OppGuy#9988 空过", cost: 0 }],
          oppSurvived: true,
        },
      ],
    });
    const repeat = detectGameBlunder({
      matchKey: "match-dirty",
      mySlug: "yogg-warrior",
      oppSlug: "cthun-shaman",
      oppCls: "萨满祭司",
      result: "loss",
      finalTurn: 8,
      turns: [
        {
          turn: 8,
          boardSnapshot: makeSnap({ avail: 4, oppHp: 6 }),
          tactical: { hasLethal: true, lethalSteps: ["打火球术"] },
          actualPlays: [],
          oppSurvived: true,
        },
      ],
    });
    assert(dirty && repeat && dirty.dedupeKey === repeat.dedupeKey, "同局同回合同类 dedupeKey 必须确定一致");
    assert(
      !/#\d+/.test(JSON.stringify(dirty)) &&
        !dirty.bestPlay.includes("SecretPlayer") &&
        !GUIDE_JARGON_RE.test(JSON.stringify(dirty)) &&
        dirty.boardSummary.length <= MAX_BOARD_SUMMARY_CHARS &&
        dirty.actualPlay.length <= MAX_ACTUAL_PLAY_CHARS &&
        dirty.bestPlay.length <= MAX_BEST_PLAY_CHARS &&
        dirty.tip.length <= MAX_TIP_CHARS,
      `脱敏与长度上限校验失败: ${JSON.stringify(dirty)}`
    );
  }

  // 同一个结算器要区分实际战局和假设打法。
  {
    const check = (snap, extra = {}) => detectGameBlunder({
      matchKey: "combat", result: "loss", finalTurn: 4,
      turns: [{ turn: 3, boardSnapshot: snap, actualPlays: [], ...extra }],
    });
    const magma = { id: "a", name: "麦芽岩浆", cardId: "VAC_323", type: "S", cost: 2 };
    const low = makeSnap({ avail: 2, oppHp: 1, hand: [magma] });
    assert.strictEqual(check(low).kind, "missed_lethal", "空场也能靠麦芽岩浆斩杀");
    assert.strictEqual(check(low, { endBoardSnapshot: makeSnap({ oppHp: 0 }) }), null);
    assert.strictEqual(check(low, { actualPlays: [magma] }), null);
    assert.strictEqual(check(makeSnap({ oppHp: 1, hand: [{ ...magma, cantPlay: true }] })), null);
    const ice = { name: "单冻", text: "冻结一个敌方随从。", type: "S", cost: 2, freeze: true };
    const danger = makeSnap({ avail: 2, myHp: 4, hand: [ice],
      oppMinions: [{ atk: 4, hp: 3 }, { atk: 4, hp: 3 }] });
    assert.strictEqual(check(danger), null, "单冻不能冻住全场");
    ice.text = "冻结所有敌方随从。";
    assert.strictEqual(check(danger).kind, "missed_defense");
    assert.strictEqual(check(danger, { oppKilledUsNextTurn: false }), null);
    danger.opp.weapon = { atk: 4, durability: 1 };
    assert.strictEqual(check(danger), null, "冻随从不能阻止武器斩杀");
    danger.opp.weapon.durability = 0;
    assert.strictEqual(check(danger).kind, "missed_defense", "零耐久无武器伤害");
    danger.me.hand = [{ name: "复生墙", cost: 2, type: "M", taunt: true, hp: 1, atk: 0, reborn: true }];
    assert.strictEqual(check(danger).kind, "missed_defense", "复生墙能挡两次攻击");
    danger.me.hand[0].reborn = false;
    assert.strictEqual(check(danger), null, "普通墙只能挡一次");
    danger.me.hand = [];
    const expensive = { name: "叠甲", cost: 3, armor: 9, type: "S" };
    assert.strictEqual(check(danger, { candidateLines: [{ plays: [expensive] }] }), null, "超费不能救命");
  }

  // 2) 云端同步、离线队列、无 Token 本地双用与上限
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-blunder-sync-"));
  try {
    let netCalls = 0;
    const noTokenClient = new BlunderSyncClient({
      storageDir: tmpDir,
      token: "",
      fetchImpl: async () => {
        netCalls += 1;
        return { ok: true, json: async () => ({ blunders: [] }) };
      },
    });
    const rec1 = {
      dedupeKey: "k1",
      mySlug: "yogg-warrior",
      oppSlug: "cthun-shaman",
      oppCls: "萨满祭司",
      turn: 8,
      kind: "missed_lethal",
      severity: 3,
      tip: "8费手握直伤先算场攻总斩杀",
      createdAt: "2026-12-16T01:00:00.000Z",
    };
    const localOnly = await noTokenClient.recordAndSync(rec1);
    assert(localOnly.savedLocal && !localOnly.uploaded && netCalls === 0, "无 Token 必须仅落盘本地且零上传请求");
    assert(
      noTokenClient.getLocalMatchupBlunders("yogg-warrior", "cthun-shaman").length === 1,
      "无 Token 时本地回流列表应立即可用"
    );

    // 有 Token：先 503 进队列，再重启恢复 200 补传出队 + 幂等去重 + 远程合并
    let failMode = true;
    const seenPosts = [];
    const tokenDir = path.join(tmpDir, "with-token");
    const mockFetch = async (url, init = {}) => {
      if (init.method === "POST") {
        if (failMode) return { ok: false, status: 503 };
        const headers = init.headers || {};
        assert(headers["X-Blunder-Token"] === "tok-xyz", "POST 必须携带 X-Blunder-Token");
        seenPosts.push(JSON.parse(init.body));
        return { ok: true, status: 200 };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          blunders: [
            rec1,
            {
              dedupeKey: "k-remote",
              mySlug: "yogg-warrior",
              oppSlug: "cthun-shaman",
              turn: 6,
              kind: "missed_defense",
              severity: 2,
              tip: "6费先架嘲讽挡住场攻",
              createdAt: "2026-12-16T00:50:00.000Z",
            },
          ],
        }),
      };
    };

    const syncClient = new BlunderSyncClient({ storageDir: tokenDir, token: "tok-xyz", fetchImpl: mockFetch });
    const queued = await syncClient.recordAndSync(rec1);
    assert(queued.savedLocal && queued.queued && syncClient.pending.length === 1, "503 失败应留在待传队列");

    failMode = false;
    const restarted = new BlunderSyncClient({ storageDir: tokenDir, token: "tok-xyz", fetchImpl: mockFetch });
    const flushed = await restarted.flushQueue();
    assert(flushed.sent === 1 && restarted.pending.length === 0 && seenPosts.length === 1, "恢复联网后应静默补传并出队");

    await restarted.recordAndSync(rec1); // 幂等写入验证本地不重复
    assert(restarted.localRecords.length === 1, "同 dedupeKey 本地落盘必须去重");

    const merged = await restarted.fetchMatchupBlunders("yogg-warrior", "cthun-shaman");
    assert(merged.length === 2 && merged[0].dedupeKey === "k1", "GET 应合并云端与本地并按 dedupeKey 去重");

    // 断网降级到本地
    const offlineFetchClient = new BlunderSyncClient({
      storageDir: tokenDir,
      token: "tok-xyz",
      fetchImpl: async () => {
        throw new Error("ENOTFOUND");
      },
    });
    const fallback = await offlineFetchClient.fetchMatchupBlunders("yogg-warrior", "cthun-shaman");
    assert(fallback.length === 1 && fallback[0].dedupeKey === "k1", "断网拉取应静默回退本地");

    // 容量上限验证：本地 100 / 队列 50
    for (let i = 0; i < 120; i++) {
      restarted.recordLocal({ ...rec1, dedupeKey: `cap-${i}` });
      restarted.enqueue({ ...rec1, dedupeKey: `q-${i}` });
    }
    assert(
      restarted.localRecords.length === MAX_LOCAL_BLUNDERS && restarted.pending.length === MAX_QUEUE_SIZE,
      "本地与队列容量上限应严格生效"
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3) 同对局 [turn-1, turn] 定点亮灯回流 + 非对应回合/非对应对手静默隐藏 + UI 渲染
  {
    const blunders = [
      {
        dedupeKey: "b1",
        mySlug: "yogg-warrior",
        oppSlug: "cthun-shaman",
        turn: 8,
        kind: "major_throw",
        severity: 1,
        tip: "别贪高费大哥",
      },
      {
        dedupeKey: "b2",
        mySlug: "yogg-warrior",
        oppSlug: "cthun-shaman",
        turn: 8,
        kind: "missed_lethal",
        severity: 3,
        tip: "8费手握直伤先算场攻总斩杀",
      },
      {
        dedupeKey: "b3",
        mySlug: "yogg-warrior",
        oppSlug: "aggro-shaman",
        turn: 5,
        kind: "missed_defense",
        severity: 2,
        tip: "5费先架墙",
      },
    ];

    assert(
      selectBlunderReminder({ blunders, currentTurn: 6, mySlug: "yogg-warrior", oppSlug: "cthun-shaman", radarState: "locked" }) === null,
      "非 [turn-1, turn] 回合必须隐藏"
    );
    assert(
      selectBlunderReminder({ blunders, currentTurn: 9, mySlug: "yogg-warrior", oppSlug: "cthun-shaman", radarState: "locked" }) === null,
      "超过踩坑回合后必须隐藏"
    );
    assert(
      selectBlunderReminder({ blunders, currentTurn: 8, mySlug: "yogg-warrior", oppSlug: "cthun-shaman", radarState: "unknown" }) === null,
      "雷达未识别(unknown)时不得显示回流提醒"
    );

    const hit7 = selectBlunderReminder({
      blunders,
      currentTurn: 7,
      mySlug: "yogg-warrior",
      oppSlug: "cthun-shaman",
      radarState: "likely",
    });
    assert(
      hit7 && hit7.text === "往期踩坑(第8回合)：8费手握直伤先算场攻总斩杀" && hit7.severity === 3,
      `第7回合(turn-1)应点亮最高严重度坑位，实际 ${JSON.stringify(hit7)}`
    );

    const hit8 = selectBlunderReminder({
      blunders,
      currentTurn: 8,
      mySlug: "yogg-warrior",
      oppSlug: "cthun-shaman",
      radarState: "locked",
    });
    assert(hit8 && hit8.dedupeKey === "b2", "第8回合(turn)应保持点亮最高严重度坑位");

    const barEl = { hidden: true, className: "", innerHTML: "" };
    renderOpponentRadarBar(barEl, { state: "locked", name: "克苏恩萨", alert: null, blunderAlert: hit8 });
    assert(
      !barEl.hidden &&
        barEl.innerHTML.includes("radar-blunder") &&
        barEl.innerHTML.includes("往期踩坑(第8回合)：8费手握直伤先算场攻总斩杀"),
      "UI 应在雷达栏下额外亮出 1 条极简回流提醒"
    );

    renderOpponentRadarBar(barEl, { state: "locked", name: "克苏恩萨", alert: null, blunderAlert: null });
    assert(!barEl.innerHTML.includes("radar-blunder"), "无踩坑提醒时不得渲染 radar-blunder");
  }

  console.log("  [PASS] 三类严苛抓捕 / 脱敏 / 离线补传队列 / [turn-1,turn] 定点回流提醒");
};
