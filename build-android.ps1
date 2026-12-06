param([switch]$Lint)
$ErrorActionPreference = 'Stop'
$projectRoot = $PSScriptRoot
$toolsRoot = Join-Path $projectRoot '.tools'
New-Item -ItemType Directory -Path $toolsRoot -Force | Out-Null
function Get-VerifiedArchive([string]$Name, [string]$Url, [string]$Algorithm, [string]$Expected) {
    $archive = Join-Path $toolsRoot $Name
    if ((Test-Path -LiteralPath $archive) -and ((Get-FileHash -LiteralPath $archive -Algorithm $Algorithm).Hash -eq $Expected)) { return $archive }
    Write-Host ('Downloading official build tool: ' + $Name)
    & curl.exe -L --fail --retry 3 --retry-all-errors -sS --connect-timeout 15 --max-time 1800 $Url -o $archive
    if ($LASTEXITCODE -ne 0) { throw ('Download failed: ' + $Name) }
    if ((Get-FileHash -LiteralPath $archive -Algorithm $Algorithm).Hash -ne $Expected) { throw ('Checksum mismatch: ' + $Name) }
    return $archive
}
$jdk = Join-Path $toolsRoot 'jdk-17.0.17+10'
if (-not (Test-Path -LiteralPath (Join-Path $jdk 'bin\java.exe'))) {
    $archive = Get-VerifiedArchive 'jdk17.zip' 'https://aka.ms/download-jdk/microsoft-jdk-17.0.17-windows-x64.zip' 'SHA256' '7bf59e0bab043c1869303aff89ce9c76982561ec9a0d74ae868ac65468822466'
    Expand-Archive -LiteralPath $archive -DestinationPath $toolsRoot -Force
}
$gradle = Join-Path $toolsRoot 'gradle-8.9\bin\gradle.bat'
if (-not (Test-Path -LiteralPath $gradle)) {
    $archive = Get-VerifiedArchive 'gradle.zip' 'https://downloads.gradle.org/distributions/gradle-8.9-bin.zip' 'SHA256' 'd725d707bfabd4dfdc958c624003b3c80accc03f7037b5122c4b1d0ef15cecab'
    Expand-Archive -LiteralPath $archive -DestinationPath $toolsRoot -Force
}
$sdk = Join-Path $toolsRoot 'android-sdk'
$platform = Join-Path $sdk 'platforms\android-35'
if (-not (Test-Path -LiteralPath (Join-Path $platform 'android.jar'))) {
    $archive = Get-VerifiedArchive 'platform35-ranged.zip' 'https://dl.google.com/android/repository/platform-35_r02.zip' 'SHA1' '0bb560a90a7a2cbd0dd8348224d518b638fe7949'
    $extract = Join-Path $toolsRoot 'sdk-platform-extract'
    Expand-Archive -LiteralPath $archive -DestinationPath $extract -Force
    $folder = Get-ChildItem -LiteralPath $extract -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'android.jar') } | Select-Object -First 1
    if (-not $folder) { throw 'SDK platform archive has an unexpected layout' }
    New-Item -ItemType Directory -Path $platform -Force | Out-Null
    Get-ChildItem -LiteralPath $folder.FullName -Force | Copy-Item -Destination $platform -Recurse -Force
}
$buildTools = Join-Path $sdk 'build-tools\35.0.0'
if (-not (Test-Path -LiteralPath (Join-Path $buildTools 'apksigner.bat'))) {
    $archive = Get-VerifiedArchive 'buildtools35-ranged.zip' 'https://dl.google.com/android/repository/build-tools_r35_windows.zip' 'SHA1' 'af059bb67cf7786f45ee0db85e2d24985df1b4b6'
    $extract = Join-Path $toolsRoot 'sdk-build-extract'
    Expand-Archive -LiteralPath $archive -DestinationPath $extract -Force
    $folder = Get-ChildItem -LiteralPath $extract -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'apksigner.bat') } | Select-Object -First 1
    if (-not $folder) { throw 'SDK build-tools archive has an unexpected layout' }
    New-Item -ItemType Directory -Path $buildTools -Force | Out-Null
    Get-ChildItem -LiteralPath $folder.FullName -Force | Copy-Item -Destination $buildTools -Recurse -Force
}
$env:JAVA_HOME = $jdk
$env:GRADLE_USER_HOME = Join-Path $toolsRoot 'gradle-home'
$env:ANDROID_HOME = $sdk
$env:ANDROID_SDK_ROOT = $sdk
$env:ANDROID_USER_HOME = Join-Path $toolsRoot 'android-home'
$env:JAVA_TOOL_OPTIONS = '-Duser.home="' + (Join-Path $toolsRoot 'java-home') + '"'
$key = Join-Path $toolsRoot 'debug.keystore'
if (-not (Test-Path -LiteralPath $key)) {
    & (Join-Path $jdk 'bin\keytool.exe') -genkeypair -keystore $key -storepass android -keypass android -alias androiddebugkey -dname 'CN=Android Debug,O=Android,C=US' -keyalg RSA -keysize 2048 -validity 10000
    if ($LASTEXITCODE -ne 0) { throw 'Could not generate local debug signing key' }
}
$tasks = @('assembleDebug')
if ($Lint) { $tasks += 'lintDebug' }
$aapt2 = Join-Path $buildTools 'aapt2.exe'
& $gradle -p (Join-Path $projectRoot 'android') @tasks --no-daemon --console=plain "-Pandroid.aapt2FromMavenOverride=$aapt2"
if ($LASTEXITCODE -ne 0) { throw 'Android build failed; review the Gradle errors above' }
$apk = Join-Path $projectRoot 'android\app\build\outputs\apk\debug\app-debug.apk'
& (Join-Path $buildTools 'apksigner.bat') verify --verbose $apk
if ($LASTEXITCODE -ne 0) { throw 'APK signature verification failed' }
$dist = Join-Path $projectRoot 'dist'
New-Item -ItemType Directory -Path $dist -Force | Out-Null
$output = Join-Path $dist 'lan-audio-debug.apk'
Copy-Item -LiteralPath $apk -Destination $output -Force
Write-Host ('APK ready: ' + $output) -ForegroundColor Green
Get-FileHash -LiteralPath $output -Algorithm SHA256
