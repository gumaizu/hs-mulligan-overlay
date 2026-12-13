"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert } = require("../helpers");
const {
  TELEMETRY_FILENAME,
  createCoachTelemetry,
} = require("../../../src/main/coachTelemetry");
const { CoachController } = require("../../../src/main/coachController");
const { maybeLookahead } = require("../../../src/main/mulliganCoach");
const { maybeRunFreePlan } = require("../../../src/main/freePlanCoach");

/** 54. 实战诊断日志：JSONL 写入 / 脱敏 / 超上限轮转 / 静默容错 / 三节点接线。 */

function readLines(filePath) {
  if (!fs.existsSync(filePath)) return [];
  return fs
    .readFileSync(filePath, "utf8")
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function makeConfigStore() {
  const cfg = { aiCoachEnabled: true, aiCoachAutoTrigger: false, aiCoachModel: "qwen2.5:3b" };
  return { getAll: () => cfg, get: (k) => cfg[k] };
}

function makeStubLocal() {
  return {
    baseUrl: "",
    model: "qwen2.5:3b",
    configure() {},
    cancelInFlight() {},
    async generateCoachAdvice() {
      return { ok: false, status: "offline", latencyMs: 0, model: "qwen2.5:3b" };
    },
  };
}

module.exports = async function testCoachTelemetry() {
  console.log("\n=== 54. 实战诊断日志 coachTelemetry 断言 ===");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-coach-telemetry-"));
  const prevProvider = process.env.COACH_PROVIDER;
  const prevKey = process.env.GEMINI_API_KEY;

  try {
    // 1) JSONL 三类事件写入 + 脱敏
    {
      const tel = createCoachTelemetry({ userDataDir: tmpDir });
      assert(tel.filePath === path.join(tmpDir, TELEMETRY_FILENAME), "默认落盘文件名应为 coach-telemetry.jsonl");
      assert(
        tel.logMulligan({
          ok: true,
          latencyMs: 312.6,
          anchor: "快攻抢血 AIzaFakeKey1234567890",
          triggers: ["对手到5费", "Bearer secret-token-abc"],
        }),
        "mulligan 日志应写入成功"
      );
      tel.logLookahead({ triggered: true, ok: true, turn: 4, refreshedAnchor: true, refreshedNextTurn: true });
      tel.logFreePlan({
        turn: 7,
        triggers: ["触发器:对手到5费"],
        firstValid: false,
        firstError: "第1步费用不足",
        retried: true,
        fallbackToD83: false,
        latencyMs: 850,
      });

      const rows = readLines(tel.filePath);
      assert(rows.length === 3, `应写出 3 行 JSONL，实际 ${rows.length}`);
      assert(rows[0].type === "mulligan" && rows[0].latencyMs === 313, "mulligan 字段应完整");
      assert(!JSON.stringify(rows[0]).includes("AIzaFakeKey1234567890"), "密钥形状必须脱敏");
      assert(!JSON.stringify(rows[0]).includes("secret-token-abc"), "Bearer token 必须脱敏");
      assert(rows[1].type === "lookahead" && rows[1].refreshedAnchor === true && rows[1].refreshedNextTurn === true, "lookahead 字段应完整");
      assert(rows[2].type === "free_plan" && rows[2].retried === true && rows[2].firstError === "第1步费用不足", "free_plan 字段应完整");
      console.log("  [PASS] JSONL 写入、三类事件字段与密钥脱敏");
    }

    // 2) 超限自动轮转（.1 备份）
    {
      const rotatePath = path.join(tmpDir, "rotate.jsonl");
      const tel = createCoachTelemetry({ filePath: rotatePath, maxBytes: 240 });
      for (let i = 0; i < 6; i += 1) {
        tel.logMulligan({ ok: true, latencyMs: 100 + i, anchor: `锚点第${i}轮铺场抢血节奏施压`, triggers: ["触发A"] });
      }
      assert(fs.existsSync(`${rotatePath}.1`), "超 maxBytes 后应轮转生成 .1 备份");
      assert(fs.statSync(rotatePath).size < 400, "主日志文件轮转后体积应受控");
      console.log("  [PASS] 超上限自动轮转到 .1");
    }

    // 3) 写入异常静默吞掉 + 空目录 no-op
    {
      const noop = createCoachTelemetry({ userDataDir: "" });
      assert(noop.logMulligan({ ok: true }) === false, "空目录应安全 no-op");
      const broken = createCoachTelemetry({
        filePath: path.join(tmpDir, "broken.jsonl"),
        fsImpl: {
          mkdirSync() { throw new Error("EACCES"); },
          statSync() { throw new Error("EACCES"); },
          appendFileSync() { throw new Error("EACCES"); },
        },
      });
      assert(broken.logFreePlan({ turn: 5 }) === false, "磁盘异常必须静默返回 false 而不抛错");
      console.log("  [PASS] 空目录 no-op 与异常静默吞掉");
    }

    // 4) 端到端接线：留牌 / 前瞻（触发+未就绪）/ 决胜档（重试成功+重试失败降级）
    {
      const wiredDir = path.join(tmpDir, "wired");
      process.env.COACH_PROVIDER = "gemini";
      process.env.GEMINI_API_KEY = "AIzaTESTKEY0123456789abcdef";

      const freeResponses = [
        { ok: true, status: "ready", advice: { steps: [{ kind: "play", name: "火球术", entityId: 999 }], reason: "错牌" }, latencyMs: 40, model: "m" },
        { ok: true, status: "ready", advice: { steps: [{ kind: "play", name: "奥术智慧", entityId: 1 }], reason: "改过" }, latencyMs: 60, model: "m" },
        { ok: true, status: "ready", advice: { steps: [{ kind: "play", name: "火球术", entityId: 999 }], reason: "错1" }, latencyMs: 30, model: "m" },
        { ok: true, status: "ready", advice: { steps: [{ kind: "play", name: "火球术", entityId: 999 }], reason: "错2" }, latencyMs: 30, model: "m" },
      ];
      let freeIdx = 0;

      const ctrl = new CoachController({
        configStore: makeConfigStore(),
        ollamaClient: makeStubLocal(),
        userDataDir: wiredDir,
        autoDelayMs: 1,
        cloudClient: {
          configure() {},
          cancelInFlight() {},
          async generateMulliganAdvice() {
            return {
              ok: true,
              status: "ready",
              advice: { cards: [{ slot: 1, keep: true, reason: "留1费" }], anchor: "铺场控节奏", triggers: ["对手到5费"] },
              latencyMs: 120,
              model: "m",
            };
          },
          async generateFreePlan() {
            return freeResponses[freeIdx++];
          },
        },
        backgroundClient: {
          configure() {},
          cancelInFlight() {},
          async generateLookahead() {
            return {
              ok: true,
              status: "ready",
              advice: { anchor: "转直伤抢血", triggers: ["对手到5费"], nextTurnPlan: "下回合抢脸" },
              latencyMs: 70,
              model: "m",
            };
          },
        },
      });

      await ctrl.onMulliganStart({ cards: [{ cardId: "T_1", entityName: "小精灵" }], isCoin: false });
      const snap = {
        active: true,
        isMyTurn: true,
        turn: 7,
        displayTurn: 7,
        mana: { avail: 5, max: 10, oppMax: 4 },
        me: {
          hp: 10,
          armor: 0,
          hand: [{ id: 1, cardId: "CS2_023", name: "奥术智慧", cost: 2, type: "S" }],
          handCount: 1,
          minions: [],
          heroPower: { cost: 2, ready: true },
        },
        opp: { hp: 30, armor: 0, minions: [], max: 4, classZh: "法师" },
      };
      await maybeLookahead(ctrl, { boardSnapshot: snap, deckName: "法师", oppArchetype: "猎人" });

      const cfg = { model: "gemini-4-hydrogen", provider: { provider: "gemini", configured: true } };
      await maybeRunFreePlan({ ctrl, ctx: { boardSnapshot: snap }, cfg, signature: "s1", runToken: ctrl._runToken, plan: { mode: "full" }, silent: true });
      await maybeRunFreePlan({ ctrl, ctx: { boardSnapshot: snap }, cfg, signature: "s2", runToken: ctrl._runToken, plan: { mode: "full" }, silent: true });

      ctrl.backgroundClient = null;
      await maybeLookahead(ctrl, { boardSnapshot: { ...snap, turn: 8, displayTurn: 8 }, deckName: "法师" });

      const events = readLines(path.join(wiredDir, TELEMETRY_FILENAME));
      assert(events.length === 5, `端到端应记录 5 条日志，实际 ${events.length}`);
      assert(events[0].type === "mulligan" && events[0].ok && events[0].anchor === "铺场控节奏", "留牌事件应记录成功锚点");
      assert(events[1].type === "lookahead" && events[1].triggered && events[1].refreshedAnchor && events[1].refreshedNextTurn, "前瞻事件应记录刷新结果");
      assert(events[2].type === "free_plan" && events[2].retried === true && events[2].fallbackToD83 === false && events[2].firstError.includes("手牌中没有"), "决胜档首次报错+重试成功应落盘");
      assert(events[3].type === "free_plan" && events[3].fallbackToD83 === true && events[3].fallbackReason === "retry_invalid", "决胜档二次失败降级 D83 应落盘");
      assert(events[4].type === "lookahead" && events[4].triggered === false && events[4].reason === "no_client", "未触发前瞻应记录原因");
      console.log("  [PASS] 控制器三节点端到端埋点（留牌 / 前瞻 / 决胜档重试与降级）");
    }
  } finally {
    if (prevProvider == null) delete process.env.COACH_PROVIDER;
    else process.env.COACH_PROVIDER = prevProvider;
    if (prevKey == null) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
};
