"use strict";

const EventEmitter = require("events");
const fs = require("fs");
const { StringDecoder } = require("string_decoder");
const { findLatestLogFile } = require("./logLocator");

const CHUNK_SIZE = 65536;
const TAIL_LOOKBACK_BYTES = 262144;
const DEFAULT_TAIL_ANCHOR = /GameState\.DebugPrintPower\(\)\s*-\s*CREATE_GAME\b/;

class PowerLogWatcher extends EventEmitter {
  constructor(options = {}) {
    super();
    this.logsDir = options.logsDir || null;
    this.explicitFile = options.explicitFile || null;
    this.fileName = options.fileName || "Power.log";
    this.tailAnchorRegex =
      options.tailAnchorRegex !== undefined
        ? options.tailAnchorRegex
        : DEFAULT_TAIL_ANCHOR;
    this.pollIntervalMs = options.pollIntervalMs || 250;
    this.rescanIntervalMs = options.rescanIntervalMs || 3000;
    this.startFromTail = options.startFromTail !== false;

    this.currentFile = null;
    this.offset = 0;
    this.remainder = "";
    this.decoder = new StringDecoder("utf8");
    this._pollTimer = null;
    this._rescanTimer = null;
    this._reading = false;
    this._running = false;
    this.isCatchup = false;
  }

  setLogsDir(logsDir) {
    this.logsDir = logsDir || null;
    this.explicitFile = null;
    this.currentFile = null;
    this.offset = 0;
    this.remainder = "";
    if (this._running) {
      this._rescanAndAttach();
    }
  }

  setExplicitFile(filePath) {
    this.explicitFile = filePath || null;
    this.currentFile = null;
    this.offset = 0;
    this.remainder = "";
    if (this._running) {
      this._rescanAndAttach();
    }
  }

  start() {
    if (this._running) return;
    this._running = true;
    this._rescanAndAttach();

    this._pollTimer = setInterval(() => {
      this._pollOnce();
    }, this.pollIntervalMs);

    this._rescanTimer = setInterval(() => {
      this._rescanAndAttach();
    }, this.rescanIntervalMs);
  }

  stop() {
    this._running = false;
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
    if (this._rescanTimer) {
      clearInterval(this._rescanTimer);
      this._rescanTimer = null;
    }
  }

  _resolveTargetFile() {
    if (this.explicitFile) {
      try {
        const st = fs.statSync(this.explicitFile);
        if (st.isFile()) {
          return { filePath: this.explicitFile, mtimeMs: st.mtimeMs, size: st.size };
        }
      } catch {
        return null;
      }
    }
    if (!this.logsDir) return null;
    return findLatestLogFile(this.logsDir, this.fileName);
  }

  _rescanAndAttach() {
    if (!this._running) return;
    const latest = this._resolveTargetFile();
    if (!latest) {
      this.emit("status", {
        status: this.logsDir || this.explicitFile ? "waiting_file" : "no_logs_dir",
        logsDir: this.logsDir,
        filePath: null,
      });
      return;
    }

    if (this.currentFile !== latest.filePath) {
      const isInitialAttach = this.currentFile === null;
      this.currentFile = latest.filePath;
      this.decoder = new StringDecoder("utf8");
      this.remainder = "";

      if (isInitialAttach && this.startFromTail && latest.size > 0) {
        this._attachFromRecentGame(latest.filePath, latest.size);
      } else {
        this.offset = 0;
      }

      this.emit("file-change", {
        filePath: this.currentFile,
        reason: isInitialAttach ? "initial" : "rotated",
      });
      this.emit("status", {
        status: "watching",
        logsDir: this.logsDir,
        filePath: this.currentFile,
      });

      this._pollOnce();
    }
  }

  _attachFromRecentGame(filePath, fileSize) {
    const startPos = Math.max(0, fileSize - TAIL_LOOKBACK_BYTES);
    const len = fileSize - startPos;
    let fd = null;
    try {
      fd = fs.openSync(filePath, "r");
      const buf = Buffer.allocUnsafe(len);
      const bytesRead = fs.readSync(fd, buf, 0, len, startPos);
      const text = buf.subarray(0, bytesRead).toString("utf8");
      const lines = text.split(/\r?\n/);

      if (startPos > 0 && lines.length > 0) {
        lines.shift();
      }

      let lastAnchorIdx = -1;
      if (this.tailAnchorRegex) {
        for (let i = lines.length - 1; i >= 0; i--) {
          if (this.tailAnchorRegex.test(lines[i])) {
            lastAnchorIdx = i;
            break;
          }
        }
      }

      this.offset = fileSize;

      if (lastAnchorIdx >= 0) {
        this.isCatchup = true;
        const recentLines = lines.slice(lastAnchorIdx);
        for (const line of recentLines) {
          if (line.length > 0) this.emit("line", line);
        }
      }
    } catch (err) {
      this.offset = fileSize;
      this.emit("error", err);
    } finally {
      this.isCatchup = false;
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // Ignore close error
        }
      }
    }
  }

  _pollOnce() {
    if (!this._running || this._reading || !this.currentFile) return;
    this._reading = true;

    let fd = null;
    try {
      const st = fs.statSync(this.currentFile);
      if (st.size < this.offset) {
        this.offset = 0;
        this.remainder = "";
        this.decoder = new StringDecoder("utf8");
        this.emit("file-change", {
          filePath: this.currentFile,
          reason: "truncated",
        });
      }

      if (st.size === this.offset) {
        return;
      }

      fd = fs.openSync(this.currentFile, "r");
      const buf = Buffer.allocUnsafe(CHUNK_SIZE);
      while (this.offset < st.size) {
        const toRead = Math.min(CHUNK_SIZE, st.size - this.offset);
        const bytesRead = fs.readSync(fd, buf, 0, toRead, this.offset);
        if (bytesRead <= 0) break;
        this.offset += bytesRead;

        const chunkText = this.decoder.write(buf.subarray(0, bytesRead));
        if (!chunkText) continue;

        const combined = this.remainder + chunkText;
        const parts = combined.split(/\r?\n/);
        this.remainder = parts.pop() || "";

        for (const line of parts) {
          if (line.length > 0) this.emit("line", line);
        }
      }
    } catch (err) {
      if (err && err.code !== "ENOENT") {
        this.emit("error", err);
      }
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // Ignore close error
        }
      }
      this._reading = false;
    }
  }
}

module.exports = {
  PowerLogWatcher,
};
