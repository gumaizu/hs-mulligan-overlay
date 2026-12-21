"use strict";

// 101. 悬浮窗对手情报桥端到端离线回归：留换牌 + 后手币 + 奥秘排除 + 衍生/回手 + 渲染条 + reset。
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const vm = require("vm");
const { createOverlayIntelBridge: create } = require("../../../src/core/overlayIntelBridge");
const { createIntelStrip } = require("../../../src/renderer/intelStrip");
const runner = require("../index");

const ROOT = path.join(__dirname, "../../..");
const COIN = "GAME_005", FIRE = "CORE_CS2_029", KOB = "CS2_142", MISSILE = "EX1_277", NEWC = "NEW_1";
const CS = "CORE_EX1_287", ME = "CORE_EX1_294", ER = "CORE_LOOT_101", VA = "EX1_594", IB = "EX1_295";
const mkS = (id, cls, name) => ({
  id, cardClass: cls, cost: cls === "MAGE" ? 3 : 2,
  set: id === VA || id === IB ? "EXPERT1" : "CORE",
  name, type: "SPELL", mechanics: ["SECRET"], collectible: true,
});
const DB = {
  cards: {
    [COIN]: { name: "幸运币" }, [FIRE]: { name: "火球术" }, [KOB]: { name: "狗头人地卜师" },
    [MISSILE]: { name: "奥术飞弹" }, [NEWC]: { name: "发现的法术" },
    [CS]: mkS(CS, "MAGE", "法术反制"), [ME]: mkS(ME, "MAGE", "镜像实体"),
    [ER]: mkS(ER, "MAGE", "扰咒术"), [VA]: mkS(VA, "MAGE", "蒸发"), [IB]: mkS(IB, "MAGE", "寒冰屏障"),
  },
};
const eq = assert.strictEqual, deep = assert.deepStrictEqual;
const z = (id, fz, tz, pos, x) => ({ entityId: id, controller: 2, fromZone: fz, toZone: tz, zonePosition: pos, ...x });
const feed = (b, type, payload) => b.feedEvent({ type, payload });

function testSizes() {
  for (const [rel, max] of [
    ["src/core/overlayIntelBridge.js", 6500],
    ["src/renderer/intelStrip.js", 5500],
    ["src/renderer/tracker.html", 15500],
    ["src/renderer/tracker.css", 15500],
    [path.relative(ROOT, __filename).replace(/\\/g, "/"), 8500],
  ]) {
    const n = fs.statSync(path.join(ROOT, rel)).size;
    assert(n <= max, `${rel} > ${max}: ${n}`);
  }
  const src = fs.readFileSync(path.join(ROOT, "src/core/overlayIntelBridge.js"), "utf8");
  assert(!/require\(\s*["']electron["']\s*\)/.test(src), "bridge 不应依赖 electron");
  assert(runner.listSections().some((f) => f.startsWith("101-")), "第 101 节未被发现");
}

function testFlow() {
  const b = create({ db: DB, standardSets: ["CORE", "EXPERT1"], oppGoingSecond: true });
  feed(b, "STEP", { step: "BEGIN_MULLIGAN" });
  feed(b, "TURN", { turn: 0 });
  for (let i = 1; i <= 4; i++) feed(b, "ZONE_CHANGE", z(100 + i, "DECK", "HAND", i, { cardId: FIRE }));
  feed(b, "ZONE_CHANGE", z(102, "HAND", "DECK", 0));
  feed(b, "ZONE_CHANGE", z(105, "DECK", "HAND", 2, { cardId: KOB }));
  feed(b, "ZONE_CHANGE", z(299, "GAME", "HAND", 5, { isCoin: true }));
  feed(b, "STEP", { step: "MAIN_READY" });
  feed(b, "TURN", { turn: 1 });

  let s = b.getIntelSnapshot();
  deep([s.oppHand.handCount, s.oppHand.keptCount, s.oppHand.hasCoin, s.oppHand.staleHoldCount], [5, 3, true, 0]);
  deep(s.oppHand.slots.map((x) => x.badge), ["[留]", "[换]", "[留]", "[留]", "[币]"]);
  deep(s.oppHand.slots.map((x) => x.entityId), [101, 105, 103, 104, 299]);

  feed(b, "TURN", { turn: 3 });
  feed(b, "ZONE_CHANGE", z(104, "HAND", "PLAY", 0, { cardId: FIRE }));
  feed(b, "SECRET_PLAYED", { entityId: "s1", secretClass: "MAGE", cost: 3, playedTurn: 3, oppClass: "MAGE" });
  s = b.getIntelSnapshot();
  eq(s.oppSecrets.length, 1);
  eq(s.oppSecrets[0].candidateCount, 5);
  eq(s.oppHand.handCount, 4);
  eq(s.oppHand.keptCount, 2);
  const s5 = s;

  feed(b, "GAME_EVENT", { eventType: "PLAY_SPELL", ctx: {} });
  s = b.getIntelSnapshot();
  eq(s.oppSecrets[0].candidateCount, 4);
  assert(!s.oppSecrets[0].candidates.some((c) => c.cardId === CS));
  feed(b, "GAME_EVENT", { eventType: "PLAY_MINION", ctx: { oppBoardNotFull: true } });
  s = b.getIntelSnapshot();
  eq(s.oppSecrets[0].candidateCount, 2);
  assert(!s.oppSecrets[0].candidates.some((c) => c.cardId === ME || c.cardId === ER));
  feed(b, "GAME_EVENT", {
    eventType: "ATTACK_HERO_BY_MINION",
    ctx: { oppBoardNotFull: true, oppHandNotFull: true, otherOppMinionAlive: true },
  });
  s = b.getIntelSnapshot();
  eq(s.oppSecrets[0].candidateCount, 1);
  deep(s.oppSecrets[0].candidates.map((c) => [c.cardId, c.name]), [[IB, "寒冰屏障"]]);

  feed(b, "BLOCK_START", { type: "POWER", entityId: "src1", cardId: KOB });
  feed(b, "ZONE_CHANGE", z(301, "SETASIDE", "HAND", 4, { cardId: NEWC, creatorEntityId: "src1" }));
  feed(b, "BLOCK_END", {});
  feed(b, "ZONE_CHANGE", z(302, "DECK", "HAND", 6, { cardId: FIRE }));
  feed(b, "REVEAL", { entityId: 302, cardId: FIRE });
  feed(b, "ZONE_CHANGE", z(302, "HAND", "PLAY", 0));
  feed(b, "ZONE_CHANGE", z(302, "PLAY", "HAND", 6));
  feed(b, "HIDE", { entityId: 302 });
  feed(b, "ZONE_CHANGE", z(303, "DECK", "HAND", 7, { cardId: MISSILE }));
  feed(b, "TAG_CHANGE", { entityId: 303, tag: "FORGED", value: 1 });
  feed(b, "TURN", { turn: 8 });

  s = b.getIntelSnapshot();
  deep([s.oppHand.handCount, s.oppHand.keptCount, s.oppHand.staleHoldCount, s.oppHand.hasCoin], [7, 2, 2, true]);
  deep(s.oppHand.slots.map((x) => [x.entityId, x.zonePosition, x.badge]), [
    [101, 1, "[留]"], [105, 2, "[换]"], [103, 3, "[留]"],
    [301, 4, "[衍:狗头人地卜师]"], [299, 5, "[币]"], [302, 6, "[回:火球术]"], [303, 7, "[T3·锻造]"],
  ]);
  assert(s.oppHand.summaryText.includes("滞留2") && s.oppHand.summaryText.includes("有币"));

  const el = { hidden: true, innerHTML: "" };
  const view = createIntelStrip({ el });
  eq(view.render(s5), true);
  eq(el.hidden, false);
  const foldHtml = el.innerHTML;
  const cands = foldHtml.split('class="secret-cands">')[1].split("<")[0];
  assert(cands.includes("法术反制") && cands.includes("镜像实体") && cands.includes("扰咒术"));
  assert(cands.includes("+2") && !cands.includes("蒸发"));
  eq(view.render(s), true);
  const badges = ["[留]", "[换]", "[衍:狗头人地卜师]", "[币]", "[回:火球术]", "[T3·锻造]"].map((x) => el.innerHTML.indexOf(x));
  assert(badges.every((v, i) => v >= 0 && (i === 0 || v > badges[i - 1])), "角标顺序错");
  assert(el.innerHTML.includes("滞留2"));
  eq(view.render({ oppSecrets: [], oppHand: { handCount: 0, slots: [] } }), false);
  eq(el.hidden, true);
  eq(el.innerHTML, "");

  feed(b, "SECRET_REVEALED", { entityId: "s1", cardId: IB });
  eq(b.getIntelSnapshot().oppSecrets.length, 0);
  b.reset();
  s = b.getIntelSnapshot();
  deep(
    [s.oppSecrets.length, s.oppHand.handCount, s.oppHand.slots.length, s.oppHand.keptCount, s.oppHand.staleHoldCount, s.oppHand.hasCoin],
    [0, 0, 0, 0, 0, false]
  );
}

function testWindowHook() {
  const src = fs.readFileSync(path.join(ROOT, "src/renderer/intelStrip.js"), "utf8");
  const el = { hidden: true, innerHTML: "" };
  const listeners = [];
  const sandbox = {
    module: { exports: {} }, exports: {},
    document: { getElementById: (id) => (id === "oppIntelStrip" ? el : null) },
    URLSearchParams, location: { search: "?side=opponent" },
    hsOverlay: { onTrackerState: (fn) => listeners.push(fn) },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(src, sandbox, { filename: "intelStrip.js" });
  eq(typeof sandbox.__applyOverlayIntel, "function");
  const snap = {
    oppSecrets: [],
    oppHand: { handCount: 1, keptCount: 1, staleHoldCount: 0, hasCoin: false,
      slots: [{ entityId: 1, zonePosition: 1, badge: "[留]", origin: "MULLIGAN_KEPT" }], summaryText: "对手手牌1张 | 留1" },
  };
  eq(sandbox.__applyOverlayIntel(snap), true);
  assert(el.innerHTML.includes("[留]") && el.hidden === false);
  eq(listeners.length, 1);
  listeners[0]({ overlayIntel: { oppSecrets: [], oppHand: { handCount: 0, slots: [] } } });
  eq(el.hidden, true);
}

module.exports = async function section101() {
  testSizes();
  testFlow();
  testWindowHook();
  console.log("  [101] overlay-intel-bridge OK");
};
