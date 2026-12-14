"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert } = require("../helpers");
const { extractUsage } = require("../../../src/core/coachProvider");
const {
  TELEMETRY_FILENAME,
  createCoachTelemetry,
  usageFields,
} = require("../../../src/main/coachTelemetry");
const { GeminiClient } = require("../../../src/main/geminiClient");

/**
 * 62. D96 Token 被动计量。
 *
 * 只做计量，不参与任何分支判断：
 *   ① `extractUsage` 同时认 OpenAI 兼容 `usage.*` 与原生 `usageMetadata.*`；
 *   ② 键缺失 / 值为空 / 脏值一律归零——`Number(null) === 0` 是最容易踩的坑；
 *   ③ 四个 `log*` 无论有没有 Token 都写出 `inTok`/`outTok`，JSONL 行形状恒定；
 *   ④ 云端成功响应端到端透出到 `res.usage`。
 */

function readLines(filePath) {
  if (!fs.existsSync(filePath)) return [];
  return fs
    .readFileSync(filePath, "utf8")
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

module.exports = async function testTokenUsage() {
  console.log("\n=== 62. Token 被动计量 coachTokenUsage 断言 ===");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-token-usage-"));

  try {
    // ① 双键名识别
    assert(
      JSON.stringify(extractUsage({ usage: { prompt_tokens: 1234, completion_tokens: 56 } })) ===
        '{"inTok":1234,"outTok":56}',
      "OpenAI 兼容键名 usage.prompt_tokens 必须识别"
    );
    assert(
      JSON.stringify(extractUsage({ usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 41 } })) ===
        '{"inTok":900,"outTok":41}',
      "原生 Gemini 键名 usageMetadata 必须识别"
    );
    assert(
      JSON.stringify(extractUsage({ usage: { prompt_tokens: 300 }, usageMetadata: { candidatesTokenCount: 20 } })) ===
        '{"inTok":300,"outTok":20}',
      "两种键名混用时必须各取所长"
    );

    // ② 缺省与脏值
    assert(JSON.stringify(extractUsage({})) === '{"inTok":0,"outTok":0}', "缺字段必须写 0，字段恒在");
    assert(JSON.stringify(extractUsage(null)) === '{"inTok":0,"outTok":0}', "空响应不得抛错");
    assert(
      JSON.stringify(extractUsage({ usage: { prompt_tokens: null, completion_tokens: "" } })) ===
        '{"inTok":0,"outTok":0}',
      "null / 空串不得被 Number() 误读成真实 0 以外的值"
    );
    assert(
      JSON.stringify(usageFields({ inTok: -3, outTok: "abc" })) === '{"inTok":0,"outTok":0}',
      "脏值必须归零，不得把 NaN 写进 JSONL"
    );

    // ③ 四个 log 通道行形状恒定
    const tokDir = path.join(tmpDir, "tokens");
    const tel = createCoachTelemetry({ userDataDir: tokDir });
    tel.logMulligan({ ok: true, latencyMs: 6300, anchor: "抢脸", usage: { inTok: 1100, outTok: 72 } });
    tel.logFreePlan({ turn: 7, firstValid: true, usage: { inTok: 2400, outTok: 180 } });
    tel.logLookahead({ triggered: true, ok: true, turn: 3, usage: { inTok: 520, outTok: 61 } });
    tel.logDiscover({ ok: true, engine: "ollama", status: "ready", latencyMs: 3000 });
    const rows = readLines(path.join(tokDir, TELEMETRY_FILENAME));
    assert(rows[0].inTok === 1100 && rows[0].outTok === 72, "留牌 Token 必须落盘");
    assert(rows[1].inTok === 2400 && rows[1].outTok === 180, "决胜档 Token 必须落盘");
    assert(rows[2].inTok === 520 && rows[2].outTok === 61, "前瞻 Token 必须落盘");
    assert(rows[3].inTok === 0 && rows[3].outTok === 0, "本地通道无 Token 也必须写 0，行形状不漂移");
    console.log("  [PASS] 双键名识别 / 缺省归零 / 四通道行形状恒定");

    // ④ 云端成功响应端到端透出
    const usageClient = new GeminiClient({
      apiKey: "AIzaTESTKEY0123456789abcdef",
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                content: '{"game_plan_anchor":"抢脸","critical_triggers":["对手交AOE"],"next_turn_plan":"铺场"}',
              },
            },
          ],
          usage: { prompt_tokens: 1500, completion_tokens: 90 },
        }),
      }),
    });
    const res = await usageClient.generateLookahead("前瞻");
    assert(res.ok, `云端前瞻应成功：${res.status}`);
    assert(
      res.usage && res.usage.inTok === 1500 && res.usage.outTok === 90,
      `云端 usage 必须端到端透出：${JSON.stringify(res.usage)}`
    );
    console.log("  [PASS] 云端响应 usage 端到端透出到 res.usage");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
};
