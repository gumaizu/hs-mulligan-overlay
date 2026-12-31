"use strict";

const EventEmitter = require("events");
const fs = require("fs");
const { StringDecoder } = require("string_decoder");
const { findLatestLogFile } = require("./logLocator");

const CHUNK_SIZE = 65536;
const TAIL_LOOKBACK_BYTES = 262144;
const DEFAULT_TAIL_ANCHOR = /GameState\.DebugPrintPower\(\)\s*-\s*CREATE_GAME\b/;

function shortRead() {
  return Object.assign(new Error("Unexpected EOF while reading log"), { code: "EIO" });
}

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
    this.seedTailBytes = options.seedTailBytes || 0;
    this._now = options.now || Date.now;

    this.currentFile = null;
    this.offset = 0;
    this.remainder = "";
    this.decoder = new StringDecoder("utf8");
    this._pollTimer = null;
    this._rescanTimer = null;
    this._reading = false;
    this._running = false;
    this.isCatchup = false;
    this._resetRecovery();
  }

  _resetRecovery() {
    this._pendingTail = null;
    this._lastMtimeMs = 0;
    this._waiting = false;
    this._retryAt = 0;
    this._retryDelay = 0;
  }

  setLogsDir(logsDir) {
    this.logsDir = logsDir || null;
    this.setExplicitFile(null);
  }

  setExplicitFile(filePath) {
    this._resetRecovery();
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
    if (!this._running) return;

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
      } catch (err) {
        if (err.code === "ENOENT") return null;
        throw err;
      }
    }
    if (!this.logsDir) return null;
    // 扫描失败时不能把旧目录误选为轮换目标。无关的不可读历史文件不阻塞当前日志。
    const previous = this.currentFile || this._pendingTail?.filePath;
    let scanError, entryError;
    const latest = findLatestLogFile(this.logsDir, this.fileName, (err, file) => {
      if (file === this.logsDir || file === previous) scanError = err;
      else entryError = err;
    });
    if (scanError) throw scanError;
    if (!latest && entryError) throw entryError;
    // 活跃文件临时消失时，目录里可能只剩上一局的旧日志。不要来回轮换并从头重放。
    if (previous && latest && latest.filePath !== previous && latest.mtimeMs < this._lastMtimeMs) {
      try {
        fs.statSync(previous);
      } catch (err) {
        if (err.code === "ENOENT") return null;
        throw err;
      }
    }
    return latest;
  }

  _waitForFile() {
    this._waiting = true;
    this._retryAt = 0;
    this.emit("status", {
      status: this.logsDir || this.explicitFile ? "waiting_file" : "no_logs_dir",
      logsDir: this.logsDir,
      filePath: null,
    });
  }

  _ioFailure(err) {
    if (!this._running) return;
    if (err.code === "ENOENT") return this._waitForFile();
    // 复用轮询与重扫两个时钟，持续故障最多每 30 秒探测一次。
    this._retryDelay = Math.min(30000, this._retryDelay * 2 || 1000);
    this._retryAt = this._now() + this._retryDelay;
    this.emit("error", err);
  }

  _rescanAndAttach() {
    if (!this._running || this._reading || this._now() < this._retryAt) return;
    let latest;
    try {
      latest = this._resolveTargetFile();
    } catch (err) {
      return this._ioFailure(err);
    }
    if (!latest) return this._waitForFile();

    const changed = this.currentFile !== latest.filePath;
    if (!changed && !this._waiting && !this._retryAt) return;
    this._waiting = false;
    this._retryAt = 0;
    if (changed) {
      this._lastMtimeMs = latest.mtimeMs;
      const initial = this.currentFile === null;
      if (initial && this.startFromTail && latest.size > 0) {
        // 固定首次看到的 EOF。恢复期间新增的行仍须作为实时事件结算。
        if (this._pendingTail?.filePath !== latest.filePath || latest.size < this._pendingTail.size) {
          this._pendingTail = latest;
        }
        if (!this._attachFromRecentGame(latest.filePath, this._pendingTail.size)) return;
      } else {
        this.offset = 0;
        this.remainder = "";
        this.decoder = new StringDecoder("utf8");
      }
      this._pendingTail = null;
      this.currentFile = latest.filePath;
      this.emit("file-change", { filePath: this.currentFile, reason: initial ? "initial" : "rotated" });
    }
    this._pollOnce();
    if (this._running && !this._waiting && !this._retryAt) {
      this._retryDelay = 0;
      this.emit("status", { status: "watching", logsDir: this.logsDir, filePath: this.currentFile });
    }
  }

  _attachFromRecentGame(filePath, fileSize) {
    const startPos = Math.max(0, fileSize - (this.seedTailBytes || TAIL_LOOKBACK_BYTES));
    const buf = Buffer.allocUnsafe(fileSize - startPos);
    let fd;
    try {
      fd = fs.openSync(filePath, "r");
      let n = 0;
      while (n < buf.length) {
        const read = fs.readSync(fd, buf, n, buf.length - n, startPos + n);
        if (!read) throw shortRead();
        n += read;
      }
    } catch (err) {
      this._ioFailure(err);
      return false;
    } finally {
      if (fd !== undefined) this._close(fd);
    }
    if (!this._running || this._retryAt || this._waiting) return false;

    // 整个回溯窗口可读后才交付历史行、推进游标。半行与跨块 UTF-8 留给增量读取。
    this.decoder = new StringDecoder("utf8");
    const lines = this.decoder.write(buf).split(/\r?\n/);
    this.remainder = lines.pop() || "";
    if (startPos > 0) lines.shift();
    this.offset = fileSize;
    let first = this.seedTailBytes ? 0 : -1;
    if (this.tailAnchorRegex) {
      for (let i = lines.length - 1; i >= 0; i--) {
        if (this.tailAnchorRegex.test(lines[i])) {
          first = i;
          break;
        }
      }
    }
    if (first >= 0) {
      this.isCatchup = true;
      try {
        for (let i = first; this._running && i < lines.length; i++) {
          if (lines[i]) this.emit("line", lines[i]);
        }
      } finally {
        this.isCatchup = false;
      }
    }
    return this._running;
  }

  _close(fd) {
    try {
      fs.closeSync(fd);
    } catch (err) {
      this._ioFailure(err);
    }
  }

  _pollOnce() {
    if (!this._running || this._reading) return;
    if (this._retryAt) return this._rescanAndAttach();
    if (this._waiting || !this.currentFile) return;
    this._reading = true;
    let fd;
    try {
      let st;
      try {
        st = fs.statSync(this.currentFile);
        this._lastMtimeMs = st.mtimeMs;
      } catch (err) {
        return this._ioFailure(err);
      }
      if (st.size < this.offset) {
        this.offset = 0;
        this.remainder = "";
        this.decoder = new StringDecoder("utf8");
        this.emit("file-change", { filePath: this.currentFile, reason: "truncated" });
      }

      if (st.size === this.offset || !this._running) return;
      const buf = Buffer.allocUnsafe(CHUNK_SIZE);
      while (this._running && this.offset < st.size) {
        let bytesRead;
        try {
          if (fd === undefined) fd = fs.openSync(this.currentFile, "r");
          const toRead = Math.min(CHUNK_SIZE, st.size - this.offset);
          bytesRead = fs.readSync(fd, buf, 0, toRead, this.offset);
          if (!bytesRead) throw shortRead();
        } catch (err) {
          return this._ioFailure(err);
        }
        this.offset += bytesRead;
        const chunkText = this.decoder.write(buf.subarray(0, bytesRead));
        if (!chunkText) continue;

        const parts = (this.remainder + chunkText).split(/\r?\n/);
        this.remainder = parts.pop() || "";
        for (const line of parts) {
          if (line.length > 0) this.emit("line", line);
        }
      }
    } finally {
      this._reading = false;
      if (fd !== undefined) this._close(fd);
    }
  }
}

module.exports = {
  PowerLogWatcher,
};
