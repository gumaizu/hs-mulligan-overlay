"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { load } = require("js-yaml");
const { DEFAULT_READER_EXE, resolveReaderExe, readArenaMemory } = require("../../../src/main/hsMemoryBridge");
const { toggleArenaDraftScan } = require("../../../src/main/arenaDraftOcr");
const checkReader = require("../../check-reader");

module.exports = async function testPortableResources() {
  const root = path.resolve(__dirname, "../../..");
  const reader = "tools/hs-memory-reader/hs-mem-reader.exe";
  const config = load(fs.readFileSync(path.join(root, "electron-builder.yml"), "utf8"));
  assert.equal(config.beforePack, "./scripts/check-reader.js");
  assert.deepEqual(config.extraResources, [reader]);
  for (const edition of ["basic", "pro"]) {
    const build = require("../../../package.json").scripts[`build:${edition}`];
    assert.ok(build.includes(`--config.extraMetadata.hsEdition=${edition}`));
    assert.doesNotMatch(build, /--config(?:[= ]|\.(?:files|extraResources|beforePack))/);
  }

  const fixtures = {
    "scripts/fixtures/sample_coin_mulligan.log": "SendChoices",
    "scripts/fixtures/sample_tracker_game.log": "STATE value=COMPLETE",
    "scripts/fixtures/sample_decks.log": "Deck Contents Received",
  };
  assert.deepEqual(config.files.filter(f => f.startsWith("scripts/fixtures/")).sort(), Object.keys(fixtures).sort());
  assert.ok(config.files.includes("!scripts/replay/**"));
  for (const [file, marker] of Object.entries(fixtures)) {
    assert.ok(fs.readFileSync(path.join(root, file), "utf8").includes(marker), file);
  }

  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "r06-"));
  try {
    const resourcesPath = path.join(projectDir, "resources");
    assert.equal(DEFAULT_READER_EXE, path.join(root, reader));
    assert.equal(resolveReaderExe({ resourcesPath }), DEFAULT_READER_EXE);
    const exePath = resolveReaderExe({ isPackaged: true, resourcesPath });
    assert.equal(exePath, path.join(resourcesPath, reader));
    const check = () => checkReader({ packager: { projectDir } });
    assert.throws(check, /Missing or empty memory reader/);
    const stub = path.join(projectDir, reader);
    fs.mkdirSync(path.dirname(stub), { recursive: true });
    fs.writeFileSync(stub, "");
    assert.throws(check, /Missing or empty memory reader/);
    fs.writeFileSync(stub, "test stub");
    check();

    const readMemory = () => readArenaMemory({ exePath });
    const reason = process.platform === "win32" ? "reader_exe_missing" : "non_win32";
    assert.deepEqual(await readMemory(), { ok: false, reason });
    let scans = 0;
    const strip = await toggleArenaDraftScan({
      state: {}, autoRefresh: false, readMemory,
      runOcr: async () => { scans++; return ["", "", ""]; },
      runDeckOcr: async () => "",
    });
    assert.equal(scans, 1);
    assert.equal(strip, null);
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
  console.log("  [PASS] R06 portable reader, missing reader fallback and smoke fixtures");
};
