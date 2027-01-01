# ============================================================
# kachina updater / offline package build script (BetterGI style)
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts/build-kachina.ps1 -Version 3.2.0
# Optional:
#   -OldDirs "D:\old\v3.1.0, D:\old\v3.1.1"  old version dirs (comma separated, for diff patches)
#   -KeepStaging  keep intermediate dirs (debug)
# Outputs:
#   release/update/FuFumidi.update.exe      updater (embedded in portable build)
#   release/update/FuFumidi.Install.<ver>.exe   offline package (upload to GitHub Releases)
# ============================================================
param(
  [Parameter(Mandatory=$true)][string]$Version,
  [string]$OldDirs = "",
  [switch]$KeepStaging
)

# ★ 不能用 'Stop'：kachina-builder / robocopy 的 stderr 输出经重定向会变成
#   NativeCommandError 被当成终止性错误冤杀构建；失败由各步显式的
#   `$LASTEXITCODE -ne 0 → throw` 把关。
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
& node -e "require(process.argv[1]).checkOutput(process.argv[2], process.argv[3])" (Join-Path $PSScriptRoot 'release-updates.cjs') $root $Version
if ($LASTEXITCODE -ne 0) { throw 'Unsafe release output or invalid version' }
$builder = Join-Path $root 'tools\kachina-builder.exe'
$config = Join-Path $root 'Build\kachina.config.json'
$winUnpacked = Join-Path $root 'release\win-unpacked'

if (!(Test-Path $builder)) { throw "kachina-builder.exe not found: $builder" }
if (!(Test-Path $config)) { throw "kachina.config.json not found: $config" }
if (!(Test-Path $winUnpacked)) { throw "win-unpacked not found: $winUnpacked (run electron-builder --win dir first)" }

$staging = Join-Path $root "release\update\staging-$Version"
$metaOut = Join-Path $root "release\update\hashed-$Version"
$outDir  = Join-Path $root 'release\update'
$leftImg = Join-Path $root 'Build\updater-left.webp'   # 更新器左侧品牌图

# Retain any earlier failed run for diagnosis. Never merge with or remove
# its staging tree. Only this invocation's verified directories may be cleaned.
New-Item -ItemType Directory -Force -Path $outDir -ErrorAction Stop | Out-Null
if ((Test-Path -LiteralPath $staging) -or (Test-Path -LiteralPath $metaOut)) {
  $runId = [guid]::NewGuid().ToString('N').Substring(0, 10)
  $staging += '-' + $runId
  $metaOut += '-' + $runId
}
New-Item -ItemType Directory -Path $staging -ErrorAction Stop | Out-Null
if (Test-Path -LiteralPath $metaOut) { throw 'Kachina hash directory already occupied' }
if ($KeepStaging) { Write-Host "Keeping $staging and $metaOut" }

Write-Host "[1/4] Copying app body to staging (excluding python/models/wallpapers) ..."
robocopy $winUnpacked $staging /E /NFL /NDL /NJH /NJS /NP `
  /XD "$winUnpacked\resources\python" `
     "$winUnpacked\resources\models" `
     "$winUnpacked\resources\wallpapers" `
     "$winUnpacked\resources\wallpaper-thumbs" | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy failed, code $LASTEXITCODE" }
& node (Join-Path $PSScriptRoot 'update-offline.cjs') $winUnpacked $staging $Version
if ($LASTEXITCODE -ne 0) { throw 'Offline update staging failed' }

Write-Host "[2/4] Generating updater FuFumidi.update.exe ..."
$packArgs = @('pack', '-c', $config, '-o', (Join-Path $staging 'FuFumidi.update.exe'), '--icon', (Join-Path $root 'build\icon.ico'))
if (Test-Path $leftImg) { $packArgs += '-t'; $packArgs += $leftImg }
& $builder @packArgs
if ($LASTEXITCODE -ne 0) { throw "pack updater failed" }

Copy-Item (Join-Path $staging 'FuFumidi.update.exe') (Join-Path $winUnpacked 'FuFumidi.update.exe') -Force
# electron-builder 的 extraFiles 从 release/update/FuFumidi.update.exe 取更新器装进 NSIS 包，
# 这里必须同步一份 —— 否则安装包里嵌的是上一次留下的旧更新器，kachina.config.json 的改动
# （如新增镜像源）在正式包里不会生效。
Copy-Item (Join-Path $staging 'FuFumidi.update.exe') (Join-Path $outDir 'FuFumidi.update.exe') -Force

Write-Host "[3/4] gen: scanning files, generating metadata + hashes + diff patches ..."
$diffArgs = @()
if ($OldDirs) {
  foreach ($d in ($OldDirs -split ',')) {
    $d = $d.Trim()
    if ($d -and (Test-Path $d)) { $diffArgs += "--diff-vers"; $diffArgs += $d }
  }
}
& $builder gen -j 4 -i $staging -m (Join-Path $outDir "metadata-$Version.json") `
  -o $metaOut -r qdTXTbp/FuFumidi -t $Version `
  @diffArgs `
  -u (Join-Path $staging 'FuFumidi.update.exe') -p 'FuFumidi.update.exe'
if ($LASTEXITCODE -ne 0) { throw "gen failed" }
# ★ gen 会把应用配置（appName / programFilesPath / INICONFIG 等）**嵌进** $staging\FuFumidi.update.exe。
#   不把它同步回 release/update/ 与 win-unpacked/，装出来/打进安装包里的就是 build-updater.js 用 `pack` 产出的
#   「无配置更新器」——它运行时把 install_path 认成 C:\Program Files\KachinaInstaller，
#   用户点更新会直接报「安装包损坏，请重新下载」（2026-10-17：5.2.0 → 5.2.2 实测踩过）。
#   注意：这一步之后必须**重新跑一次 electron-builder --win nsis**，否则 NSIS 安装包里内嵌的仍是旧更新器。
Copy-Item (Join-Path $staging 'FuFumidi.update.exe') (Join-Path $outDir 'FuFumidi.update.exe') -Force
Copy-Item (Join-Path $staging 'FuFumidi.update.exe') (Join-Path $winUnpacked 'FuFumidi.update.exe') -Force

Write-Host "[4/4] pack: generating offline package FuFumidi.Install.$Version.exe ..."
$offArgs = @('pack', '-c', $config, '-m', (Join-Path $outDir "metadata-$Version.json"), '-d', $metaOut, '-o', (Join-Path $outDir "FuFumidi.Install.$Version.exe"), '--icon', (Join-Path $root 'build\icon.ico'))
if (Test-Path $leftImg) { $offArgs += '-t'; $offArgs += $leftImg }
& $builder @offArgs
if ($LASTEXITCODE -ne 0) { throw "pack offline failed" }

if (-not $KeepStaging) {
  $outputRoot = [System.IO.Path]::GetFullPath($outDir)
  foreach ($tempDir in @($staging, $metaOut)) {
    $target = Get-Item -LiteralPath $tempDir -Force -ErrorAction Stop
    if (!$target.PSIsContainer -or $target.Parent.FullName -ne $outputRoot -or
        ($target.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -or
        $target.FullName -ne [System.IO.Path]::GetFullPath($tempDir)) {
      throw "Unexpected staging location $tempDir"
    }
    Remove-Item -LiteralPath $target.FullName -Recurse -Force -ErrorAction Stop
  }
}

$install = Join-Path $outDir "FuFumidi.Install.$Version.exe"
$updater = Join-Path $winUnpacked 'FuFumidi.update.exe'
Write-Host ""
Write-Host "Done:"
Write-Host ("  offline: {0} ({1:N1} MB)" -f $install, ((Get-Item $install).Length/1MB))
Write-Host ("  updater: {0} ({1:N1} MB)" -f $updater, ((Get-Item $updater).Length/1MB))
Write-Host ""
Write-Host "Next: upload offline package to GitHub Releases (v$Version). Updater is embedded in portable build."
