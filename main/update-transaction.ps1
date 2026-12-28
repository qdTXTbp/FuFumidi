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

# The helper is detached from Electron. Preserve only the profile that owns
# this library, never the original command line (debug ports, open files, etc.).
# Older transactions with no library keep the default startup behaviour.
function Get-ProfileOptions([string]$database) {
    if (-not $database) { throw 'Missing update library path' }
    if ($database -notmatch '^(?:[a-z]:\\|\\\\[^\\]+\\[^\\]+\\)' -or $database -match '["\x00-\x1f]') {
        throw 'Invalid update library path'
    }
    $folder = [IO.Path]::GetDirectoryName($database)
    if ([IO.Path]::GetFileName($folder) -ne 'fufumidi' -or
        [IO.Path]::GetFileName($database) -notin @('fufumidi.sqlite', 'fufumidi-db.json')) {
        throw 'Unexpected update library name'
    }
    $profileDir = [IO.Path]::GetDirectoryName($folder)
    if (-not $profileDir) { throw 'Missing update profile' }
    # PowerShell joins ArgumentList with spaces. Quote the entire switch
    # and avoid a trailing backslash escaping the closing quote at a drive root.
    if ($profileDir.EndsWith('\')) { $profileDir += '.' }
    return @{ ArgumentList = ('"--user-data-dir=' + $profileDir + '"') }
}
$profileOptions = @{}
if ($state.customProfile -eq $true) { $profileOptions = Get-ProfileOptions $state.database }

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

function Restore-Library([bool]$replaced) {
    if (-not $state.database) { return }
    $marker = Join-Path $PSScriptRoot 'library.saved'
    if (-not [IO.File]::Exists($marker)) {
        if (-not $replaced) { return }
        # A successful Save-Library precedes every program move. A lost
        # marker must not leave a failed migration behind. The old process
        # independently wrote the digest after its final queued write.
        $marker = Join-Path $PSScriptRoot 'database.sha256'
    }
    $digest = [IO.File]::ReadAllText($marker)
    $saved = "$($state.database).$($state.token).backup"
    if ([IO.File]::Exists($state.database) -and (Get-UpdateDigest $state.database) -eq $digest) { return }
    if ((Get-UpdateDigest $saved) -ne $digest) {
        throw 'Cannot restore a damaged library backup.'
    }
    $restore = "$saved.restore"
    [IO.File]::Copy($saved, $restore, $true)
    if ([IO.File]::Exists($state.database)) {
        $failed = "$saved.failed"
        if ([IO.File]::Exists($failed)) { $failed += '.' + [Guid]::NewGuid().ToString('N') }
        [IO.File]::Replace($restore, $state.database, $failed)
    } else { [IO.File]::Move($restore, $state.database) }
}

# 7.0.0 did not record added.log. Only these names were absent in the
# verified 7.0.0 Windows x64 baseline. An unknown backup loss is not proof
# of a new file. Keep even these verified additions in the transaction.
function Test-LegacyAddition([string]$file) {
    if ($state.rollbackFormat -or $file -notin @(
        'resources/app.asar.unpacked/engine/basic_stream.py',
        'resources/app.asar.unpacked/engine/cover_segments.py',
        'resources/app.asar.unpacked/engine/gpu_extract.py',
        'resources/app.asar.unpacked/engine/rvc/audio_stream.py',
        'resources/app.asar.unpacked/engine/rvc/compat/configs/__init__.py',
        'resources/app.asar.unpacked/engine/rvc/compat/configs/config.py',
        'resources/app.asar.unpacked/engine/rvc/resources.py',
        'resources/app.asar.unpacked/engine/rvc/vendor/rvc/tools/cuda_graph.py',
        'resources/app.asar.unpacked/engine/singing/pcm.py',
        'resources/app.asar.unpacked/engine/singing/phoneme_timing.py'
    )) { return $false }
    if ($null -eq $script:baseline700) {
        $asar = Join-Path $backup 'resources/app.asar'
        $script:baseline700 = [IO.File]::Exists($asar) -and (Get-UpdateDigest $asar) -eq 'b6335e1ea588d081ca435e5cc6a5c650092d4d33ae0a991e691f4b52791d0b4c'
    }
    return $script:baseline700
}

function Restore-ProgramFiles([string[]]$files) {
    # A missing backup can mean corruption. Only delete paths explicitly
    # recorded as absent before replacement, never an unbacked-up old file.
    $addedLog = Join-Path $PSScriptRoot 'added.log'
    $added = @()
    if ([IO.File]::Exists($addedLog)) { $added = @(Get-Content -LiteralPath $addedLog -Encoding UTF8) }
    $receipts = $null
    if ($state.rollbackFormat -eq 2 -and $files.Count) {
        $receipts = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'program.saved') -Raw -Encoding UTF8 | ConvertFrom-Json
    }
    $quarantine = Join-Path $PSScriptRoot 'recovered-additions'
    foreach ($file in $files) {
        $saved = Join-Path $backup $file
        $target = Join-Path $state.root $file
        if ([IO.File]::Exists($saved)) {
            $oldDigest = Get-UpdateDigest $saved
            if ($state.rollbackFormat -eq 2 -and $oldDigest -ne $receipts.$file) {
                throw ('Damaged program backup: ' + $file)
            }
            # Missing stage and journal can also mean external cleanup. Do
            # not overwrite a local edit made after the interrupted update.
            if ($Recover -and [IO.File]::Exists($target)) {
                $now = Get-UpdateDigest $target
                if ($now -ne $oldDigest -and $now -ne $state.hashes.$file) {
                    throw ('Program file changed after interruption: ' + $file)
                }
            }
        } else {
            if ($added -notcontains $file -and -not (Test-LegacyAddition $file)) {
                throw ('Cannot restore missing program backup: ' + $file)
            }
            if ($state.rollbackFormat -eq 2 -and $receipts.$file -ne 'added') {
                throw ('Missing program backup receipt: ' + $file)
            }
            if ([IO.File]::Exists($target) -and (Get-UpdateDigest $target) -ne $state.hashes.$file) {
                throw ('Added file changed during update: ' + $file)
            }
        }
    }
    for ($i = $files.Count - 1; $i -ge 0; $i--) {
        $file = $files[$i]
        $saved = Join-Path $backup $file
        $target = Join-Path $state.root $file
        if ([IO.File]::Exists($saved)) {
            $restore = "$saved.restore"
            [IO.File]::Copy($saved, $restore, $true)
            Put-File $restore $target
        } elseif ([IO.File]::Exists($target)) {
            $retained = Join-Path $quarantine $file
            [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($retained)) | Out-Null
            [IO.File]::Move($target, $retained)
        }
    }
}

if ($Recover) {
    try {
        $parent = if ($ParentPid) { Get-Process -Id $ParentPid -ErrorAction SilentlyContinue } else { $null }
        if ($parent -and -not $parent.WaitForExit(45000)) { throw "Current application did not exit." }
        # Each replacement consumes its stage file via atomic Move/Replace.
        # A crash can truncate applied.log; consult the complete transaction
        # rather than falsely reporting success for a partially restored app.
        $files = @($state.files | Where-Object { -not [IO.File]::Exists((Join-Path $stage $_)) })
        # Program and library backups are independent. A missing program
        # backup must not strand the library in a failed migration.
        try { Restore-ProgramFiles $files }
        finally { Restore-Library ($files.Count -gt 0) }
        Write-Result 'rolledBack' 'Update was interrupted.'
        Start-Process -FilePath $mainExe -WorkingDirectory $state.root -WindowStyle Hidden @profileOptions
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
    $receipts = @{}
    foreach ($file in $state.files) {
        $target = Join-Path $state.root $file
        if ([IO.File]::Exists($target)) {
            $saved = Join-Path $backup $file
            [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($saved)) | Out-Null
            [IO.File]::Copy($target, $saved)
            if ($state.rollbackFormat -eq 2) { $receipts[$file] = Get-UpdateDigest $saved }
        } else {
            $receipts[$file] = 'added'
            [IO.File]::AppendAllText((Join-Path $PSScriptRoot 'added.log'), $file + [Environment]::NewLine)
        }
    }
    if ($state.rollbackFormat -eq 2) {
        $receipts | ConvertTo-Json -Compress | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'program.saved') -Encoding UTF8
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
    try {
        $newProcess = Start-Process -FilePath $mainExe -WorkingDirectory $state.root -WindowStyle Hidden @profileOptions -PassThru
    } finally {
        # The restored application must never inherit verification mode.
        Remove-Item Env:\FUFUMIDI_UPDATE_WORK, Env:\FUFUMIDI_UPDATE_TOKEN -ErrorAction SilentlyContinue
    }
    $ready = Join-Path $PSScriptRoot 'ready'
    $deadline = [DateTime]::UtcNow.AddSeconds(90)
    while ([DateTime]::UtcNow -lt $deadline -and -not $newProcess.HasExited) {
        # The app creates ready exclusively before writing the token. A
        # Windows sharing violation in that interval must not trigger rollback.
        $confirmed = $false
        if ([IO.File]::Exists($ready)) {
            try { $confirmed = [IO.File]::ReadAllText($ready) -ceq $state.token }
            catch [IO.IOException] { $confirmed = $false }
        }
        if ($confirmed) {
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
            if (-not $newProcess.WaitForExit(15000)) { throw "Updated application did not exit." }
        }
        try { Restore-ProgramFiles ($changed.ToArray()) }
        finally { Restore-Library ($changed.Count -gt 0) }
        Write-Result 'rolledBack' $detail
        if (-not $old -or $old.HasExited) { Start-Process -FilePath $mainExe -WorkingDirectory $state.root -WindowStyle Hidden @profileOptions }
    } catch {
        Write-Result 'rollbackFailed' ($detail + ' / ' + $_.Exception.Message)
    }
    exit 1
}
