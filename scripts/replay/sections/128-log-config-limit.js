"use strict";

const H = require("../helpers");
const { assert, ensurePowerLogConfig, fs, inspectLogConfig, os, path } = H;

function extractSectionLines(content, name) {
  const lines = String(content || "").split(/\r?\n/);
  const out = [];
  let inTarget = false;
  for (const line of lines) {
    const m = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (m) {
      inTarget = m[1].trim().toLowerCase() === name.toLowerCase();
      continue;
    }
    if (inTarget) out.push(line);
  }
  return out;
}

module.exports = async function section128() {
  console.log("\n=== 128. log.config FileSizeLimit=0 解除 10MB 截断 ===");
  const root = path.join(__dirname, "../../..");
  const logConfigBytes = fs.statSync(path.join(root, "src/core/logConfig.js")).size;
  assert.ok(logConfigBytes <= 10000, `logConfig.js 应 <= 10000 B，实际 ${logConfigBytes}`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-log-limit-"));
  try {
    // 1. 空白/缺少 Power & Decks 的配置写入后两节均包含 FileSizeLimit=0
    const freshCfg = path.join(tmpDir, "fresh-log.config");
    fs.writeFileSync(
      freshCfg,
      "[LoadingScreen]\r\nLogLevel=1\r\nFilePrinting=true\r\n\r\n[Zone]\r\nLogLevel=1\r\n",
      "utf8"
    );
    const freshRes = ensurePowerLogConfig(freshCfg);
    assert.strictEqual(freshRes.ok, true);
    assert.strictEqual(freshRes.status.fileSizeLimit, 0);
    assert.strictEqual(freshRes.status.fileSizeLimitUnlimited, true);
    assert.strictEqual(freshRes.status.decksFileSizeLimit, 0);
    assert.strictEqual(freshRes.status.decksFileSizeLimitUnlimited, true);
    assert.strictEqual(freshRes.status.fullyConfigured, true);
    assert.deepStrictEqual(freshRes.status.missingKeys, []);

    const freshText = fs.readFileSync(freshCfg, "utf8");
    assert.ok(extractSectionLines(freshText, "Power").includes("FileSizeLimit=0"));
    assert.ok(extractSectionLines(freshText, "Decks").includes("FileSizeLimit=0"));

    // 2. 旧版仅配了 LogLevel/FilePrinting/Verbose 的配置：configured=true，但缺 FileSizeLimit
    const legacyCfg = path.join(tmpDir, "legacy-log.config");
    fs.writeFileSync(
      legacyCfg,
      "[Power]\r\nLogLevel=1\r\nFilePrinting=true\r\nVerbose=true\r\n\r\n[Decks]\r\nLogLevel=1\r\nFilePrinting=true\r\nVerbose=true\r\n",
      "utf8"
    );
    const legacyInspect = inspectLogConfig(legacyCfg);
    assert.strictEqual(legacyInspect.configured, true);
    assert.strictEqual(legacyInspect.fullyConfigured, false);
    assert.strictEqual(legacyInspect.fileSizeLimit, null);
    assert.strictEqual(legacyInspect.fileSizeLimitUnlimited, false);
    assert.strictEqual(legacyInspect.decksFileSizeLimit, null);
    assert.strictEqual(legacyInspect.decksFileSizeLimitUnlimited, false);
    assert.ok(legacyInspect.missingKeys.includes("[Power].FileSizeLimit"));
    assert.ok(legacyInspect.missingKeys.includes("[Decks].FileSizeLimit"));

    const legacyFixed = ensurePowerLogConfig(legacyCfg);
    assert.strictEqual(legacyFixed.status.fullyConfigured, true);
    assert.strictEqual(legacyFixed.status.fileSizeLimit, 0);
    assert.strictEqual(legacyFixed.status.decksFileSizeLimit, 0);

    // 3. 大小写混写/非零/重复 FileSizeLimit 覆盖去重 + 非托管节保持原样 + 保留 LogLevel>=1
    const dirtyCfg = path.join(tmpDir, "dirty-log.config");
    fs.writeFileSync(
      dirtyCfg,
      [
        "[Power]",
        "LogLevel=2",
        "FilePrinting=true",
        "Verbose=true",
        "filesizelimit=10485760",
        "FileSizeLimit=5000",
        "",
        "[OtherSection]",
        "FileSizeLimit=9999",
        "",
      ].join("\r\n"),
      "utf8"
    );
    const dirtyBefore = inspectLogConfig(dirtyCfg);
    assert.strictEqual(dirtyBefore.fullyConfigured, false);
    assert.strictEqual(dirtyBefore.fileSizeLimitUnlimited, false);

    const dirtyRes = ensurePowerLogConfig(dirtyCfg);
    assert.strictEqual(dirtyRes.status.fullyConfigured, true);
    assert.strictEqual(dirtyRes.status.logLevel, 2, "已有 >=1 的 LogLevel 应保留");
    assert.strictEqual(dirtyRes.status.fileSizeLimit, 0);
    assert.strictEqual(dirtyRes.status.fileSizeLimitUnlimited, true);

    // 4. 幂等性：再次执行仍仅保留一条 FileSizeLimit=0，且 [OtherSection] 不被改写
    ensurePowerLogConfig(dirtyCfg);
    const finalText = fs.readFileSync(dirtyCfg, "utf8");
    const powerLimitLines = extractSectionLines(finalText, "Power").filter((l) =>
      /^filesizelimit=/i.test(l.trim())
    );
    const decksLimitLines = extractSectionLines(finalText, "Decks").filter((l) =>
      /^filesizelimit=/i.test(l.trim())
    );
    assert.deepStrictEqual(powerLimitLines, ["FileSizeLimit=0"]);
    assert.deepStrictEqual(decksLimitLines, ["FileSizeLimit=0"]);
    assert.ok(
      extractSectionLines(finalText, "OtherSection").includes("FileSizeLimit=9999"),
      "非托管节的 FileSizeLimit 应保持原样"
    );
    console.log("  [128] log-config-limit OK");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
};
