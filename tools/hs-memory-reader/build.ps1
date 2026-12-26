$ErrorActionPreference = 'Stop'
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) {
  throw "Missing 64-bit csc.exe at $csc"
}
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$out = Join-Path $dir 'hs-mem-reader.exe'
& $csc /nologo /platform:x64 /optimize+ /target:exe "/out:$out" `
  (Join-Path $dir 'ProcessMem.cs') `
  (Join-Path $dir 'MonoInspector.cs') `
  (Join-Path $dir 'ConstructedReader.cs') `
  (Join-Path $dir 'Program.cs')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Output "[build] OK: $out"
