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
const { createCoachClients } = require("../../../src/main/coachClients");
const { GeminiClient } = require("../../../src/main/geminiClient");
const { registerIpcHandlers } = require("../../../src/main/ipcHandlers");
const { tagApplierMethods } = require("../../../src/core/tagApplier");
const { buildBoardSnapshot } = require("../../../src/core/boardSnapshot");
const { buildFreePlanPrompt, MAX_FREE_PROMPT_CHARS } = require("../../../src/core/freePlan");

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
        think: "先解墙再抢脸".repeat(20),
      });

      const rows = readLines(tel.filePath);
      assert(rows.length === 3, `应写出 3 行 JSONL，实际 ${rows.length}`);
      assert(rows[0].type === "mulligan" && rows[0].latencyMs === 313, "mulligan 字段应完整");
      assert(!JSON.stringify(rows[0]).includes("AIzaFakeKey1234567890"), "密钥形状必须脱敏");
      assert(!JSON.stringify(rows[0]).includes("secret-token-abc"), "Bearer token 必须脱敏");
      assert(rows[1].type === "lookahead" && rows[1].refreshedAnchor === true && rows[1].refreshedNextTurn === true, "lookahead 字段应完整");
      assert(rows[2].type === "free_plan" && rows[2].retried === true && rows[2].firstError === "第1步费用不足", "free_plan 字段应完整");
      assert(typeof rows[2].think === "string" && rows[2].think.length <= 40 && rows[2].think.startsWith("先解墙再抢脸"), "free_plan 必须落 think 且截断到 40 字内");
      console.log("  [PASS] JSONL 写入、三类事件字段、think 草稿与密钥脱敏");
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
        { ok: true, status: "ready", advice: { steps: [{ kind: "play", name: "奥术智慧", entityId: 1 }], reason: "改过", think: "先比解场与抢脸两条线" }, latencyMs: 60, model: "m" },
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
      // D91：换到 T8 才发第二笔（同 turn 的重复调用已被去重锁挡住）。
      await maybeRunFreePlan({ ctrl, ctx: { boardSnapshot: { ...snap, turn: 8, displayTurn: 8 } }, cfg, signature: "s2", runToken: ctrl._runToken, plan: { mode: "full" }, silent: true });

      ctrl.backgroundClient = null;
      await maybeLookahead(ctrl, { boardSnapshot: { ...snap, turn: 8, displayTurn: 8 }, deckName: "法师" });

      // D91：同 turn 再发一笔必须被去重锁挡住，不产生第三条 free_plan。
      await maybeRunFreePlan({ ctrl, ctx: { boardSnapshot: { ...snap, turn: 8, displayTurn: 8 } }, cfg, signature: "s3", runToken: ctrl._runToken, plan: { mode: "full" }, silent: true });
      const events = readLines(path.join(wiredDir, TELEMETRY_FILENAME));
      assert(events.length === 5, `端到端应记录 5 条日志（同回合第三笔被去重），实际 ${events.length}`);
      assert(events[0].type === "mulligan" && events[0].ok && events[0].anchor === "铺场控节奏", "留牌事件应记录成功锚点");
      assert(events[1].type === "lookahead" && events[1].triggered && events[1].refreshedAnchor && events[1].refreshedNextTurn, "前瞻事件应记录刷新结果");
      assert(events[2].type === "free_plan" && events[2].retried === true && events[2].fallbackToD83 === false && events[2].firstError.includes("手牌中没有"), "决胜档首次报错+重试成功应落盘");
      assert(events[2].think === "先比解场与抢脸两条线", "云端 think 必须端到端落进 free_plan 遥测");
      assert(events[3].type === "free_plan" && events[3].fallbackToD83 === true && events[3].fallbackReason === "retry_invalid", "决胜档二次失败降级 D83 应落盘");
      assert(events[4].type === "lookahead" && events[4].triggered === false && events[4].reason === "no_client", "未触发前瞻应记录原因");
      console.log("  [PASS] 控制器三节点端到端埋点（留牌 / 前瞻 / 决胜档重试与降级）");
    }

    // 5) cloudFetch 透传与 GeminiClient 网络错误码详情（含脱敏）
    {
      process.env.COACH_PROVIDER = "gemini";
      process.env.GEMINI_API_KEY = "AIzaTESTKEY0123456789abcdef";
      const customFetch = async () => ({ ok: true, json: async () => ({}) });
      const clients = createCoachClients({ cloudFetch: customFetch });
      assert(clients.cloudClient._fetch === customFetch, "cloudClient 应注入 Electron net.fetch");
      assert(clients.backgroundClient._fetch === customFetch, "backgroundClient 应注入 Electron net.fetch");
      assert(clients.ollamaClient._fetch !== customFetch, "ollamaClient 不应注入 cloudFetch");

      const errClient = new GeminiClient({
        apiKey: "AIzaSecretKeyShouldNotLeak",
        fetchImpl: async () => {
          const e = new Error("fetch failed for AIzaSecretKeyShouldNotLeak");
          e.cause = { code: "ETIMEDOUT", message: "connect ETIMEDOUT" };
          throw e;
        },
      });
      const res = await errClient.generateDiscoverAdvice("选一张", { candidateCount: 3 });
      assert(!res.ok && res.status === "offline", "网络异常应落 offline");
      assert(res.error.includes("ETIMEDOUT"), `错误详情应带错误码：${res.error}`);
      assert(!res.error.includes("AIzaSecretKeyShouldNotLeak"), "错误详情必须脱敏");
      console.log("  [PASS] cloudFetch 注入与网络错误码详情（含脱敏）");
    }

    // 6) 云端发现超时/失败不被未启动的本地 7B 掩盖成 offline，且记录 discover 遥测；7B 在线仍正常兜底
    {
      process.env.COACH_PROVIDER = "gemini";
      process.env.GEMINI_API_KEY = "AIzaTESTKEY0123456789abcdef";
      const discDir = path.join(tmpDir, "disc");
      const cards = [
        { cardId: "CS2_029", name: "火球术" },
        { cardId: "CS2_024", name: "寒冰箭" },
        { cardId: "CS2_023", name: "水元素" },
      ];
      const ctrl = new CoachController({
        configStore: makeConfigStore(),
        userDataDir: discDir,
        discoverDelayMs: 0,
        ollamaClient: {
          configure() {},
          cancelInFlight() {},
          async generateDiscoverAdvice() {
            return { ok: false, status: "offline", error: "ECONNREFUSED", latencyMs: 5, model: "qwen2.5:7b" };
          },
        },
        cloudClient: {
          configured: true,
          configure() {},
          cancelInFlight() {},
          async generateDiscoverAdvice() {
            return { ok: false, status: "timeout", error: "timeout after 6000ms", latencyMs: 6000, model: "gemini-4-hydrogen" };
          },
        },
      });
      ctrl.onDiscoverStart({ choiceId: "c1", cards });
      await ctrl._executeDiscover();
      const st = ctrl.getState();
      assert(st.reason === "timeout" && st.engine === "gemini", `云端超时不应被本地 offline 掩盖：${JSON.stringify(st)}`);
      assert(st.error.includes("6000ms"), "应保留云端真实错误说明");
      ctrl.onDiscoverEnd();

      // 本地 7B 在线时，D84 兜底仍应成功返回 ready
      ctrl.ollamaClient.generateDiscoverAdvice = async () => ({
        ok: true,
        status: "ready",
        advice: { pick: 2, cardName: "寒冰箭", reason: "本地接管" },
        latencyMs: 200,
        model: "qwen2.5:7b",
      });
      ctrl.onDiscoverStart({ choiceId: "c2", cards });
      await ctrl._executeDiscover();
      const stOk = ctrl.getState();
      assert(stOk.status === "ready" && stOk.engine === "ollama" && stOk.pick === 2, "本地 7B 在线时应正常兜底");
      ctrl.onDiscoverEnd();

      const discRows = readLines(path.join(discDir, TELEMETRY_FILENAME)).filter((r) => r.type === "discover");
      assert(discRows.length === 2, `应写入 2 条 discover 诊断，实际 ${discRows.length}`);
      assert(discRows[0].status === "timeout" && discRows[0].fellBack === true && discRows[0].error.includes("6000ms"), "首次失败遥测应含真实原因");
      assert(discRows[1].ok === true && discRows[1].engine === "ollama", "兜底成功遥测应记录 ollama");
      console.log("  [PASS] 云端发现报错透传（不被本地 offline 掩盖）+ discover 遥测");
    }

    // 7) ai-coach:check：云端已配置时不因本地 Ollama 离线返回 offline
    {
      const handlers = new Map();
      registerIpcHandlers({
        ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
        dialog: {},
        state: {
          cloudClient: { configured: true, async checkHealth() { return { ok: true, status: "online", model: "gemini-4-hydrogen" }; } },
          ollamaClient: { async checkHealth() { return { ok: false, status: "offline" }; } },
        },
        buildPanelState: () => ({}),
        buildTrackerState: () => ({}),
        selectDeckByCode: async () => null,
        loadOnlineData: async () => {},
        inspectLogConfig: () => ({}),
        ensurePowerLogConfig: () => ({}),
        locateLogsDir: () => ({}),
        pushPanelState: () => {},
        flushTrackerPush: () => {},
        auditReplay: () => ({}),
      });
      const checkRes = await handlers.get("ai-coach:check")();
      assert(checkRes && checkRes.ok === true && checkRes.status === "online", "云端就绪时健康检查应返回 online");
      console.log("  [PASS] ai-coach:check 云端优先健康检查");
    }

    // 8) D92：兹伊实时计数透出 + 兆示衍生物补注
    {
      const hpRaw = { cardId: "JAIL_800hp2", name: "兹伊的力量", cost: 0 };
      tagApplierMethods._applyEntityCombatTag.call({}, hpRaw, "TAG_SCRIPT_DATA_NUM_1", "4");
      assert(hpRaw.scriptDataNum1 === 4, "TAG_SCRIPT_DATA_NUM_1 必须落为 scriptDataNum1");
      const meta = new Map([
        ["JAIL_800hp2", { name: "兹伊的力量", cost: 0 }],
        ["CATA_565", { name: "天空之墙哨兵", cost: 2 }],
      ]);
      const coreSnap = buildBoardSnapshot({
        active: true,
        friendlyHeroPower: hpRaw,
        friendlyHand: [{ id: 22, cardId: "CATA_565", name: "天空之墙哨兵", cost: 2, cardType: "MINION", health: 2, taunt: true }],
      }, { cardIdIndex: meta });
      assert(coreSnap.me.heroPower.scriptDataNum1 === 4, "boardSnapshot 必须透出有效非零进度");
      const p = buildFreePlanPrompt({
        boardSnapshot: coreSnap,
        cardTextIndex: new Map([["CATA_565", "嘲讽。战吼：兆示。"]]),
      });
      assert(p.includes("进度4/5，下张随从双倍战吼；无强战吼且不危及生存时，允许空费留给下回合，勿用杂毛浪费"), "进度4必须提示留强战吼且允许空费");
      assert(p.includes("天空之墙哨兵(id=22,2费,M") && p.includes("兆示：召奥拉基尔的士兵，相邻+1攻，兆示2次升级"), "兆示牌必须补注衍生物说明");
      assert(p.length <= MAX_FREE_PROMPT_CHARS, `补注后 Prompt 超预算：${p.length}`);
      const zero = buildBoardSnapshot({ active: true, friendlyHeroPower: { cardId: "JAIL_800hp2", scriptDataNum1: 0 } }, { cardIdIndex: meta });
      assert(!Object.prototype.hasOwnProperty.call(zero.me.heroPower, "scriptDataNum1"), "进度0不得冗余透出");
      console.log("  [PASS] 兹伊实时计数透出与兆示衍生物补注");
    }
  } finally {
    if (prevProvider == null) delete process.env.COACH_PROVIDER;
    else process.env.COACH_PROVIDER = prevProvider;
    if (prevKey == null) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
};
