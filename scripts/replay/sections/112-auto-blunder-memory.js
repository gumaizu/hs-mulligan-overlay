"use strict";
const fs = require("fs"), os = require("os"), path = require("path"), assert = require("assert");
const { autoCapturePostGameBlunders } = require("../../../src/core/autoBlunderCapture");
const { formatBadCaseLessonsSnippet } = require("../../../src/core/badCaseMemory");
const { runPostGameHindsightReview } = require("../../../src/core/postGameHindsightReview");
const { mkHindsightSnap } = require("../helpers/hindsightFixtures");
const { createBlunderLoop } = require("../../../src/main/blunderWiring");
const { maybeRunFreePlan } = require("../../../src/main/freePlanCoach");
const eq = assert.strictEqual, ok = (v, m) => assert.ok(v, m);
const list = (d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((n) => n.endsWith(".json")) : []);
const readAll = (d) => list(d).map((n) => JSON.parse(fs.readFileSync(path.join(d, n), "utf8")));

function testModeDedup(tmp) {
  const issue = { type: "missed_lethal", turn: 5, gameKey: "game", signature: "sig" };
  const savedModes = files => files.map(f => JSON.parse(fs.readFileSync(f, "utf8")).stateSnapshot.isArena);
  for (const key of ["game", "signature"]) {
    // 每次只碰撞一套键，避免另一套键掩盖漏判。
    const candidate = (isArena, i) => ({
      ...issue, isArena, bestPlay: isArena == null ? "UnknownBolt" : isArena ? "ArenaBolt" : "StandardBolt",
      ...(key === "game" ? { signature: "other-" + i } : { gameKey: "other-" + i }),
    });
    for (const history of [undefined, null, false, true]) {
      for (const mode of [null, false, true]) {
        const label = `${key}-${history}-to-${mode}`, dir = path.join(tmp, label);
        fs.mkdirSync(dir);
        const file = path.join(dir, "history.json");
        const bytes = JSON.stringify({ ...issue, blunderType: issue.type, stateSnapshot: { isArena: history } });
        fs.writeFileSync(file, bytes);
        const result = autoCapturePostGameBlunders([candidate(mode, 1)], { dir });
        const duplicate = (history ?? null) === mode;
        eq(result.captured, duplicate ? 0 : 1, label);
        eq(result.skippedDuplicate, duplicate ? 1 : 0, label);
        eq(fs.readFileSync(file, "utf8"), bytes, label);
        if (!duplicate && mode !== null) {
          const state = { isArena: mode, me: { hand: ["Bolt"] } };
          const snippet = formatBadCaseLessonsSnippet(state, { dir });
          ok(snippet.includes(mode ? "ArenaBolt" : "StandardBolt"), label);
          eq(formatBadCaseLessonsSnippet({ ...state, isArena: !mode }, { dir }), "", label);
        }
      }
    }
    const dir = path.join(tmp, "batch-" + key);
    const batch = [undefined, false, true, null, false, true].map(candidate);
    const result = autoCapturePostGameBlunders(batch, { dir, maxPerGame: batch.length });
    eq(result.captured, 3, key);
    eq(result.skippedDuplicate, 3, key);
    assert.deepStrictEqual(savedModes(result.files), [null, false, true], key);
    eq(autoCapturePostGameBlunders(batch, { dir, maxPerGame: batch.length }).skippedDuplicate, 6, key);
  }
  // 分次写入相同签名，即使同秒同名也要保留三份，不能覆盖前一次的文件。
  const dir = path.join(tmp, "same-signature");
  const files = [null, false, true].map(isArena => {
    const input = { ...issue, isArena, stateSnapshot: { isArena: false } };
    const result = autoCapturePostGameBlunders(input, { dir });
    eq(result.captured, 1);
    return result.files[0];
  });
  eq(list(dir).length, 3);
  assert.deepStrictEqual(savedModes(files), [null, false, true]);
}

async function testModeIsolation(tmp) {
  const dir = path.join(tmp, "bad-cases");
  let finishArena;
  const state = { gameSeq: 1, isArenaMatch: true, cloudClient: {
    configured: true, generatePostGameReview: () => new Promise(resolve => { finishArena = resolve; }),
  } };
  const loop = createBlunderLoop({ state, userDataDir: tmp, badCasesDir: dir, log: () => {} });
  const synced = [];
  loop.syncClient.recordAndSync = async b => synced.push(b);
  const snap = mkHindsightSnap(5, { myHp: 20, oppHp: 3, myAtk: 5 });
  function endGame(isArena, key) {
    loop.onGameCreate();
    loop.onTrackerSnapshot({ ...snap, isArena }, { hasLethal: true, lethalSteps: ["Bolt", key] });
    loop.onGameEnd({ fingerprint: key, result: "loss", turns: 6 });
  }
  endGame(true, "ArenaOnly");
  eq(typeof finishArena, "function");
  eq(synced.length, 0, "arena sync stays blocked");
  const arenaGame = state.lastHindsightGame;
  state.gameSeq++;
  state.isArenaMatch = false;
  state.cloudClient = null;
  endGame(false, "StandardOnly");
  eq(readAll(dir).length, 1, "standard saved before pending arena review");
  arenaGame.isArena = false; // 连原对象被复用也不能改写已发起的复盘。
  finishArena({ ok: false, status: "offline" });
  await new Promise(resolve => setImmediate(resolve));
  const records = readAll(dir);
  eq(records.length, 2);
  const standard = records.find(x => x.gameKey === "StandardOnly");
  const arena = records.find(x => x.gameKey === "ArenaOnly");
  eq(standard.stateSnapshot.isArena, false);
  eq(arena.stateSnapshot.isArena, true);
  eq(state.lastPostGameReview.gameKey, "StandardOnly");

  const old = { ...standard, gameKey: "old", signature: "old", blunder: { ...standard.blunder, bestPlay: "LegacyOnly" } };
  old.stateSnapshot = { ...standard.stateSnapshot };
  delete old.stateSnapshot.isArena;
  const file = path.join(dir, "old.json"), bytes = JSON.stringify(old, null, 2);
  fs.writeFileSync(file, bytes);
  // 无模式历史只对未知模式去重，不能挡住可召回的标准错题。
  const fresh = { ...old.blunder, bestPlay: "Bolt→FreshOnly" };
  eq(autoCapturePostGameBlunders({ gameKey: "old", isArena: false, blunders: [fresh] }, { dir }).captured, 1,
    "legacy record cannot block standard capture");
  const unknown = autoCapturePostGameBlunders({ gameKey: "unknown", localIssues: [
    { type: "missed_lethal", turn: 5, bestPlay: "Bolt→UnknownOnly" },
  ] }, { dir });
  eq(JSON.parse(fs.readFileSync(unknown.files[0], "utf8")).stateSnapshot.isArena, null);

  const board = mkHindsightSnap(5, { myHp: 5, oppHp: 20, myHand: ["Bolt"] }).boardSnapshot;
  board.me.hand[0].cost = 1;
  const prev = process.env.PORTABLE_EXECUTABLE_DIR;
  try {
    process.env.PORTABLE_EXECUTABLE_DIR = tmp;
    for (const isArena of [false, true, undefined]) {
      const ctx = { boardSnapshot: board, isArena };
      const snippet = formatBadCaseLessonsSnippet(ctx, { dir, maxItems: 5, maxChars: 1000 });
      let prompt;
      const ctrl = { _runToken: 0, cloudClient: {
        generateFreePlan: async text => { prompt = text; return { status: "cancelled" }; },
      } };
      await maybeRunFreePlan({ ctrl, ctx, plan: { mode: "full" }, silent: true });
      ok(prompt, "captured final free plan request");
      for (const text of [snippet, prompt]) {
        eq(text.includes("ArenaOnly"), isArena === true, "arena lessons");
        eq(text.includes("StandardOnly"), isArena === false, "standard lessons");
        eq(text.includes("FreshOnly"), isArena === false, "new standard lesson after legacy collision");
        ok(!/LegacyOnly|UnknownOnly/.test(text), "unknown lessons excluded");
      }
    }
    eq(formatBadCaseLessonsSnippet({ ...board, isArena: "false" }, { dir }), "");
    eq(fs.readFileSync(file, "utf8"), bytes, "legacy JSON unchanged");
  } finally {
    if (prev === undefined) delete process.env.PORTABLE_EXECUTABLE_DIR;
    else process.env.PORTABLE_EXECUTABLE_DIR = prev;
  }
}

module.exports = async function testAutoBlunderMemory() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hs-auto-blunder-"));
  try {
    // ① 高危入库，major_throw(1) 被过滤
    const dir1 = path.join(tmp, "s1");
    const review1 = {
      isArena: false,
      gameKey: "g-1001", oppClassZh: "德鲁伊",
      localIssues: [
        { type: "missed_lethal", turn: 6, detail: "空过未打 → 火球术→寒冰箭；错斩：6费已够斩杀别漏算" },
        { type: "missed_defense", turn: 4, detail: "贪铺场 → 盾牌格挡；漏防：对手场攻可斩杀应保命" },
        { type: "major_throw", turn: 5, detail: "错序 → 最优解；重大伏笔" },
      ],
    };
    const r1 = autoCapturePostGameBlunders(review1, { dir: dir1 });
    eq(r1.captured, 2, "lethal+defense captured");
    eq(r1.skippedLowSeverity, 1, "major_throw filtered");
    const recs1 = readAll(dir1);
    eq(recs1.length, 2, "two json on disk");
    ok(recs1.every((x) => x.source === "auto_blunder" && x.severity >= 2), "auto source + high severity");
    ok(recs1.some((x) => x.blunderType === "missed_lethal" && x.severity === 3), "lethal 3");
    ok(recs1.some((x) => x.blunderType === "missed_defense" && x.severity === 2), "defense 2");
    ok(!recs1.some((x) => x.blunderType === "major_throw"), "no major_throw");
    ok(recs1.every((x) => x.timestamp && x.stateSnapshot && x.coachPlan && x.guardAudit && x.note), "legacy schema");

    // ② 超限仅取最高危前 3 条
    const dir2 = path.join(tmp, "s2");
    const review2 = {
      gameKey: "g-1002",
      blunders: [
        { kind: "missed_defense", severity: 2, turn: 2, bestPlay: "火球术", tip: "漏防A" },
        { kind: "missed_lethal", severity: 3, turn: 7, bestPlay: "寒冰箭", tip: "错斩A" },
        { kind: "missed_defense", severity: 2, turn: 3, bestPlay: "盾牌格挡", tip: "漏防B" },
        { kind: "missed_lethal", severity: 3, turn: 8, bestPlay: "烈焰风暴", tip: "错斩B" },
        { kind: "missed_defense", severity: 2, turn: 4, bestPlay: "奥术飞弹", tip: "漏防C" },
      ],
    };
    eq(autoCapturePostGameBlunders(review2, { dir: dir2, maxPerGame: 3 }).captured, 3, "capped at 3");
    const recs2 = readAll(dir2);
    eq(recs2.length, 3, "three files");
    eq(recs2.filter((x) => x.severity === 3).length, 2, "both severity 3 kept");
    ok(recs2.some((x) => x.blunderType === "missed_defense"), "top3 has defense");

    // ③ 同局/同签名去重
    const r3 = autoCapturePostGameBlunders(review1, { dir: dir1 });
    eq(r3.captured, 0, "second run no capture");
    eq(r3.skippedDuplicate, 2, "both duplicates skipped");
    const dir3 = path.join(tmp, "s3");
    eq(autoCapturePostGameBlunders({ gameKey: "g-2001", blunders: [{ kind: "missed_lethal", severity: 3, turn: 5, signature: "SIG-XYZ", bestPlay: "火球术", tip: "错斩" }] }, { dir: dir3 }).captured, 1, "first sig captured");
    const rd = autoCapturePostGameBlunders({ gameKey: "g-2002", blunders: [{ kind: "missed_lethal", severity: 3, turn: 9, signature: "SIG-XYZ", bestPlay: "火球术", tip: "错斩" }] }, { dir: dir3 });
    eq(rd.captured, 0, "same signature skipped");
    eq(rd.skippedDuplicate, 1, "sig duplicate counted");

    // ④ 召回并去重
    const hitState = { isArena: false, displayTurn: 6, me: { hand: [{ name: "火球术" }] }, opp: { classZh: "德鲁伊" } };
    const snip = formatBadCaseLessonsSnippet(hitState, { dir: dir1, maxItems: 5 });
    ok(snip.startsWith("历史错题避坑: ") && snip.includes("火球术") && snip.includes("错斩"), `auto recall ${snip}`);
    const dir4 = path.join(tmp, "s4");
    fs.mkdirSync(dir4);
    const dupRec = (name, ts) => fs.writeFileSync(path.join(dir4, name), JSON.stringify({
      timestamp: ts, source: "auto_blunder", blunderType: "missed_lethal", severity: 3, signature: "SAME-SIG",
      gameKey: "g-" + name, turn: 6,
      stateSnapshot: { isArena: false, displayTurn: 6, me: { hand: [{ name: "火球术" }] }, opp: { classZh: "德鲁伊" } },
      coachPlan: { steps: [{ kind: "play", name: "火球术", text: "打出 火球术" }] },
      guardAudit: { warnings: ["错斩：6费已够斩杀别漏算：火球术"] }, note: "错斩：6费已够斩杀别漏算",
    }), "utf8");
    dupRec("a.json", "2026-12-17T10:00:00.000Z");
    dupRec("b.json", "2026-12-17T10:00:01.000Z");
    const snip2 = formatBadCaseLessonsSnippet(hitState, { dir: dir4, maxItems: 5 });
    eq((snip2.match(/曾有高危失误|曾漏打最优解/g) || []).length, 1, `deduped snippet ${snip2}`);
    ok(!snip.includes("严禁重犯") && snip.includes("曾漏打最优解"), `auto recall not inverted: ${snip}`);

    // ⑤ 复盘端到端安全触发且不改返回值
    const dir5 = path.join(tmp, "s5");
    const game = {
      key: "g-e2e-1", result: "loss", finalTurn: 8, myClassZh: "法师", oppClassZh: "德鲁伊",
      localIssues: [{ type: "missed_lethal", turn: 6, detail: "空过未打 → 火球术；错斩：6费已够斩杀" }],
      turns: [{ turn: 6, myHp: 20, oppHp: 6, myAtk: 2, oppAtk: 0, myPlays: [], oppPlays: [], aiPlays: [] }],
    };
    const rv = await runPostGameHindsightReview({ game, cloudClient: null, autoCapture: true, badCasesDir: dir5 });
    eq(rv.ok, false, "offline still not_configured");
    eq(rv.status, "not_configured", "status unchanged");
    ok(typeof rv.card === "string" && rv.card.length > 0, "card kept");
    ok(Array.isArray(rv.localIssues) && rv.localIssues.length === 1, "localIssues kept");
    eq(list(dir5).length, 1, "e2e captured one file");
    eq(readAll(dir5)[0].source, "auto_blunder", "e2e source");
    const dir6 = path.join(tmp, "s6");
    await runPostGameHindsightReview({ game, cloudClient: null, autoCapture: false, badCasesDir: dir6 });
    eq(list(dir6).length, 0, "autoCapture false writes nothing");

    // ⑥ 空/畸形输入兜底不抛错
    for (const bad of [null, undefined, {}, [], "x", 42, { gameKey: "g", blunders: [null, 1, "bad", { kind: "" }] }]) {
      const rr = autoCapturePostGameBlunders(bad, { dir: path.join(tmp, "bad") });
      eq(rr.captured, 0, "malformed captured 0");
      ok(Array.isArray(rr.files) && rr.files.length === 0, "malformed files empty");
    }
    eq(autoCapturePostGameBlunders({ blunders: [{ kind: "missed_lethal", severity: 3 }] }, { dir: path.join(tmp, "bad2") }).captured, 0, "missing key skipped");

    // ⑦ 多张实际出牌：detail 不得把实际出牌并进 bestPlay；结构化字段优先
    const dir7 = path.join(tmp, "s7");
    const multi = { type: "missed_defense", turn: 5, detail: "符文宝珠→石丘防御者 → 迅猛龙先锋→符文宝珠；5费优先打迅猛龙先锋→符文宝珠保命防反杀" };
    eq(autoCapturePostGameBlunders({ gameKey: "g-multi", localIssues: [multi] }, { dir: dir7 }).captured, 1, "multi captured");
    const rec7 = readAll(dir7)[0], bl7 = rec7.blunder;
    assert.deepStrictEqual(rec7.coachPlan.steps.map(s => s.name), ["迅猛龙先锋", "符文宝珠"]);
    ok(!JSON.stringify(rec7.stateSnapshot).includes("石丘防御者"), "实际独有牌不冒充推荐手牌");
    eq(bl7.actualPlay, "符文宝珠→石丘防御者", "actual keeps all played cards");
    eq(bl7.bestPlay, "迅猛龙先锋→符文宝珠", "best not polluted by actual");
    eq(bl7.tip, "5费优先打迅猛龙先锋→符文宝珠保命防反杀", "tip kept");
    const dir8 = path.join(tmp, "s8");
    autoCapturePostGameBlunders({ gameKey: "g-struct", localIssues: [{ ...multi, detail: "乱码 → 乱码", actualPlay: "波涛形塑→拉维兹", bestPlay: "膨水鳐→阿穆纳伊", tip: "保命", mana: { avail: 10, max: 6 } }] }, { dir: dir8 });
    const rec8 = readAll(dir8)[0];
    const bl8 = rec8.blunder;
    assert.deepStrictEqual(rec8.coachPlan.steps.map(s => s.name), ["膨水鳐", "阿穆纳伊"]);
    const dir9 = path.join(tmp, "s9");
    autoCapturePostGameBlunders([
      { ...multi, gameKey: "repeat", bestPlay: "麦芽岩浆→麦芽岩浆", actualPlay: "火球术" },
      { ...multi, gameKey: "empty", bestPlay: "", actualPlay: "火球术" },
    ], { dir: dir9 });
    const records = readAll(dir9);
    const steps = key => records.find(x => x.gameKey === key).coachPlan.steps.map(s => s.name);
    assert.deepStrictEqual(steps("repeat"), ["麦芽岩浆", "麦芽岩浆"]);
    assert.deepStrictEqual(steps("empty"), [], "空推荐不从实战或旧文字补牌");
    ok(bl8.actualPlay === "波涛形塑→拉维兹" && bl8.bestPlay === "膨水鳐→阿穆纳伊" && bl8.tip === "保命", "structured fields win");
    ok(rec8.stateSnapshot.me.mana && rec8.stateSnapshot.me.mana.avail === 10 && rec8.stateSnapshot.me.mana.max === 6, "mana recorded in snapshot");

    // ⑧ 严格边界：不伪造假手牌 + head===actualPlay 时不把实打拆成推荐步骤
    const dir10 = path.join(tmp, "s10");
    const issue = { type: "missed_defense", turn: 14, bestPlay: "甲→乙→丙", actualPlay: "丁→戊→己→庚" };
    const captured = autoCapturePostGameBlunders({ gameKey: "g-separate", localIssues: [
      issue,
      { ...issue, turn: 13, bestPlay: "甲→甲", stateSnapshot: { me: { hand: [{ name: "辛" }] } } },
      { ...issue, turn: 12, bestPlay: "", cards: ["丁"], name: "戊" },
    ] }, { dir: dir10 });
    eq(captured.captured, 3);
    const [first, second, third] = captured.files.map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
    eq(first.blunder.actualPlay, issue.actualPlay);
    eq(first.blunder.bestPlay, issue.bestPlay);
    assert.deepStrictEqual(first.stateSnapshot.me.hand, []);
    assert.deepStrictEqual(first.coachPlan.steps.map((s) => s.name), ["甲", "乙", "丙"]);
    assert.deepStrictEqual(second.stateSnapshot.me.hand, [{ name: "辛" }]);
    assert.deepStrictEqual(second.coachPlan.steps.map((s) => s.name), ["甲", "甲"]);
    assert.deepStrictEqual(third.coachPlan.steps, []);
    assert.deepStrictEqual(third.stateSnapshot.me.hand, []);
    const batch = autoCapturePostGameBlunders([
      { ...issue, gameKey: "g-array", bestPlay: "", detail: issue.actualPlay },
    ], { dir: dir10 });
    eq(batch.captured, 1);
    const onlyActual = JSON.parse(fs.readFileSync(batch.files[0], "utf8"));
    eq(onlyActual.blunder.actualPlay, issue.actualPlay);
    eq(onlyActual.blunder.bestPlay, "");
    assert.deepStrictEqual(onlyActual.coachPlan.steps, []);
    testModeDedup(tmp);
    await testModeIsolation(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  ok(!fs.existsSync(tmp), "temp dir cleaned");
};
