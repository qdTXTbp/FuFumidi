param([switch]$Recover, [int]$ParentPid = 0)

$ErrorActionPreference = 'Stop'
$state = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'transaction.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$backup = Join-Path $PSScriptRoot 'backup'
$stage = Join-Path $PSScriptRoot 'stage'
$resultPath = Join-Path $state.root '.fufumidi-update-result.json'
$mainExe = Join-Path $state.root 'FuFumidi.exe'
$changed = [System.Collections.Generic.List[string]]::new()
$newProcess = $null
$old = $null

function Write-Result([string]$phase, [string]$detail = '') {
    $payload = @{ phase = $phase; detail = $detail; version = $state.version; dataRoot = $state.dataRoot; work = $PSScriptRoot; runnerPid = $PID }
    $temp = "$resultPath.$($state.token).tmp"
    $payload | ConvertTo-Json -Compress | Set-Content -LiteralPath $temp -Encoding UTF8
    if ([IO.File]::Exists($resultPath)) { [IO.File]::Replace($temp, $resultPath, [NullString]::Value) }
    else { [IO.File]::Move($temp, $resultPath) }
}

function Put-File([string]$source, [string]$destination) {
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($destination)) | Out-Null
    if ([IO.File]::Exists($destination)) { [IO.File]::Replace($source, $destination, [NullString]::Value) }
    else { [IO.File]::Move($source, $destination) }
}

function Restore-ProgramFiles([string[]]$files) {
    for ($i = $files.Count - 1; $i -ge 0; $i--) {
        $file = $files[$i]
        $saved = Join-Path $backup $file
        $target = Join-Path $state.root $file
        if ([IO.File]::Exists($saved)) {
            $restore = "$saved.restore"
            [IO.File]::Copy($saved, $restore, $true)
            Put-File $restore $target
        } elseif ([IO.File]::Exists($target)) { [IO.File]::Delete($target) }
    }
}

if ($Recover) {
    try {
        $parent = if ($ParentPid) { Get-Process -Id $ParentPid -ErrorAction SilentlyContinue } else { $null }
        if ($parent -and -not $parent.WaitForExit(45000)) { throw "Current application did not exit." }
        $journal = Join-Path $PSScriptRoot 'applied.log'
        $files = @()
        if ([IO.File]::Exists($journal)) {
            $files = @(Get-Content -LiteralPath $journal -Encoding UTF8 | Where-Object {
                $state.files -contains $_ -and -not [IO.File]::Exists((Join-Path $stage $_))
            })
        }
        Restore-ProgramFiles $files
        Write-Result 'rolledBack' 'Update was interrupted.'
        Start-Process -FilePath $mainExe -WorkingDirectory $state.root -WindowStyle Hidden
        exit 0
    } catch {
        Write-Result 'rollbackFailed' $_.Exception.Message
        exit 1
    }
}

try {
    Write-Result 'waiting'
    [IO.File]::WriteAllText((Join-Path $PSScriptRoot 'started'), $state.token)
    $old = Get-Process -Id $state.pid -ErrorAction SilentlyContinue
    if ($old -and -not $old.WaitForExit(45000)) { throw 'Current application did not exit.' }
    Write-Result 'replacing'
    foreach ($file in $state.files) {
        $target = Join-Path $state.root $file
        if ([IO.File]::Exists($target)) {
            $saved = Join-Path $backup $file
            [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($saved)) | Out-Null
            [IO.File]::Copy($target, $saved)
        }
    }
    foreach ($file in $state.files) {
        [IO.File]::AppendAllText((Join-Path $PSScriptRoot "applied.log"), $file + [Environment]::NewLine)
        Put-File (Join-Path $stage $file) (Join-Path $state.root $file)
        $changed.Add($file)
    }
    Write-Result 'verifying'
    $env:FUFUMIDI_UPDATE_WORK = $PSScriptRoot
    $env:FUFUMIDI_UPDATE_TOKEN = $state.token
    $newProcess = Start-Process -FilePath $mainExe -WorkingDirectory $state.root -WindowStyle Hidden -PassThru
    Remove-Item Env:\FUFUMIDI_UPDATE_WORK, Env:\FUFUMIDI_UPDATE_TOKEN
    $ready = Join-Path $PSScriptRoot 'ready'
    $deadline = [DateTime]::UtcNow.AddSeconds(90)
    while ([DateTime]::UtcNow -lt $deadline -and -not $newProcess.HasExited) {
        if ([IO.File]::Exists($ready) -and [IO.File]::ReadAllText($ready) -eq $state.token) {
            Write-Result 'complete'
            Remove-Item -LiteralPath $backup, $stage -Recurse -Force -ErrorAction SilentlyContinue
            exit 0
        }
        Start-Sleep -Milliseconds 250
    }
    throw 'Updated application did not confirm startup.'
} catch {
    $detail = $_.Exception.Message
    try {
        if ($newProcess -and -not $newProcess.HasExited) {
            Stop-Process -Id $newProcess.Id -Force
            $newProcess.WaitForExit(15000) | Out-Null
        }
        Restore-ProgramFiles ($changed.ToArray())
        Write-Result 'rolledBack' $detail
        if (-not $old -or $old.HasExited) { Start-Process -FilePath $mainExe -WorkingDirectory $state.root -WindowStyle Hidden }
    } catch {
        Write-Result 'rollbackFailed' ($detail + ' / ' + $_.Exception.Message)
    }
    exit 1
}
