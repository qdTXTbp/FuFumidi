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

function Get-UpdateDigest([string]$file) {
    $hash = [Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($file)
    try { return [BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-', '') }
    finally { $stream.Dispose(); $hash.Dispose() }
}

function Save-Library {
    if (-not $state.database) { return }
    $digest = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'database.sha256'))
    $saved = "$($state.database).$($state.token).backup"
    if ((Get-UpdateDigest $state.database) -ne $digest) {
        throw 'Library changed before backup.'
    }
    [IO.File]::Copy($state.database, $saved)
    if ((Get-UpdateDigest $saved) -ne $digest) {
        throw 'Library backup verification failed.'
    }
    [IO.File]::WriteAllText((Join-Path $PSScriptRoot 'library.saved'), $digest)
}

function Restore-Library {
    $marker = Join-Path $PSScriptRoot 'library.saved'
    if (-not $state.database -or -not [IO.File]::Exists($marker)) { return }
    $digest = [IO.File]::ReadAllText($marker)
    $saved = "$($state.database).$($state.token).backup"
    if ([IO.File]::Exists($state.database) -and (Get-UpdateDigest $state.database) -eq $digest) { return }
    if ((Get-UpdateDigest $saved) -ne $digest) {
        throw 'Cannot restore a damaged library backup.'
    }
    $restore = "$saved.restore"
    [IO.File]::Copy($saved, $restore, $true)
    if ([IO.File]::Exists($state.database)) {
        [IO.File]::Replace($restore, $state.database, "$saved.failed")
    } else { [IO.File]::Move($restore, $state.database) }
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
        Restore-Library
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
    Save-Library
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
    # Check both the replaced files and the unchanged differential base after
    # the old process has exited, before executing any new application code.
    foreach ($entry in $state.hashes.PSObject.Properties) {
        $file = Join-Path $state.root $entry.Name
        if ((Get-UpdateDigest $file) -ne $entry.Value) {
            throw ('Update destination checksum mismatch: ' + $entry.Name)
        }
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
            if ($state.database) {
                Remove-Item -LiteralPath "$($state.database).$($state.token).backup" -Force -ErrorAction SilentlyContinue
            }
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
        Restore-Library
        Write-Result 'rolledBack' $detail
        if (-not $old -or $old.HasExited) { Start-Process -FilePath $mainExe -WorkingDirectory $state.root -WindowStyle Hidden }
    } catch {
        Write-Result 'rollbackFailed' ($detail + ' / ' + $_.Exception.Message)
    }
    exit 1
}
