"use strict";

const H = require("../helpers");
const { assert, ensurePowerLogConfig, fs, inspectLogConfig, os, path } = H;

module.exports = async function (ctx) {
  console.log("\n=== 2. log.config 隔离读写与节合并断言 ===");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-overlay-test-"));
  try {
    const tmpCfg = path.join(tmpDir, "log.config");
    fs.writeFileSync(
      tmpCfg,
      "[LoadingScreen]\r\nLogLevel=1\r\nFilePrinting=true\r\n\r\n[Zone]\r\nLogLevel=1\r\n",
      "utf8"
    );
    const s1 = inspectLogConfig(tmpCfg);
    assert.strictEqual(s1.configured, false);
    assert.strictEqual(s1.hasPowerSection, false);
    assert.strictEqual(s1.hasDecksSection, false);

    const writeRes = ensurePowerLogConfig(tmpCfg);
    assert.strictEqual(writeRes.ok, true);
    assert.strictEqual(writeRes.status.configured, true);
    assert.strictEqual(writeRes.status.fullyConfigured, true);
    assert.strictEqual(writeRes.status.hasPowerSection, true);
    assert.strictEqual(writeRes.status.hasDecksSection, true);
    assert.strictEqual(writeRes.status.decksConfigured, true);
    assert.strictEqual(writeRes.status.decksLogLevel, 1);
    assert.strictEqual(writeRes.status.decksFilePrinting, true);
    assert.strictEqual(writeRes.status.decksVerbose, true);
    assert.ok(fs.existsSync(writeRes.backupPath), "应自动生成 .bak 备份");

    const written = fs.readFileSync(tmpCfg, "utf8");
    assert.ok(written.includes("[LoadingScreen]"), "应保留原有 [LoadingScreen] 节");
    assert.ok(written.includes("[Zone]"), "应保留原有 [Zone] 节");
    assert.ok(written.includes("[Power]"), "应写入 [Power] 节");
    assert.ok(written.includes("[Decks]"), "应写入 [Decks] 节");
    assert.ok(written.includes("LogLevel=1"));
    assert.ok(written.includes("FilePrinting=true"));
    assert.ok(written.includes("Verbose=true"));
    console.log("  [PASS] log.config 检测、备份、INI 节级合并写入 ([Power] + [Decks])");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

};
