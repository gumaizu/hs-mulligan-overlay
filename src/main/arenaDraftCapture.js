"use strict";

// 竞技场选牌截屏 OCR 与 Arena.log 只读采集辅助（从 arenaDraftOcr.js 拆出以严守 <16KB 软线）。
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { heroCardIdToClass } = require("./hsMemoryBridge");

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

function buildPowerShellOcrScript(bounds, regions = DRAFT_NAME_REGIONS) {
  const bx = Math.round(Number(bounds?.x) || 0);
  const by = Math.round(Number(bounds?.y) || 0);
  const bw = Math.max(64, Math.round(Number(bounds?.width) || 1920));
  const bh = Math.max(64, Math.round(Number(bounds?.height) || 1080));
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
    "try{Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class HsDpi{[DllImport(\"user32.dll\")]public static extern bool SetProcessDpiAwarenessContext(IntPtr v);[DllImport(\"user32.dll\")]public static extern bool SetProcessDPIAware();}';if(-not [HsDpi]::SetProcessDpiAwarenessContext([IntPtr](-4))){[void][HsDpi]::SetProcessDPIAware()}}catch{}",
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
    try {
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
    } catch {
      resolve(empty);
    }
  });
}

function captureDraftCardNames(bounds, opts) {
  return captureRegionsOcr(bounds, DRAFT_NAME_REGIONS, opts);
}

function captureDraftDeckSidebar(bounds, opts) {
  return captureRegionsOcr(bounds, DRAFT_DECK_REGION, opts).then((arr) => arr[0] || "");
}

function computeScaledBounds(screen) {
  const display =
    screen && typeof screen.getPrimaryDisplay === "function"
      ? screen.getPrimaryDisplay()
      : null;
  const rawBounds = (display && display.bounds) || { x: 0, y: 0, width: 1920, height: 1080 };
  const dipRect = {
    x: Number.isFinite(Number(rawBounds.x)) ? Math.round(Number(rawBounds.x)) : 0,
    y: Number.isFinite(Number(rawBounds.y)) ? Math.round(Number(rawBounds.y)) : 0,
    width: Math.max(64, Math.round(Number(rawBounds.width) > 0 ? Number(rawBounds.width) : 1920)),
    height: Math.max(64, Math.round(Number(rawBounds.height) > 0 ? Number(rawBounds.height) : 1080)),
  };
  if (screen && typeof screen.dipToScreenRect === "function") {
    try {
      const phys = screen.dipToScreenRect(null, dipRect);
      if (phys && Number(phys.width) > 0 && Number(phys.height) > 0) {
        return {
          x: Math.round(Number(phys.x) || 0),
          y: Math.round(Number(phys.y) || 0),
          width: Math.max(64, Math.round(Number(phys.width))),
          height: Math.max(64, Math.round(Number(phys.height))),
        };
      }
    } catch {
      // 回退到按当前屏幕 scaleFactor 换算
    }
  }
  const sf = Number(display && display.scaleFactor) > 0 ? Number(display.scaleFactor) : 1;
  return {
    x: Math.round(dipRect.x * sf),
    y: Math.round(dipRect.y * sf),
    width: Math.max(64, Math.round(dipRect.width * sf)),
    height: Math.max(64, Math.round(dipRect.height * sf)),
  };
}

module.exports = {
  DRAFT_NAME_REGIONS,
  DRAFT_DECK_REGION,
  parseArenaLogDraft,
  readArenaLogDraft,
  readArenaLogSize,
  buildPowerShellOcrScript,
  captureDraftCardNames,
  captureDraftDeckSidebar,
  computeScaledBounds,
};
