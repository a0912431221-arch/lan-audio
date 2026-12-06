$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$tools = Join-Path $projectRoot '.tools'
$destination = Join-Path $tools 'android-sdk/build-tools/35.0.0'
if (Test-Path -LiteralPath (Join-Path $destination 'apksigner.bat')) { exit 0 }
New-Item -ItemType Directory -Path $tools -Force | Out-Null
$archive = Join-Path $tools 'release-buildtools35.zip'
& curl.exe -L --fail --retry 3 -sS --connect-timeout 15 --max-time 600 https://dl.google.com/android/repository/build-tools_r35_windows.zip -o $archive
if ($LASTEXITCODE -ne 0) { throw 'Cannot download the official APK verifier tools' }
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA1).Hash -ne 'af059bb67cf7786f45ee0db85e2d24985df1b4b6') { throw 'Official build-tools checksum mismatch' }
$extract = Join-Path $tools 'release-verifier-extract'
Expand-Archive -LiteralPath $archive -DestinationPath $extract -Force
$folder = Get-ChildItem -LiteralPath $extract -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'apksigner.bat') } | Select-Object -First 1
if (-not $folder) { throw 'Unexpected official build-tools layout' }
New-Item -ItemType Directory -Path $destination -Force | Out-Null
Get-ChildItem -LiteralPath $folder.FullName -Force | Copy-Item -Destination $destination -Recurse -Force
Write-Host 'Official APK verification tools ready; no Android signing key was generated.'
