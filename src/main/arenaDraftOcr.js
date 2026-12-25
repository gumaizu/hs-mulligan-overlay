"use strict";

// 地下竞技场选牌 3 选 1 轻量截屏 + Windows 原生中文 OCR（零额外 npm 依赖）。
const { execFile } = require("child_process");
const { buildArenaDraftStrip } = require("../core/arenaDraftAdvisor");

// 炉石 16:9 竞技场选牌界面 3 张候选牌中文名横条区域（相对主屏比例，右侧约 22% 为已选卡组栏）。
const DRAFT_NAME_REGIONS = [
  { x: 0.145, y: 0.435, w: 0.18, h: 0.095 },
  { x: 0.345, y: 0.435, w: 0.18, h: 0.095 },
  { x: 0.545, y: 0.435, w: 0.18, h: 0.095 },
];

function buildPowerShellOcrScript(bounds) {
  const bx = Math.round(Number(bounds?.x) || 0);
  const by = Math.round(Number(bounds?.y) || 0);
  const bw = Math.round(Number(bounds?.width) || 1920);
  const bh = Math.round(Number(bounds?.height) || 1080);
  const rects = DRAFT_NAME_REGIONS.map(
    (r) =>
      `@(${Math.round(bx + bw * r.x)},${Math.round(by + bh * r.y)},${Math.round(bw * r.w)},${Math.round(bh * r.h)})`
  ).join(",");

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
    `$rects=@(${rects})`,
    "$out=@()",
    "foreach($r in $rects){",
    "  $tmp=[System.IO.Path]::Combine([System.IO.Path]::GetTempPath(),'hs-arena-'+[guid]::NewGuid().ToString('N')+'.png')",
    "  try{",
    "    $bmp=New-Object System.Drawing.Bitmap($r[2],$r[3])",
    "    $g=[System.Drawing.Graphics]::FromImage($bmp)",
    "    $g.CopyFromScreen($r[0],$r[1],0,0,$bmp.Size)",
    "    $g.Dispose()",
    "    $big=New-Object System.Drawing.Bitmap(($r[2]*2),($r[3]*2))",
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
    "    $out+=($res.Text -replace '\\s+','')",
    "  }catch{$out+=''}finally{if(Test-Path $tmp){Remove-Item $tmp -Force -ErrorAction SilentlyContinue}}",
    "}",
    "$out | ConvertTo-Json -Compress",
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

/** Alt+R 热键切换：已显示则收起；未显示则截屏识别 3 张牌并贴出评分条。 */
async function toggleArenaDraftScan({ state, screen, syncSlotStrip, runOcr = captureDraftCardNames }) {
  if (!state) return null;
  if (state.arenaDraftStrip) {
    state.arenaDraftStrip = null;
    if (typeof syncSlotStrip === "function") syncSlotStrip();
    return null;
  }
  if (state._arenaDraftScanning) return null;
  state._arenaDraftScanning = true;
  try {
    const bounds =
      screen && typeof screen.getPrimaryDisplay === "function"
        ? screen.getPrimaryDisplay().bounds
        : { x: 0, y: 0, width: 1920, height: 1080 };
    const texts = await runOcr(bounds);
    const strip = buildArenaDraftStrip(texts);
    state.arenaDraftStrip = strip;
    if (typeof syncSlotStrip === "function") syncSlotStrip();
    return strip;
  } finally {
    state._arenaDraftScanning = false;
  }
}

module.exports = {
  DRAFT_NAME_REGIONS,
  captureDraftCardNames,
  toggleArenaDraftScan,
};
