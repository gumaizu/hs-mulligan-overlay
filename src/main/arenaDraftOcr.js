"use strict";

// 地下竞技场选牌 3 选 1 轻量截屏 + Windows 原生中文 OCR（零额外 npm 依赖）。
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { buildArenaDraftStrip } = require("../core/arenaDraftAdvisor");

// 炉石 16:9 竞技场选牌界面 3 张候选牌中文名横条区域（避开法力水晶与边框，按真机 16:9 截图实测校准）。
const DRAFT_NAME_REGIONS = [
  { x: 0.212, y: 0.346, w: 0.108, h: 0.052 },
  { x: 0.36, y: 0.346, w: 0.108, h: 0.052 },
  { x: 0.508, y: 0.346, w: 0.108, h: 0.052 },
];

const HERO_PREFIX_TO_CLASS = {
  HERO_01: "WARRIOR",
  HERO_02: "SHAMAN",
  HERO_03: "ROGUE",
  HERO_04: "PALADIN",
  HERO_05: "HUNTER",
  HERO_06: "DRUID",
  HERO_07: "WARLOCK",
  HERO_08: "MAGE",
  HERO_09: "PRIEST",
  HERO_10: "DEMONHUNTER",
  HERO_11: "DEATHKNIGHT",
};

/** 从 Arena.log 文本解析当前轮已选英雄职业与已选卡牌 ID 列表（遇到新选英雄自动重置）。 */
function parseArenaLogDraft(rawText) {
  let heroClass = null;
  let draftedCardIds = [];
  if (!rawText) return { heroClass, draftedCardIds };
  for (const line of String(rawText).split(/\r?\n/)) {
    const heroMatch =
      line.match(/Client chooses:.*?\((HERO_\d{2}[A-Za-z0-9_]*)\)/) ||
      line.match(/DraftManager\.OnChosen\(\).*?hero(?:CardId)?=(HERO_\d{2}[A-Za-z0-9_]*)/i);
    if (heroMatch) {
      const prefix = heroMatch[1].slice(0, 7).toUpperCase();
      heroClass = HERO_PREFIX_TO_CLASS[prefix] || heroClass;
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

/** 从日志目录读取 Arena.log（缺失/不可读安全返回空，不抛错）。 */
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

function buildPowerShellOcrScript(bounds) {
  const bx = Math.round(Number(bounds?.x) || 0);
  const by = Math.round(Number(bounds?.y) || 0);
  const bw = Math.round(Number(bounds?.width) || 1920);
  const bh = Math.round(Number(bounds?.height) || 1080);
  const coords = [];
  for (const r of DRAFT_NAME_REGIONS) {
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
    "    $m=[float[][]]::new(5);$m[0]=[float[]]@(0.6,0.6,0.6,0,0);$m[1]=[float[]]@(1.18,1.18,1.18,0,0);$m[2]=[float[]]@(0.22,0.22,0.22,0,0);$m[3]=[float[]]@(0,0,0,1,0);$m[4]=[float[]]@(-0.35,-0.35,-0.35,0,1)",
    "    $cm=New-Object System.Drawing.Imaging.ColorMatrix(,$m)",
    "    $ia=New-Object System.Drawing.Imaging.ImageAttributes;$ia.SetColorMatrix($cm)",
    "    $g2.DrawImage($bmp,(New-Object System.Drawing.Rectangle(0,0,$big.Width,$big.Height)),0,0,$bmp.Width,$bmp.Height,[System.Drawing.GraphicsUnit]::Pixel,$ia)",
    "    $ia.Dispose();$g2.Dispose();$bmp.Dispose()",
    "    $big.Save($tmp,[System.Drawing.Imaging.ImageFormat]::Png);$big.Dispose()",
    "    $sf=Await([Windows.Storage.StorageFile]::GetFileFromPathAsync($tmp))([Windows.Storage.StorageFile])",
    "    $st=Await($sf.OpenAsync([Windows.Storage.FileAccessMode]::Read))([Windows.Storage.Streams.IRandomAccessStream])",
    "    $dec=Await([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($st))([Windows.Graphics.Imaging.BitmapDecoder])",
    "    $sb=Await($dec.GetSoftwareBitmapAsync())([Windows.Graphics.Imaging.SoftwareBitmap])",
    "    $res=Await($ocr.RecognizeAsync($sb))([Windows.Media.Ocr.OcrResult])",
    "    $st.Dispose()",
    "    $out+=($res.Text -replace '\\s+','')",
    "  }catch{$out+=''}finally{if(Test-Path $tmp){Remove-Item $tmp -Force -ErrorAction SilentlyContinue}}",
    "}",
    "ConvertTo-Json -InputObject $out -Compress",
  ].join(";");
}

function captureDraftCardNames(bounds, { timeoutMs = 8000 } = {}) {
  return new Promise((resolve) => {
    if (process.platform !== "win32") return resolve(["", "", ""]);
    const script = buildPowerShellOcrScript(bounds);
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout) return resolve(["", "", ""]);
        try {
          const parsed = JSON.parse(String(stdout).trim());
          if (Array.isArray(parsed)) return resolve(parsed.slice(0, 3).map((s) => String(s || "")));
          if (typeof parsed === "string") return resolve([parsed, "", ""]);
        } catch {
          // ignore parse failure
        }
        resolve(["", "", ""]);
      }
    );
  });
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

/** Alt+R 热键切换：已显示则收起；未显示则截屏识别 3 张牌并结合已选卡组配合加分贴条。 */
async function toggleArenaDraftScan({
  state,
  screen,
  syncSlotStrip,
  runOcr = captureDraftCardNames,
  draftContext = null,
}) {
  if (!state) return null;
  if (state.arenaDraftStrip) {
    state.arenaDraftStrip = null;
    if (typeof syncSlotStrip === "function") syncSlotStrip();
    return null;
  }
  if (state._arenaDraftScanning) return null;
  state._arenaDraftScanning = true;
  try {
    const display =
      screen && typeof screen.getPrimaryDisplay === "function"
        ? screen.getPrimaryDisplay()
        : null;
    const rawBounds = (display && display.bounds) || { x: 0, y: 0, width: 1920, height: 1080 };
    const sf = Number(display && display.scaleFactor) > 0 ? Number(display.scaleFactor) : 1;
    const bounds = {
      x: Math.round((Number(rawBounds.x) || 0) * sf),
      y: Math.round((Number(rawBounds.y) || 0) * sf),
      width: Math.round((Number(rawBounds.width) || 1920) * sf),
      height: Math.round((Number(rawBounds.height) || 1080) * sf),
    };
    const texts = await runOcr(bounds);
    const ctx = resolveDraftContext(state, draftContext);
    const strip = buildArenaDraftStrip(texts, ctx);
    state.arenaDraftStrip = strip;
    if (typeof syncSlotStrip === "function") syncSlotStrip();
    return strip;
  } finally {
    state._arenaDraftScanning = false;
  }
}

module.exports = {
  DRAFT_NAME_REGIONS,
  parseArenaLogDraft,
  readArenaLogDraft,
  captureDraftCardNames,
  toggleArenaDraftScan,
};
