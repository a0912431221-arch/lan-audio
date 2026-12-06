param([string]$Executable = (Join-Path $PSScriptRoot '..\dist\lan-audio-windows-x64.exe'))
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$runId = [Guid]::NewGuid().ToString('N')
$smokeDirectory = Join-Path $projectRoot ('.tools\windows-smoke-' + $runId)
New-Item -ItemType Directory -Path $smokeDirectory -Force | Out-Null
$env:LAN_AUDIO_DATA_DIR = Join-Path $smokeDirectory 'profile'
$env:LAN_AUDIO_SMOKE_REPORT = Join-Path $smokeDirectory 'report.json'
$process = $null
$secondProcess = $null
try {
    if (-not (Test-Path -LiteralPath $Executable -PathType Leaf)) { throw 'Build the portable Windows EXE before smoke testing.' }
    $process = Start-Process -FilePath (Resolve-Path -LiteralPath $Executable).Path -ArgumentList '--smoke-test' -WindowStyle Hidden -PassThru
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    $report = $null
    while ([DateTime]::UtcNow -lt $deadline) {
        if (Test-Path -LiteralPath $env:LAN_AUDIO_SMOKE_REPORT) {
            try { $report = Get-Content -Raw -LiteralPath $env:LAN_AUDIO_SMOKE_REPORT | ConvertFrom-Json } catch { $report = $null }
            if ($report.error) { throw ('Application startup failed: ' + $report.error) }
            if ($report.loaded) { break }
        }
        $process.Refresh()
        if ($process.HasExited) { throw ('Application exited before loading its embedded window: ' + $process.ExitCode) }
        Start-Sleep -Milliseconds 250
    }
    if (-not $report.loaded -or -not $report.packaged) { throw 'No successful packaged-window load report was produced.' }
    if ($report.security.nodeIntegration -or -not $report.security.contextIsolation -or -not $report.security.sandbox -or -not $report.security.webSecurity) { throw 'Packaged renderer security preferences are incorrect.' }
    $infoResponse = Invoke-WebRequest -Uri ($report.origin + '/api/connection-info') -UseBasicParsing -TimeoutSec 5
    if ($infoResponse.StatusCode -ne 200) { throw 'Packaged relay connection info did not respond.' }
    $info = $infoResponse.Content | ConvertFrom-Json
    if ($info.port -ne ([Uri]$report.origin).Port) { throw 'Packaged relay reported the wrong port.' }
    $apkPath = Join-Path $smokeDirectory 'bundled.apk'
    Invoke-WebRequest -Uri ($report.origin + '/download/android') -UseBasicParsing -TimeoutSec 10 -OutFile $apkPath
    $sourceApk = Join-Path $projectRoot 'dist\lan-audio-debug.apk'
    if ((Get-FileHash -LiteralPath $apkPath -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $sourceApk -Algorithm SHA256).Hash) { throw 'Bundled APK bytes differ from the supplied Android artifact.' }
    # Check the application lock without timing a second full SFX extraction.
    $unpackedExe = Join-Path $projectRoot 'dist\windows-build\win-unpacked\LanAudio.exe'
    if (Test-Path -LiteralPath $unpackedExe) {
        $secondProcess = Start-Process -FilePath $unpackedExe -ArgumentList '--smoke-test' -WindowStyle Hidden -PassThru
        if (-not $secondProcess.WaitForExit(5000) -or $secondProcess.ExitCode -ne 0) { throw 'Second instance did not hand over to the existing app.' }
        $process.Refresh()
        if ($process.HasExited) { throw 'The primary app stopped during single-instance verification.' }
    }
    if (-not $process.WaitForExit(25000)) { throw 'Packaged app did not close within the smoke-test deadline.' }
    $report = Get-Content -Raw -LiteralPath $env:LAN_AUDIO_SMOKE_REPORT | ConvertFrom-Json
    if (-not $report.closed -or $report.rendererError -or $process.ExitCode -ne 0) { throw 'Packaged app failed graceful shutdown.' }
    $stopped = $false
    try { Invoke-WebRequest -Uri ($report.origin + '/') -UseBasicParsing -TimeoutSec 2 | Out-Null } catch { $stopped = $true }
    if (-not $stopped) { throw 'Relay HTTP port remained active after app exit.' }
    Write-Host 'Packaged window load, renderer isolation, HTTP relay, bundled APK, single instance and clean shutdown: PASS' -ForegroundColor Green
} finally {
    if ($secondProcess -and -not $secondProcess.HasExited) { Stop-Process -Id $secondProcess.Id -Force }
    if ($process -and -not $process.HasExited) {
        $process.CloseMainWindow() | Out-Null
        if (-not $process.WaitForExit(3000)) { Stop-Process -Id $process.Id -Force }
    }
}
