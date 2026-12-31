"use strict";

const fs = require("fs");
const { resolveReaderExe } = require("../src/main/hsMemoryBridge");

module.exports = function checkReader({ packager }) {
  const file = resolveReaderExe({ projectDir: packager.projectDir });
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || !stat.size) {
    throw new Error(`Missing or empty memory reader: ${file}`);
  }
};
