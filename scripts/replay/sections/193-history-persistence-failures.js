"use strict";

// 193. C09 回归：对局历史持久化失败语义（JSON 战绩库 + JSONL 复盘库）。
// 覆盖：增删改清空失败不留脏内存、原文件完整、临时文件清理、替换失败、安全重试、重载一致、容量淘汰 vs I/O 失败、同 id 合并、Hub/面板无虚假成功。
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { writeFileAtomic } = require("../../../src/core/atomicFileWrite");
const { MatchHistoryStore: JsonStore, formatLocalDateKey } = require("../../../src/core/matchHistory");
const { MatchHistoryStore: JsonlStore, DEFAULT_MAX_ENTRIES } = require("../../../src/main/matchHistoryStore");
const { registerIpcHandlers } = require("../../../src/main/ipcHandlers");
const { registerHubIpc } = require("../../../src/main/hubIpc");
const { recordGameStart, recordGameReview } = require("../../../src/main/historyRecorder");

const ioErr = (code) => Object.assign(new Error(code), { code });
const VDIR = path.join(os.tmpdir(), "hs-193-virtual");

/** 内存虚拟磁盘 + 可按步骤注入失败的 fs 桩（write 失败 = 写一半即 ENOSPC）。 */
function createVirtualDisk() {
  const files = new Map(), mode = { fail: "" }, calls = []; // fail: "" | "mkdir" | "write" | "rename"
  const at = (p) => path.resolve(String(p));
  const fsImpl = {
    existsSync: (p) => files.has(at(p)),
    readFileSync: (p) => { if (!files.has(at(p))) throw ioErr("ENOENT"); return files.get(at(p)); },
    mkdirSync: () => { calls.push("mkdir"); if (mode.fail === "mkdir") throw ioErr("EACCES"); },
    writeFileSync: (p, d) => { calls.push("write"); if (mode.fail === "write") { files.set(at(p), String(d).slice(0, 8)); throw ioErr("ENOSPC"); } files.set(at(p), String(d)); },
    renameSync: (a, b) => { calls.push("rename"); if (mode.fail === "rename") throw ioErr("EPERM"); files.set(at(b), files.get(at(a))); files.delete(at(a)); },
    unlinkSync: (p) => { calls.push("unlink"); if (!files.has(at(p))) throw ioErr("ENOENT", "no such file"); files.delete(at(p)); },
  };
  return { fsImpl, files, mode, calls, tmpFiles: () => [...files.keys()].filter((k) => k.includes(".tmp.")) };
}

/** 真实磁盘 + 仅对临时文件注入「写一半失败」的 fs 包装。 */
function createRealDiskWithFlakyTmp() {
  const state = { fail: true };
  const fsImpl = { ...fs, writeFileSync(p, d, enc) {
    if (state.fail && String(p).includes(".tmp.")) { fs.writeFileSync(p, String(d).slice(0, 8), enc); throw ioErr("ENOSPC"); }
    return fs.writeFileSync(p, d, enc);
  } };
  return { fsImpl, state };
}

const mkMatch = (i, x = {}) => { const ts = Date.UTC(2026, 11, 30, 0, 0, i); return { id: `j-${i}`, fingerprint: `fp-${i}`, timestamp: ts, dateKey: formatLocalDateKey(new Date(ts)), deckName: "任务法", playerClassZh: "法师", oppClassZh: "牧师", oppArchetype: "", isCoin: i % 2 === 0, result: i % 2 ? "win" : "loss", turns: 10 + i, durationSec: 600 + i, ...x }; };
const mkEntry = (i, x = {}) => ({ id: `m-${String(i).padStart(3, "0")}`, endedAt: new Date(Date.UTC(2026, 11, 30, 0, 0, i)).toISOString(), result: i % 2 ? "win" : "loss", turns: 5 + (i % 10), mySlug: "burn-mage", myName: "直伤法", oppSlug: "quest-priest", oppName: "任务牧", status: "recorded", reviewReason: "", review: null, ...x });
const ids = (l) => l.map((e) => e.id);
const json = (file, disk) => new JsonStore(file, { fsImpl: disk.fsImpl }), jsonl = (file, disk) => new JsonlStore(file, { fsImpl: disk.fsImpl });

/** 失败后统一断言：返回值、内存未变、磁盘逐字节一致、无临时文件、记录了 lastWriteError。 */
function kept(store, disk, file, memBefore, diskBefore, result, expected) {
  assert.deepStrictEqual(result, expected);
  assert.strictEqual(JSON.stringify(store.matches || store.entries), memBefore, "失败后内存不得变化");
  assert.strictEqual(disk.files.get(file), diskBefore, "失败后原文件必须逐字节一致");
  assert.deepStrictEqual(disk.tmpFiles(), [], "不得残留临时文件");
  assert(store.lastWriteError instanceof Error, "lastWriteError 应记录失败原因");
}
const fakeIpc = () => { const handlers = {}; return { handlers, ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } } }; };

function testAtomicHelper() {
  const disk = createVirtualDisk(), file = path.join(VDIR, "a.txt");
  writeFileAtomic(file, "v1", { fsImpl: disk.fsImpl });
  assert.strictEqual(disk.files.get(file), "v1");
  disk.mode.fail = "write";
  assert.throws(() => writeFileAtomic(file, "v2", { fsImpl: disk.fsImpl }), /ENOSPC/);
  assert.deepStrictEqual([disk.files.get(file), disk.tmpFiles().length], ["v1", 0], "写失败不得碰原文件且清理半截临时文件");
  disk.mode.fail = "rename";
  assert.throws(() => writeFileAtomic(file, "v3", { fsImpl: disk.fsImpl }), /EPERM/);
  assert.deepStrictEqual([disk.tmpFiles().length, disk.calls[disk.calls.length - 1]], [0, "unlink"], "替换失败不得碰原文件且清理临时文件");
  disk.mode.fail = "mkdir";
  assert.throws(() => writeFileAtomic(file, "v4", { fsImpl: disk.fsImpl }), /EACCES/);
  assert.throws(() => writeFileAtomic("", "x", { fsImpl: disk.fsImpl }), /filePath/);
  disk.mode.fail = "";
  writeFileAtomic(file, "v5", { fsImpl: disk.fsImpl });
  assert.strictEqual(disk.files.get(file), "v5", "故障解除后可直接重试");
  console.log("  [PASS] 193-1：原子写入辅助模块：成功 / 写失败 / 替换失败 / 建目录失败与清理");
}

function testJsonAddFailureAndRetry() {
  const disk = createVirtualDisk(), file = path.join(VDIR, "match-history.json"), store = json(file, disk);
  assert.strictEqual(store.recordMatch(mkMatch(1)).added, true);
  const mem = () => JSON.stringify(store.matches), diskBefore = disk.files.get(file), memBefore = mem(), statsBefore = store.getStats();
  const check = (r, e) => kept(store, disk, file, memBefore, diskBefore, r, e);
  disk.mode.fail = "write";
  check(store.recordMatch(mkMatch(2)), { added: false, reason: "write_failed" });
  assert.deepStrictEqual(store.getStats(), statsBefore, "统计口径不得受失败影响");
  disk.mode.fail = "rename"; disk.calls.length = 0;
  check(store.recordMatch(mkMatch(2)), { added: false, reason: "write_failed" });
  assert.deepStrictEqual(disk.calls, ["mkdir", "write", "rename", "unlink"], "替换失败路径：写临时 → rename 失败 → 清理");
  disk.mode.fail = "";
  assert.strictEqual(store.lastWriteError.code, "EPERM");
  assert.strictEqual(store.recordMatch(mkMatch(2)).added, true, "失败后重试不得被当成重复");
  assert.deepStrictEqual(store.recordMatch(mkMatch(2)), { added: false, duplicate: true }, "成功后 lastWriteError 复位且去重照旧");
  const reloaded = json(file, disk);
  assert.deepStrictEqual(reloaded.matches, store.matches, "重新加载与内存一致");
  assert.deepStrictEqual(reloaded.getStats(), store.getStats());
  const parsed = JSON.parse(disk.files.get(file)), rec = parsed.matches[1];
  assert.deepStrictEqual([parsed.version, parsed.matches.length, rec.deckName, rec.oppClassZh, rec.isCoin], [1, 2, "任务法", "牧师", true], "数据结构与字段值保留");
  assert.deepStrictEqual(Object.keys(rec).sort(), ["dateKey", "deckName", "durationSec", "fingerprint", "id", "isCoin", "oppArchetype", "oppClassZh", "playerClassZh", "result", "timestamp", "turns"], "记录字段结构保留");
  console.log("  [PASS] 193-2：JSON 新增失败（写/替换）不留脏内存、不登记指纹、可重试、结构与统计不变");
}

function testJsonDeleteAndClearFailures() {
  const disk = createVirtualDisk(), file = path.join(VDIR, "match-history.json"), empty = json(file, disk);
  assert.deepStrictEqual([empty.clearAll(), empty.clearToday(), empty.deleteMatch("x")], [{ removedCount: 0 }, { removedCount: 0 }, { deleted: false }], "空库操作保持原返回形状");
  assert.deepStrictEqual(disk.calls, [], "空库操作不写盘");
  const store = json(file, disk), now = new Date(2026, 11, 30, 12, 0, 0);
  for (const m of [mkMatch(1), mkMatch(2), { ...mkMatch(3), dateKey: "2026-12-29" }]) assert.strictEqual(store.recordMatch(m).added, true);
  disk.calls.length = 0;
  assert.deepStrictEqual([store.deleteMatch("nope"), store.clearToday(new Date(2020, 0, 1))], [{ deleted: false }, { removedCount: 0 }], "无变化操作保持原返回形状");
  assert.deepStrictEqual(disk.calls, [], "无变化操作不写盘");
  const mem = () => JSON.stringify(store.matches), memBefore = mem(), diskBefore = disk.files.get(file);
  const check = (r, e) => kept(store, disk, file, memBefore, diskBefore, r, e);
  disk.mode.fail = "write";
  check(store.deleteMatch("j-1"), { deleted: false, reason: "write_failed" });
  check(store.clearToday(now), { removedCount: 0, reason: "write_failed" });
  check(store.clearAll(), { removedCount: 0, reason: "write_failed" });
  disk.mode.fail = "rename";
  check(store.clearAll(), { removedCount: 0, reason: "write_failed" });
  disk.mode.fail = "";
  assert.deepStrictEqual([store.deleteMatch("j-1"), store.clearToday(now), store.clearAll()], [{ deleted: true }, { removedCount: 1 }, { removedCount: 1 }], "重试成功：仅移除今日 → 清空剩余");
  assert.deepStrictEqual([json(file, disk).matches.length, JSON.parse(disk.files.get(file)).matches.length], [0, 0], "清空落盘后重新加载为空");
  console.log("  [PASS] 193-3：JSON 删除 / 清今日 / 清空失败语义 + 重试 + 空操作形状不变");
}

function testRealDiskPartialTmpWrite() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-193-real-"));
  try {
    const jf = path.join(dir, "match-history.json"), lf = path.join(dir, "match-history.jsonl");
    new JsonStore(jf).recordMatch(mkMatch(1));
    const seed = new JsonlStore(lf); seed.add(mkEntry(1)); seed.add(mkEntry(2));
    const jBefore = fs.readFileSync(jf, "utf8"), lBefore = fs.readFileSync(lf, "utf8"), tmpLeft = () => fs.readdirSync(dir).filter((f) => f.includes(".tmp."));
    const flaky = createRealDiskWithFlakyTmp(), jStore = json(jf, flaky), lStore = jsonl(lf, flaky);
    assert.deepStrictEqual([jStore.matches.length, ids(lStore.list())], [1, ["m-002", "m-001"]]);
    assert.deepStrictEqual([jStore.recordMatch(mkMatch(2)), lStore.add(mkEntry(3)), lStore.delete("m-001")], [{ added: false, reason: "write_failed" }, null, false]);
    assert.deepStrictEqual([fs.readFileSync(jf, "utf8"), fs.readFileSync(lf, "utf8")], [jBefore, lBefore], "真实磁盘：两库原文件完整");
    assert.deepStrictEqual([tmpLeft().length, jStore.matches.length, ids(lStore.list())], [0, 1, ["m-002", "m-001"]], "无临时文件残留，内存未变");
    flaky.state.fail = false;
    assert.deepStrictEqual([jStore.recordMatch(mkMatch(2)).added, lStore.add(mkEntry(3)).id], [true, "m-003"], "故障解除后可重试");
    assert.deepStrictEqual([tmpLeft().length, new JsonStore(jf).matches.length, ids(new JsonlStore(lf).list())], [0, 2, ["m-003", "m-002", "m-001"]]);
    assert.deepStrictEqual(new JsonlStore(lf).list(), lStore.list(), "重新加载与内存一致");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  console.log("  [PASS] 193-4：真实磁盘临时文件写一半失败 → 原文件完整、无残留、可重试");
}

function testJsonlAddUpsertDeleteFailures() {
  const disk = createVirtualDisk(), file = path.join(VDIR, "match-history.jsonl"), store = jsonl(file, disk);
  for (const i of [1, 2, 3]) assert.strictEqual(store.add(mkEntry(i)).id, `m-00${i}`);
  const mem = () => JSON.stringify(store.list()), memBefore = mem(), diskBefore = disk.files.get(file);
  const check = (r, e) => kept(store, disk, file, memBefore, diskBefore, r, e);
  const up = { id: "m-002", status: "ready", review: { source: "gemini", summary: "s" } };
  disk.mode.fail = "write";
  check(store.add(mkEntry(4)), null); check(store.upsert(mkEntry(5)), null); check(store.upsert(up), null); check(store.delete("m-001"), false);
  disk.mode.fail = "rename";
  check(store.add(mkEntry(4)), null); check(store.upsert(up), null); check(store.delete("m-001"), false);
  disk.mode.fail = "";
  assert.deepStrictEqual([store.add(mkEntry(4)).id, store.upsert(up).status, store.delete("m-001"), store.lastWriteError], ["m-004", "ready", true, null], "重试成功");
  const reloaded = jsonl(file, disk);
  assert.deepStrictEqual([ids(store.list()), disk.files.get(file).split("\n").filter(Boolean).length], [["m-004", "m-003", "m-002"], 3], "JSONL 行数与内存一致");
  assert.deepStrictEqual(reloaded.list(), store.list(), "失败后重试：重新加载与内存一致");
  console.log("  [PASS] 193-5：JSONL add / upsert / delete 失败返回 falsy、内存不变、可重试");
}

function testJsonlSameIdMergeSemantics() {
  const disk = createVirtualDisk(), file = path.join(VDIR, "match-history.jsonl"), store = jsonl(file, disk);
  store.add(mkEntry(1)); store.add(mkEntry(2)); store.add(mkEntry(3));
  const merged = store.upsert({ id: "m-002", status: "ready", reviewReason: "loss_postgame_review", myName: "", oppName: null, turns: 12, review: { source: "gemini", summary: "s2" } });
  assert.deepStrictEqual([merged.status, merged.reviewReason, merged.myName, merged.turns, merged.review.source], ["ready", "loss_postgame_review", "直伤法", 12, "gemini"], "同 id 合并：空串/null 不覆盖旧值");
  assert.deepStrictEqual(ids(store.list()), ["m-003", "m-002", "m-001"], "同 id 合并保持原位置");
  assert.deepStrictEqual(ids(jsonl(file, disk).list()), ["m-003", "m-002", "m-001"], "落盘后重新加载顺序不变");
  store.upsert({ id: "m-000", endedAt: new Date(Date.UTC(2026, 11, 29, 0, 0, 0)).toISOString(), result: "tie" });
  assert.deepStrictEqual(ids(store.list()), ["m-003", "m-002", "m-001", "m-000"], "新 id 按时间倒序插入");
  assert.deepStrictEqual([store.upsert({ result: "win" }), store.add({ id: "" }), store.delete("")], [null, null, false], "非法输入不写盘");
  console.log("  [PASS] 193-6：JSONL 同 id 合并 / 原位 / 排序 / 非法输入语义保持");
}

function testCapacityEvictionVsIoFailure() {
  assert.strictEqual(DEFAULT_MAX_ENTRIES, 200, "容量上限保持 200");
  const disk = createVirtualDisk(), file = path.join(VDIR, "match-history.jsonl"), store = jsonl(file, disk);
  for (let i = 1; i <= 200; i++) assert.strictEqual(store.add(mkEntry(i)).id, `m-${String(i).padStart(3, "0")}`);
  const lines = () => disk.files.get(file).split("\n").filter(Boolean), has = (id) => disk.files.get(file).includes(`"${id}"`);
  // 容量淘汰是一次成功写入：返回条目、无错误、磁盘 200 行且最旧条目被淘汰
  assert.deepStrictEqual([store.add(mkEntry(201)).id, store.lastWriteError, store.list().length, store.get("m-001"), lines().length, has("m-001"), has("m-201")], ["m-201", null, 200, null, 200, false, true]);
  // 真正的 I/O 失败：返回 falsy、有错误、磁盘与内存都不发生淘汰
  const mem = () => JSON.stringify(store.list()), memBefore = mem(), diskBefore = disk.files.get(file);
  const check = (r, e) => kept(store, disk, file, memBefore, diskBefore, r, e);
  disk.mode.fail = "write";
  check(store.add(mkEntry(202)), null);
  assert.deepStrictEqual([store.get("m-201").id, store.get("m-002").id, store.list().length], ["m-201", "m-002", 200], "失败不得淘汰 m-002");
  check(store.upsert(mkEntry(203)), null);
  check(store.delete("m-201"), false);
  disk.mode.fail = "";
  assert.deepStrictEqual([store.add(mkEntry(202)).id, store.get("m-002"), lines().length, has("m-202")], ["m-202", null, 200, true], "重试成功后才淘汰下一条最旧记录");
  assert.deepStrictEqual(jsonl(file, disk).list(), store.list(), "重新加载与内存一致");
  console.log("  [PASS] 193-7：容量淘汰（成功写入）与 I/O 失败（内存磁盘都不变）可区分");
}

function testHubAndPanelNoFalseSuccess() {
  // A. Hub（JSONL 复盘库）：historyRecorder / hubIpc 在写失败时不得报告已保存或已删除
  {
    const disk = createVirtualDisk(), file = path.join(VDIR, "match-history.jsonl"), store = jsonl(file, disk);
    store.add(mkEntry(1)); store.add(mkEntry(2));
    const notified = [], state = { reviewHistory: store, hub: { onReviewSaved: (e) => notified.push(e) }, selectedDeckFull: { 卡组原型: "直伤法" }, lastOppArchetype: "任务牧" };
    const hubIpc = fakeIpc();
    registerHubIpc({ ipcMain: hubIpc.ipcMain, state, store });
    const handlers = hubIpc.handlers;
    const payload = { fingerprint: "seed:c09-1", gameEndTs: Date.UTC(2026, 11, 30, 1) }, rv = { gameKey: "seed:c09-1", result: "win", status: "ready", reviewReason: "", finalTurn: 8, summary: "s" }, game = { key: "seed:c09-1", result: "win", finalTurn: 8 };
    const start = () => recordGameStart({ state, payload, result: "win", turns: 8, mySlug: "mage", oppSlug: "priest" });
    const review = () => recordGameReview({ state, rv, game, payload, mySlug: "mage", oppSlug: "priest" });
    disk.mode.fail = "rename";
    assert.deepStrictEqual([start(), review(), notified.length], [null, null, 0], "写失败时返回 null 且 Hub 不得收到 onReviewSaved");
    const del = handlers["hub:history:delete"](null, "m-001");
    assert.deepStrictEqual([del.ok, del.deleted, ids(del.entries), handlers["hub:history:list"](null).entries.length, handlers["hub:history:get"](null, "m-001").entry.id], [true, false, ["m-002", "m-001"], 2, "m-001"], "删除失败时 Hub 收到 deleted=false 且列表仍含该条");
      disk.mode.fail = "";
    assert.deepStrictEqual([start().id, notified.length, notified[0].id], ["seed:c09-1", 1, "seed:c09-1"], "重试成功后 Hub 收到一次通知");
    const del2 = handlers["hub:history:delete"](null, "m-001");
    assert.deepStrictEqual([del2.deleted, ids(del2.entries), jsonl(file, disk).get("m-001")], [true, ["seed:c09-1", "m-002"], null]);
  }
  // B. 面板（JSON 战绩库）：stats:delete / clear-today / clear-all 写失败时返回的统计仍包含原对局
  {
    const disk = createVirtualDisk(), file = path.join(VDIR, "match-history.json"), store = json(file, disk);
    const now = new Date(), todayKey = formatLocalDateKey(now); // IPC 处理器内部用 new Date() 取「今日」
    store.recordMatch(mkMatch(1, { timestamp: now.getTime(), dateKey: todayKey }));
    store.recordMatch(mkMatch(2, { timestamp: now.getTime() - 1000, dateKey: todayKey }));
    let pushed = 0;
    const panelIpc = fakeIpc();
    registerIpcHandlers({ ipcMain: panelIpc.ipcMain, dialog: {}, state: { matchHistory: store }, buildPanelState: () => ({}), buildTrackerState: () => ({}), selectDeckByCode() {}, loadOnlineData() {}, inspectLogConfig: () => ({}), ensurePowerLogConfig: () => ({ status: {} }), locateLogsDir: () => ({}), pushPanelState: () => { pushed++; }, flushTrackerPush() {}, auditReplay() {} });
    const h = panelIpc.handlers;
    disk.mode.fail = "write";
    assert.deepStrictEqual([h["stats:delete"](null, "j-1").overall.total, h["stats:clear-today"]().today.total, h["stats:clear-all"]().overall.total, pushed, store.matches.length], [2, 2, 2, 3, 2], "删除/清空失败后面板统计仍含原对局");
    disk.mode.fail = "";
    assert.deepStrictEqual([h["stats:delete"](null, "j-1").overall.total, h["stats:clear-all"]().overall.total, json(file, disk).matches.length], [1, 0, 0], "重试成功后统计才更新");
  }
  console.log("  [PASS] 193-8：写失败时 Hub/面板不收到虚假成功通知，重试成功后才通知");
}

module.exports = async function section193() {
  console.log("\n=== 193. C09 历史持久化失败语义回归 ===");
  testAtomicHelper();
  testJsonAddFailureAndRetry();
  testJsonDeleteAndClearFailures();
  testRealDiskPartialTmpWrite();
  testJsonlAddUpsertDeleteFailures();
  testJsonlSameIdMergeSemantics();
  testCapacityEvictionVsIoFailure();
  testHubAndPanelNoFalseSuccess();
  console.log("  [PASS] 第 193 节全部通过");
};
