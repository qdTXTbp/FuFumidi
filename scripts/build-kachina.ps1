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
$themeUi = Join-Path $root 'Build\kachina-ui.html'   # 安装器/更新器界面（kachina-installer 源码构建：应用同款字体 + 透明底 logo）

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
if (Test-Path $themeUi) { $packArgs += '-t'; $packArgs += $themeUi }
& $builder @packArgs
if ($LASTEXITCODE -ne 0) { throw "pack updater failed" }

# 随包更新器副本（gzip）：主程序启动/更新前解压它并同步到安装根的 FuFumidi.update.exe。
# 必须在 gen 之前放进 staging，才会作为普通 hashed 文件进入每次更新；它是旧事务更新
# （≤7.9.1 升级路径不替换根部更新器）之后新版本自愈更新器的唯一来源。
$blobRel = 'resources\app.asar.unpacked\updater\FuFumidi.update.exe.gz'
$blobStage = Join-Path $staging $blobRel
& node (Join-Path $PSScriptRoot 'updater-blob.cjs') pack (Join-Path $staging 'FuFumidi.update.exe') $blobStage
if ($LASTEXITCODE -ne 0) { throw 'pack updater blob failed' }

Copy-Item (Join-Path $staging 'FuFumidi.update.exe') (Join-Path $winUnpacked 'FuFumidi.update.exe') -Force
# electron-builder 的 extraFiles 从 release/update/FuFumidi.update.exe 取更新器装进 NSIS 包，
# 这里必须同步一份 —— 否则安装包里嵌的是上一次留下的旧更新器，kachina.config.json 的改动
# （如新增镜像源）在正式包里不会生效。
Copy-Item (Join-Path $staging 'FuFumidi.update.exe') (Join-Path $outDir 'FuFumidi.update.exe') -Force

Write-Host "[3/4] gen: scanning files, generating metadata + hashes + diff patches ..."
# 差分基线：显式 -OldDirs（逗号分隔）优先；否则沿用发版脚本传入的 FUFUMIDI_UPDATE_BASES
# （格式 "7.9.0=D://baselines//7.9.0//win-unpacked"，分号分隔多个），使 kachina 的
# HDiff 文件级补丁与事务更新差分使用同一套基线。
$oldDirsInput = $OldDirs
if (-not $oldDirsInput -and $env:FUFUMIDI_UPDATE_BASES) {
  $oldDirsInput = (@($env:FUFUMIDI_UPDATE_BASES.Split(';') | ForEach-Object {
    $p = $_.Trim()
    if ($p) { $i = $p.IndexOf('='); if ($i -ge 0) { $p.Substring($i + 1) } }
  }) -join ',')
}
$diffArgs = @()
$oldStageDirs = @()
if ($oldDirsInput) {
  foreach ($d in ($oldDirsInput -split ',')) {
    $d = $d.Trim()
    if (-not $d -or -not (Test-Path -LiteralPath $d)) { continue }
    # 基线通常是完整的 win-unpacked（含 python/models/wallpapers）；而 staging 排除了这些目录。
    # 直接把它传给 gen -d 会把它们当成「新版已删除文件」写进 deletes，更新时误删运行时/模型。
    # 先做一份与 staging 同构的过滤副本，只让 gen 看到真正参与更新的程序文件。
    $oldStage = Join-Path $outDir ("old-stage-$Version-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Path $oldStage -ErrorAction Stop | Out-Null
    robocopy $d $oldStage /E /NFL /NDL /NJH /NJS /NP `
      /XD (Join-Path $d 'resources\python') `
          (Join-Path $d 'resources\models') `
          (Join-Path $d 'resources\wallpapers') `
          (Join-Path $d 'resources\wallpaper-thumbs') | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy old baseline failed, code $LASTEXITCODE" }
    $oldStageDirs += $oldStage
    $diffArgs += "--diff-vers"
    $diffArgs += $oldStage
  }
}
# 元数据 Ed25519 签名：发版环境（FUFUMIDI_UPDATE_KEY）必须签名，Kachina 客户端按
# verifyUpdateSignature 强制验签；本地无密钥的 UI 调试构建可不带（但不可用于发布）。
$signArgs = @()
if ($env:FUFUMIDI_UPDATE_KEY -and (Test-Path -LiteralPath $env:FUFUMIDI_UPDATE_KEY)) {
  $signArgs += '--sign-key'
  $signArgs += $env:FUFUMIDI_UPDATE_KEY
} else {
  Write-Warning 'FUFUMIDI_UPDATE_KEY not set: metadata will be UNSIGNED (not for release)'
}
& $builder gen -j 4 -i $staging -m (Join-Path $outDir "metadata-$Version.json") `
  -o $metaOut -r qdTXTbp/FuFumidi -t $Version `
  @diffArgs @signArgs `
  -u (Join-Path $staging 'FuFumidi.update.exe') -p 'FuFumidi.update.exe'
if ($LASTEXITCODE -ne 0) { throw "gen failed" }
# ★ gen 会把应用配置（appName / programFilesPath / INICONFIG 等）**嵌进** $staging\FuFumidi.update.exe。
#   不把它同步回 release/update/ 与 win-unpacked/，装出来/打进安装包里的就是 build-updater.js 用 `pack` 产出的
#   「无配置更新器」——它运行时把 install_path 认成 C:\Program Files\KachinaInstaller，
#   用户点更新会直接报「安装包损坏，请重新下载」（2026-10-17：5.2.0 → 5.2.2 实测踩过）。
#   注意：这一步之后必须**重新跑一次 electron-builder --win nsis**，否则 NSIS 安装包里内嵌的仍是旧更新器。
Copy-Item (Join-Path $staging 'FuFumidi.update.exe') (Join-Path $outDir 'FuFumidi.update.exe') -Force
Copy-Item (Join-Path $staging 'FuFumidi.update.exe') (Join-Path $winUnpacked 'FuFumidi.update.exe') -Force
# 随包更新器副本同步进 win-unpacked（NSIS 与旧事务更新包都从这里取文件）
$blobOut = Join-Path $winUnpacked $blobRel
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $blobOut) | Out-Null
Copy-Item $blobStage $blobOut -Force

Write-Host "[4/4] pack: generating offline package FuFumidi.Install.$Version.exe ..."
$offArgs = @('pack', '-c', $config, '-m', (Join-Path $outDir "metadata-$Version.json"), '-d', $metaOut, '-o', (Join-Path $outDir "FuFumidi.Install.$Version.exe"), '--icon', (Join-Path $root 'build\icon.ico'))
if (Test-Path $themeUi) { $offArgs += '-t'; $offArgs += $themeUi }
& $builder @offArgs
if ($LASTEXITCODE -ne 0) { throw "pack offline failed" }

if (-not $KeepStaging) {
  $outputRoot = [System.IO.Path]::GetFullPath($outDir)
  foreach ($tempDir in (@($staging, $metaOut) + $oldStageDirs)) {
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
