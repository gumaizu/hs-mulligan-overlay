"use strict";

// 竞技场选牌：内存优先 + Windows 原生 OCR 兜底。
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const {
  buildArenaDraftStrip,
  buildArenaDraftStripByIds,
  buildArenaCutStrip,
  matchArenaDeckListByOcrLines,
} = require("../core/arenaDraftAdvisor");
const { readArenaMemory, heroCardIdToClass } = require("./hsMemoryBridge");

const DRAFT_NAME_REGIONS = [
  { x: 0.2, y: 0.34, w: 0.13, h: 0.195 },
  { x: 0.348, y: 0.34, w: 0.13, h: 0.195 },
  { x: 0.496, y: 0.34, w: 0.13, h: 0.195 },
];
const DRAFT_DECK_REGION = [{ x: 0.724, y: 0.078, w: 0.114, h: 0.805 }];

function parseArenaLogDraft(rawText) {
  let heroClass = null;
  let draftedCardIds = [];
  if (!rawText) return { heroClass, draftedCardIds };
  for (const line of String(rawText).split(/\r?\n/)) {
    const heroMatch =
      line.match(/Client chooses:.*?\((HERO_\d{2}[A-Za-z0-9_]*)\)/) ||
      line.match(/DraftManager\.OnChosen\(\).*?hero(?:CardId)?=(HERO_\d{2}[A-Za-z0-9_]*)/i);
    if (heroMatch) {
      heroClass = heroCardIdToClass(heroMatch[1]) || heroClass;
      draftedCardIds = [];
      continue;
    }
    const cardMatch =
      line.match(/Client chooses:.*?\(([A-Z0-9_]{3,})\)/) ||
      line.match(/DraftManager\.OnChosen\(\).*?card=([A-Z0-9_]{3,})/i);
    if (cardMatch) {
      const cid = cardMatch[1].toUpperCase();
      if (!cid.startsWith("HERO_")) draftedCardIds.push(cid);
    }
  }
  return { heroClass, draftedCardIds };
}

function readArenaLogDraft(logsDir) {
  if (!logsDir) return { heroClass: null, draftedCardIds: [] };
  const arenaLog = path.join(String(logsDir), "Arena.log");
  try {
    if (!fs.existsSync(arenaLog)) return { heroClass: null, draftedCardIds: [] };
    const stat = fs.statSync(arenaLog);
    const readBytes = Math.min(stat.size, 256 * 1024);
    const fd = fs.openSync(arenaLog, "r");
    const buf = Buffer.alloc(readBytes);
    try {
      fs.readSync(fd, buf, 0, readBytes, Math.max(0, stat.size - readBytes));
    } finally {
      fs.closeSync(fd);
    }
    return parseArenaLogDraft(buf.toString("utf8"));
  } catch {
    return { heroClass: null, draftedCardIds: [] };
  }
}

function buildPowerShellOcrScript(bounds, regions = DRAFT_NAME_REGIONS) {
  const bx = Math.round(Number(bounds?.x) || 0);
  const by = Math.round(Number(bounds?.y) || 0);
  const bw = Math.round(Number(bounds?.width) || 1920);
  const bh = Math.round(Number(bounds?.height) || 1080);
  const coords = [];
  for (const r of regions) {
    coords.push(
      Math.round(bx + bw * r.x),
      Math.round(by + bh * r.y),
      Math.max(16, Math.round(bw * r.w)),
      Math.max(16, Math.round(bh * r.h))
    );
  }

  return [
    "$ErrorActionPreference='Stop'",
    "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8",
    "Add-Type -AssemblyName System.Drawing",
    "Add-Type -AssemblyName System.Runtime.WindowsRuntime",
    "$null=[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]",
    "$null=[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]",
    "$null=[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]",
    "$null=[Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime]",
    "$asTask=([System.WindowsRuntimeSystemExtensions].GetMethods()|Where-Object{$_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'})[0]",
    "function Await($op,$t){$m=$asTask.MakeGenericMethod($t);$task=$m.Invoke($null,@($op));$task.Wait();return $task.Result}",
    "$lang=[Windows.Globalization.Language]::new('zh-Hans-CN')",
    "$ocr=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)",
    "if(-not $ocr){$ocr=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()}",
    `$coords=@(${coords.join(",")})`,
    "$out=@()",
    "for($i=0;$i -lt $coords.Count;$i+=4){",
    "  $rx=$coords[$i];$ry=$coords[$i+1];$rw=$coords[$i+2];$rh=$coords[$i+3]",
    "  $tmp=[System.IO.Path]::Combine([System.IO.Path]::GetTempPath(),'hs-arena-'+[guid]::NewGuid().ToString('N')+'.png')",
    "  try{",
    "    $bmp=New-Object System.Drawing.Bitmap($rw,$rh)",
    "    $g=[System.Drawing.Graphics]::FromImage($bmp)",
    "    $g.CopyFromScreen($rx,$ry,0,0,$bmp.Size)",
    "    $g.Dispose()",
    "    $big=New-Object System.Drawing.Bitmap(($rw*3),($rh*3))",
    "    $g2=[System.Drawing.Graphics]::FromImage($big)",
    "    $g2.InterpolationMode=[System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic",
    "    $g2.DrawImage($bmp,0,0,$big.Width,$big.Height)",
    "    $g2.Dispose();$bmp.Dispose()",
    "    $big.Save($tmp,[System.Drawing.Imaging.ImageFormat]::Png);$big.Dispose()",
    "    $sf=Await([Windows.Storage.StorageFile]::GetFileFromPathAsync($tmp))([Windows.Storage.StorageFile])",
    "    $st=Await($sf.OpenAsync([Windows.Storage.FileAccessMode]::Read))([Windows.Storage.Streams.IRandomAccessStream])",
    "    $dec=Await([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($st))([Windows.Graphics.Imaging.BitmapDecoder])",
    "    $sb=Await($dec.GetSoftwareBitmapAsync())([Windows.Graphics.Imaging.SoftwareBitmap])",
    "    $res=Await($ocr.RecognizeAsync($sb))([Windows.Media.Ocr.OcrResult])",
    "    $st.Dispose()",
    "    $lines=@($res.Lines | ForEach-Object { ($_.Text -replace '\\s+','') })",
    "    $out+=($lines -join \"`n\")",
    "  }catch{$out+=''}finally{if(Test-Path $tmp){Remove-Item $tmp -Force -ErrorAction SilentlyContinue}}",
    "}",
    "ConvertTo-Json -InputObject $out -Compress",
  ].join(";");
}

function captureRegionsOcr(bounds, regions, { timeoutMs = 8000 } = {}) {
  const count = regions.length;
  const empty = Array.from({ length: count }, () => "");
  return new Promise((resolve) => {
    if (process.platform !== "win32") return resolve(empty);
    const script = buildPowerShellOcrScript(bounds, regions);
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout) return resolve(empty);
        try {
          const parsed = JSON.parse(String(stdout).trim());
          if (Array.isArray(parsed)) {
            return resolve(Array.from({ length: count }, (_, i) => String(parsed[i] || "")));
          }
          if (typeof parsed === "string") {
            const out = empty.slice();
            out[0] = parsed;
            return resolve(out);
          }
        } catch {
          // ignore parse failure
        }
        resolve(empty);
      }
    );
  });
}

function captureDraftCardNames(bounds, opts) {
  return captureRegionsOcr(bounds, DRAFT_NAME_REGIONS, opts);
}

function captureDraftDeckSidebar(bounds, opts) {
  return captureRegionsOcr(bounds, DRAFT_DECK_REGION, opts).then((arr) => arr[0] || "");
}

function resolveDraftContext(state, override) {
  if (override && (Array.isArray(override.draftedCardIds) || override.heroClass)) {
    return {
      heroClass: override.heroClass || null,
      draftedCardIds: Array.isArray(override.draftedCardIds) ? override.draftedCardIds : [],
    };
  }
  const logsDir =
    (state && (state.logsDir || (state.bootLogs && state.bootLogs.logsDir))) || null;
  const fromLog = readArenaLogDraft(logsDir);
  if (fromLog.draftedCardIds.length || fromLog.heroClass) return fromLog;
  return {
    heroClass: (state && state.arenaDraftClass) || null,
    draftedCardIds: Array.isArray(state && state.arenaDraftDeck) ? state.arenaDraftDeck : [],
  };
}

function computeScaledBounds(screen) {
  const display =
    screen && typeof screen.getPrimaryDisplay === "function"
      ? screen.getPrimaryDisplay()
      : null;
  const rawBounds = (display && display.bounds) || { x: 0, y: 0, width: 1920, height: 1080 };
  const sf = Number(display && display.scaleFactor) > 0 ? Number(display.scaleFactor) : 1;
  return {
    x: Math.round((Number(rawBounds.x) || 0) * sf),
    y: Math.round((Number(rawBounds.y) || 0) * sf),
    width: Math.round((Number(rawBounds.width) || 1920) * sf),
    height: Math.round((Number(rawBounds.height) || 1080) * sf),
  };
}

function stripSignature(strip) {
  if (!strip || !Array.isArray(strip.slots)) return "";
  return strip.slots
    .map((s) => `${s.cardId || ""}:${s.score || 0}:${s.synergyBonus || 0}`)
    .join("|");
}

function readArenaLogSize(state) {
  const logsDir =
    (state && (state.logsDir || (state.bootLogs && state.bootLogs.logsDir))) || null;
  if (!logsDir) return -1;
  try {
    return fs.statSync(path.join(String(logsDir), "Arena.log")).size;
  } catch {
    return -1;
  }
}

function stopArenaDraftWatch(state) {
  if (!state) return;
  if (state._arenaDraftWatchTimer) {
    clearInterval(state._arenaDraftWatchTimer);
    state._arenaDraftWatchTimer = null;
  }
  if (state._arenaDraftLogDelay) {
    clearTimeout(state._arenaDraftLogDelay);
    state._arenaDraftLogDelay = null;
  }
}

async function tryBuildCutStrip({ state, bounds, ctx, runDeckOcr }) {
  const logIds = Array.isArray(ctx && ctx.draftedCardIds) ? ctx.draftedCardIds : [];
  let ocrIds = [];
  if (typeof runDeckOcr === "function") {
    try {
      const rawSidebar = await runDeckOcr(bounds);
      ocrIds = matchArenaDeckListByOcrLines(rawSidebar);
    } catch {
      ocrIds = [];
    }
  }
  const prevSet = state && state._arenaCutCardSet instanceof Set ? state._arenaCutCardSet : new Set();
  const base = logIds.length >= 25 ? logIds : logIds.concat(ocrIds);
  for (const id of base) prevSet.add(id);
  if (state) state._arenaCutCardSet = prevSet;
  const merged = logIds.length >= 25 ? logIds.slice() : Array.from(prevSet);
  if (merged.length < 5) return null;
  const source = logIds.length >= 25 ? "log" : logIds.length ? "mixed" : "ocr";
  return buildArenaCutStrip(merged, {
    heroClass: ctx && ctx.heroClass,
    cutCount: 5,
    source,
  });
}

async function runDraftScanOnce({
  state,
  screen,
  syncSlotStrip,
  runOcr = captureDraftCardNames,
  runDeckOcr = captureDraftDeckSidebar,
  readMemory = readArenaMemory,
  draftContext = null,
  isAuto = false,
}) {
  if (!state || state._arenaDraftScanning) return null;
  if (isAuto && !state.arenaDraftStrip) return null;
  state._arenaDraftScanning = true;
  try {
    const mem = typeof readMemory === "function" ? await readMemory().catch(() => null) : null;
    if (isAuto && !state.arenaDraftStrip) return null;
    const ctx = resolveDraftContext(state, draftContext);
    if (mem && mem.ok) {
      const effDeck = mem.deckCardIds.length ? mem.deckCardIds : ctx.draftedCardIds;
      const effClass = mem.heroClass || ctx.heroClass;
      if (mem.choices.length >= 1) {
        const mStrip = buildArenaDraftStripByIds(mem.choices, { heroClass: effClass, draftedCardIds: effDeck, source: "memory" });
        state._arenaDraftEmptyTicks = 0;
        if (!isAuto || stripSignature(mStrip) !== stripSignature(state.arenaDraftStrip)) {
          state.arenaDraftStrip = mStrip;
          if (typeof syncSlotStrip === "function") syncSlotStrip();
        }
        return mStrip;
      }
      const inCut = (Array.isArray(mem.redraftCardIds) && mem.redraftCardIds.length > 0) || effDeck.length > 30;
      if (inCut && effDeck.length >= 25) {
        const cutStrip = buildArenaCutStrip(effDeck, { heroClass: effClass, cutCount: 5, source: "memory" });
        stopArenaDraftWatch(state);
        state.arenaDraftStrip = cutStrip;
        if (typeof syncSlotStrip === "function") syncSlotStrip();
        return cutStrip;
      }
      if (isAuto) {
        state._arenaDraftEmptyTicks = (state._arenaDraftEmptyTicks || 0) + 1;
        if (state._arenaDraftEmptyTicks >= 2) {
          stopArenaDraftWatch(state);
          state.arenaDraftStrip = null;
          if (typeof syncSlotStrip === "function") syncSlotStrip();
        }
      }
      return null;
    }
    const bounds = computeScaledBounds(screen);
    const texts = await runOcr(bounds);
    if (isAuto && !state.arenaDraftStrip) return null;
    const strip = buildArenaDraftStrip(texts, ctx);
    if (isAuto) {
      if (strip.matchedCount === 0) {
        state._arenaDraftEmptyTicks = (state._arenaDraftEmptyTicks || 0) + 1;
        if (state._arenaDraftEmptyTicks >= 2 && state.arenaDraftStrip.kind === "arenaDraft") {
          state._arenaCutCardSet = new Set();
          const cutStrip = await tryBuildCutStrip({ state, bounds, ctx, runDeckOcr });
          if (cutStrip) {
            stopArenaDraftWatch(state);
            state.arenaDraftStrip = cutStrip;
            if (typeof syncSlotStrip === "function") syncSlotStrip();
            return cutStrip;
          }
        }
        if (state._arenaDraftEmptyTicks >= 4) {
          stopArenaDraftWatch(state);
          state.arenaDraftStrip = null;
          if (typeof syncSlotStrip === "function") syncSlotStrip();
        }
        return null;
      }
      state._arenaDraftEmptyTicks = 0;
      if (stripSignature(strip) !== stripSignature(state.arenaDraftStrip)) {
        state.arenaDraftStrip = strip;
        if (typeof syncSlotStrip === "function") syncSlotStrip();
      }
      return strip;
    }
    state._arenaDraftEmptyTicks = 0;
    if (strip.matchedCount === 0) {
      state._arenaCutCardSet = new Set();
      const cutStrip = await tryBuildCutStrip({ state, bounds, ctx, runDeckOcr });
      if (cutStrip) {
        state.arenaDraftStrip = cutStrip;
        if (typeof syncSlotStrip === "function") syncSlotStrip();
        return cutStrip;
      }
    }
    state.arenaDraftStrip = strip;
    if (typeof syncSlotStrip === "function") syncSlotStrip();
    return strip;
  } finally {
    state._arenaDraftScanning = false;
  }
}

function startArenaDraftWatch({
  state,
  screen,
  syncSlotStrip,
  runOcr = captureDraftCardNames,
  runDeckOcr = captureDraftDeckSidebar,
  readMemory = readArenaMemory,
  draftContext = null,
  isForeground = null,
  pollMs = 1600,
  logCheckMs = 400,
  logDelayMs = 650,
}) {
  stopArenaDraftWatch(state);
  let lastLogSize = readArenaLogSize(state);
  let lastPollAt = Date.now();

  const timer = setInterval(() => {
    if (!state.arenaDraftStrip || state.arenaDraftStrip.kind !== "arenaDraft") {
      stopArenaDraftWatch(state);
      return;
    }
    if (typeof isForeground === "function" && !isForeground()) return;

    const curLogSize = readArenaLogSize(state);
    if (curLogSize >= 0 && lastLogSize >= 0 && curLogSize !== lastLogSize) {
      lastLogSize = curLogSize;
      lastPollAt = Date.now();
      if (state._arenaDraftLogDelay) clearTimeout(state._arenaDraftLogDelay);
      const delay = setTimeout(() => {
        state._arenaDraftLogDelay = null;
        runDraftScanOnce({ state, screen, syncSlotStrip, runOcr, runDeckOcr, readMemory, draftContext, isAuto: true }).catch(() => {});
      }, logDelayMs);
      if (typeof delay.unref === "function") delay.unref();
      state._arenaDraftLogDelay = delay;
      return;
    }

    const now = Date.now();
    if (now - lastPollAt >= pollMs) {
      lastPollAt = now;
      runDraftScanOnce({ state, screen, syncSlotStrip, runOcr, runDeckOcr, readMemory, draftContext, isAuto: true }).catch(() => {});
    }
  }, logCheckMs);
  if (typeof timer.unref === "function") timer.unref();
  state._arenaDraftWatchTimer = timer;
}

function startArenaCutWatch({
  state,
  screen,
  syncSlotStrip,
  runDeckOcr = captureDraftDeckSidebar,
  readMemory = readArenaMemory,
  draftContext = null,
  isForeground = null,
  pollMs = 1200,
}) {
  stopArenaDraftWatch(state);
  let emptyTicks = 0;
  const hide = () => {
    stopArenaDraftWatch(state);
    state._arenaCutCardSet = null;
    state.arenaDraftStrip = null;
    if (typeof syncSlotStrip === "function") syncSlotStrip();
  };
  const timer = setInterval(async () => {
    if (!state.arenaDraftStrip || state.arenaDraftStrip.kind !== "arenaCut") {
      stopArenaDraftWatch(state);
      return;
    }
    if (state._arenaDraftScanning) return;
    if (typeof isForeground === "function" && !isForeground()) return;
    state._arenaDraftScanning = true;
    try {
      if (state.arenaDraftStrip.source === "memory" && typeof readMemory === "function") {
        const mem = await readMemory().catch(() => null);
        if (!state.arenaDraftStrip || state.arenaDraftStrip.kind !== "arenaCut") return;
        const doneCut =
          !mem ||
          !mem.ok ||
          (mem.choices.length === 0 &&
            (!Array.isArray(mem.redraftCardIds) || mem.redraftCardIds.length === 0) &&
            mem.deckCardIds.length <= 30);
        if (doneCut) {
          emptyTicks += 1;
          if (emptyTicks >= 2) hide();
          return;
        }
        emptyTicks = 0;
        return;
      }
      const prevSize = state._arenaCutCardSet instanceof Set ? state._arenaCutCardSet.size : 0;
      const bounds = computeScaledBounds(screen);
      const rawSidebar = typeof runDeckOcr === "function" ? await runDeckOcr(bounds).catch(() => "") : "";
      if (!state.arenaDraftStrip || state.arenaDraftStrip.kind !== "arenaCut") return;
      const ocrIds = matchArenaDeckListByOcrLines(rawSidebar);
      if (ocrIds.length < 3) {
        emptyTicks += 1;
        if (emptyTicks >= 2) hide();
        return;
      }
      emptyTicks = 0;
      const ctx = resolveDraftContext(state, draftContext);
      const prevSet = state._arenaCutCardSet instanceof Set ? state._arenaCutCardSet : new Set();
      for (const id of ocrIds) prevSet.add(id);
      state._arenaCutCardSet = prevSet;
      if (prevSet.size > prevSize) {
        state.arenaDraftStrip = buildArenaCutStrip(Array.from(prevSet), {
          heroClass: ctx && ctx.heroClass,
          cutCount: 5,
          source: "ocr",
        });
        if (typeof syncSlotStrip === "function") syncSlotStrip();
      }
    } finally {
      state._arenaDraftScanning = false;
    }
  }, Math.max(30, Number(pollMs) || 1200));
  if (typeof timer.unref === "function") timer.unref();
  state._arenaDraftWatchTimer = timer;
}

async function toggleArenaDraftScan({
  state,
  screen,
  syncSlotStrip,
  runOcr = captureDraftCardNames,
  runDeckOcr = captureDraftDeckSidebar,
  readMemory = readArenaMemory,
  draftContext = null,
  isForeground = null,
  autoRefresh = true,
  pollMs = 1600,
  logCheckMs = 400,
}) {
  if (!state) return null;
  if (state.arenaDraftStrip) {
    stopArenaDraftWatch(state);
    state._arenaCutCardSet = null;
    state.arenaDraftStrip = null;
    if (typeof syncSlotStrip === "function") syncSlotStrip();
    return null;
  }
  const strip = await runDraftScanOnce({
    state,
    screen,
    syncSlotStrip,
    runOcr,
    runDeckOcr,
    readMemory,
    draftContext,
    isAuto: false,
  });
  if (strip && strip.kind === "arenaDraft" && autoRefresh) {
    startArenaDraftWatch({
      state,
      screen,
      syncSlotStrip,
      runOcr,
      runDeckOcr,
      readMemory,
      draftContext,
      isForeground,
      pollMs,
      logCheckMs,
    });
  } else if (strip && strip.kind === "arenaCut" && autoRefresh) {
    startArenaCutWatch({ state, screen, syncSlotStrip, runDeckOcr, readMemory, draftContext, isForeground, pollMs: Math.min(pollMs, 1200) });
  }
  return strip;
}

module.exports = {
  DRAFT_NAME_REGIONS,
  parseArenaLogDraft,
  readArenaLogDraft,
  captureDraftCardNames,
  stopArenaDraftWatch,
  toggleArenaDraftScan,
};
