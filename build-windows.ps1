param([switch]$SkipInstall, [switch]$VersionedOutput)
$ErrorActionPreference = 'Stop'
$projectRoot = $PSScriptRoot
$desktopRoot = Join-Path $projectRoot 'desktop'
$package = Get-Content -Raw -LiteralPath (Join-Path $desktopRoot 'package.json') | ConvertFrom-Json
$outputRoot = Join-Path $projectRoot 'dist'
if ($VersionedOutput) {
    # Accept the project's release and prerelease versions as one safe directory name.
    $versionPattern = '\A(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}(?:-(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*)?\z'
    if ($package.version -isnot [string] -or $package.version -cnotmatch $versionPattern) {
        throw 'Invalid desktop package version for versioned output.'
    }
    $outputRoot = Join-Path $outputRoot ('v' + $package.version)
}
$nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCommand) { throw 'Node.js 24 is required to build. The finished EXE includes its runtime and does not require Node.js.' }
$nodePath = $nodeCommand.Source
$nodeVersion = & $nodePath --version
if ([int]($nodeVersion.TrimStart('v').Split('.')[0]) -lt 22) { throw 'Electron build dependencies require Node.js 22.12+; Node.js 24 is recommended.' }
$pnpmCommand = Get-Command pnpm.cmd -ErrorAction SilentlyContinue
$pnpmCli = $env:LAN_AUDIO_PNPM_CLI
if (-not $pnpmCli -and -not $pnpmCommand) {
    $bundled = 'C:\Program Files\WindowsApps\OpenAI.CodexPrimaryRuntime.v26-1205-35-0_26.1205.35.0_x64__3k8sg7r9htsxt\dependencies\node\node_modules\pnpm\bin\pnpm.cjs'
    if (Test-Path -LiteralPath $bundled) { $pnpmCli = $bundled }
}
if (-not $pnpmCli -and -not $pnpmCommand) { throw 'pnpm 11.25.0 is required for builds. Configure it with pnpm/action-setup in CI or set LAN_AUDIO_PNPM_CLI to its pnpm.cjs path.' }
if ($pnpmCli) {
    # electron-builder invokes pnpm itself when collecting production modules.
    # Supply a local shim rather than installing a global package manager.
    $shimDirectory = Join-Path $projectRoot '.tools\windows-build-bin'
    New-Item -ItemType Directory -Path $shimDirectory -Force | Out-Null
    $shim = '@echo off' + [Environment]::NewLine + '"' + $nodePath + '" "' + $pnpmCli + '" %*' + [Environment]::NewLine
    [System.IO.File]::WriteAllText((Join-Path $shimDirectory 'pnpm.cmd'),$shim,[System.Text.UTF8Encoding]::new($false))
    $env:PATH = $shimDirectory + [System.IO.Path]::PathSeparator + $env:PATH
}
function Invoke-Pnpm {
    param([string[]]$PnpmArguments)
    if ($pnpmCli) { & $nodePath $pnpmCli @PnpmArguments } else { & $pnpmCommand.Source @PnpmArguments }
    if ($LASTEXITCODE -ne 0) { throw ('pnpm failed with exit code ' + $LASTEXITCODE) }
}
$env:ELECTRON_CACHE = Join-Path $projectRoot '.tools\electron-cache'
$env:ELECTRON_BUILDER_CACHE = Join-Path $projectRoot '.tools\electron-builder-cache'
$env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
$electronVersion = '45.6.1'
$electronDist = Join-Path $projectRoot '.tools\electron-dist'
New-Item -ItemType Directory -Path $electronDist -Force | Out-Null
$electronZipName = 'electron-v' + $electronVersion + '-win32-x64.zip'
$electronZip = Join-Path $electronDist $electronZipName
$sumsFile = Join-Path $electronDist 'SHASUMS256.txt'
if (-not (Test-Path -LiteralPath $sumsFile)) {
    & curl.exe --fail --location --retry 2 --max-time 180 --output $sumsFile ('https://github.com/electron/electron/releases/download/v' + $electronVersion + '/SHASUMS256.txt')
    if ($LASTEXITCODE -ne 0) { throw 'Could not download official Electron checksums.' }
}
if (-not (Test-Path -LiteralPath $electronZip)) {
    & curl.exe --fail --location --retry 2 --max-time 300 --output $electronZip ('https://github.com/electron/electron/releases/download/v' + $electronVersion + '/' + $electronZipName)
    if ($LASTEXITCODE -ne 0) { throw 'Could not download the official Electron runtime.' }
}
$checksumLine = Get-Content -LiteralPath $sumsFile | Where-Object { $_ -match ('\s+\*?' + [regex]::Escape($electronZipName) + '$') } | Select-Object -First 1
if (-not $checksumLine) { throw 'Official Electron checksum entry was not found.' }
$expectedElectronSha = ($checksumLine -split '\s+')[0].ToLowerInvariant()
$actualElectronSha = (Get-FileHash -LiteralPath $electronZip -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actualElectronSha -ne $expectedElectronSha) { throw 'Electron runtime SHA256 mismatch. Remove the cached ZIP and rebuild.' }
$appRoot = Join-Path $desktopRoot 'app'
$apkSource = Join-Path $projectRoot 'dist\lan-audio-debug.apk'
if (-not (Test-Path -LiteralPath $apkSource)) { throw 'Build Android first: dist/lan-audio-debug.apk is bundled for phone installation.' }
New-Item -ItemType Directory -Path (Join-Path $appRoot 'dist') -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $projectRoot 'server.mjs') -Destination (Join-Path $appRoot 'server.mjs') -Force
Copy-Item -LiteralPath (Join-Path $projectRoot 'phone-stream.mjs') -Destination (Join-Path $appRoot 'phone-stream.mjs') -Force
Copy-Item -LiteralPath (Join-Path $projectRoot 'web') -Destination $appRoot -Recurse -Force
Copy-Item -LiteralPath $apkSource -Destination (Join-Path $appRoot 'dist\lan-audio-debug.apk') -Force
Push-Location -LiteralPath $desktopRoot
try {
    if (-not $SkipInstall) { Invoke-Pnpm -PnpmArguments @('install','--frozen-lockfile','--ignore-scripts','--node-linker=hoisted','--store-dir','.tools/pnpm-store') }
    & $nodePath (Join-Path $desktopRoot 'node_modules\electron-builder\out\cli\cli.js') --win portable --x64 --publish never ('--config.electronDist=' + $electronZip)
    if ($LASTEXITCODE -ne 0) { throw ('Windows packaging failed with exit code ' + $LASTEXITCODE) }
} finally { Pop-Location }
$exeName = 'lan-audio-windows-x64.exe'
$builtExe = Join-Path $projectRoot ('dist\windows-build\' + $exeName)
if (-not (Test-Path -LiteralPath $builtExe)) { throw 'Packaging finished without the expected Windows EXE.' }
if ($VersionedOutput) {
    New-Item -ItemType Directory -Path $outputRoot -Force | Out-Null
    # Use the exact APK staged for electron-builder, even if Android was rebuilt meanwhile.
    $apkSource = Join-Path $appRoot 'dist\lan-audio-debug.apk'
    Copy-Item -LiteralPath $apkSource -Destination (Join-Path $outputRoot 'lan-audio-debug.apk') -Force
}
$finalExe = Join-Path $outputRoot $exeName
Copy-Item -LiteralPath $builtExe -Destination $finalExe -Force
$sha256 = (Get-FileHash -LiteralPath $finalExe -Algorithm SHA256).Hash.ToLowerInvariant()
[System.IO.File]::WriteAllText(($finalExe + '.sha256'),($sha256 + '  ' + $exeName + [Environment]::NewLine),[System.Text.UTF8Encoding]::new($false))
$metadata = [ordered]@{ name='LAN Audio'; version=$package.version; platform='win32'; architecture='x64'; artifact=$exeName; sizeBytes=(Get-Item -LiteralPath $finalExe).Length; sha256=$sha256; electron=$package.devDependencies.electron; electronRuntimeSha256=$actualElectronSha; electronBuilder=$package.devDependencies.'electron-builder'; signed=$false; builtAtUtc=[DateTime]::UtcNow.ToString('o'); bundledApkSha256=(Get-FileHash -LiteralPath $apkSource -Algorithm SHA256).Hash.ToLowerInvariant(); sourceCommit=$env:GITHUB_SHA }
$json = $metadata | ConvertTo-Json -Depth 4
[System.IO.File]::WriteAllText((Join-Path $outputRoot 'windows-build-metadata.json'),$json,[System.Text.UTF8Encoding]::new($false))
Write-Host ('Built standalone portable Windows app: ' + $finalExe) -ForegroundColor Green
Write-Host ('SHA256: ' + $sha256)
Write-Host 'This build is unsigned. Windows may show an unknown-publisher warning.'
