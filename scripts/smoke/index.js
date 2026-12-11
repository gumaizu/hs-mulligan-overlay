"use strict";

/**
 * 冒烟测试编排（D48 从 `src/main/main.js` 拆出）。
 *
 * 主进程只剩一句调用：`runSmokeTest(ctx)`。这里负责：
 *   ① 15s 保险丝（超时直接 `app.exit(1)`，避免 CI 挂死）；
 *   ② 依次跑 A/B/C 三段断言；
 *   ③ 拼 `[SMOKE] PASS:` 汇总行（各段把关键数字写进 `ctx.results`）；
 *   ④ 清理临时 userData 并退出。
 *
 * 三段都抛 Error 即失败，不吞异常——冒烟的价值就在于「错一个字就红」。
 */

const fs = require("fs");

const stepsA = require("./stepsA");
const stepsB = require("./stepsB");
const stepsC = require("./stepsC");

const FAILSAFE_MS = 15000;

module.exports = async function runSmokeTest(ctx) {
  const { app, state, smokeTempDir } = ctx;
  const results = (ctx.results = {});
  // 跨段共享的中间量（如 trackerLines）走这里，避免每段重复读文件
  ctx.shared = {};

  const failsafe = setTimeout(() => {
    console.error("[SMOKE] FAIL: timed out after 15s");
    app.exit(1);
  }, FAILSAFE_MS);

  try {
    await stepsA(ctx);
    await stepsB(ctx);
    await stepsC(ctx);

    const dedup = results.panelDeduped || {};
    console.log(
      `[SMOKE] PASS: icons PNG+ICO decoded OK | log.config merge OK | preload OK | MULLIGAN panel stayed mini + strip ${results.mulliganStripCount} slots (panel deduped: ${dedup.cards} cards, hint=${dedup.hint}, override -> ${dedup.override} cards) | SendChoices collapsed | Tracker player=${results.playerRows} rows, opp=${results.oppRows} played & ${(results.oppHandBadges || []).length} hand (${(results.oppHandBadges || []).join(",")}) | Secret candidates (${results.secretFirstCand}) -> triggered (${results.secretTriggeredText}) | Discover strip (${results.stripCount} slots @ ${results.stripBounds && results.stripBounds.width}x${results.stripBounds && results.stripBounds.height}) + deck-only/rewind | Play suggestion & Tactical lethal/mill warn OK | Stats recorded & deleted | Deviation review OK | Postgame review OK (${results.postgameItems} 条, 本地兜底) | hotkey=${state.hotkeyRegistered ? "registered" : "busy-nonfatal"}`
    );

    clearTimeout(failsafe);
    try {
      fs.rmSync(smokeTempDir, { recursive: true, force: true });
    } catch {
      // Ignore temp cleanup errors
    }
    app.exit(0);
  } catch (err) {
    clearTimeout(failsafe);
    console.error("[SMOKE] FAIL:", err && err.stack ? err.stack : err);
    try {
      if (smokeTempDir) fs.rmSync(smokeTempDir, { recursive: true, force: true });
    } catch {
      // Ignore
    }
    app.exit(1);
  }
};
