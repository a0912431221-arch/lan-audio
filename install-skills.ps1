param([string]$Destination = (Join-Path $env:USERPROFILE '.codex\skills'))
$ErrorActionPreference = 'Stop'
$sourceRoot = Join-Path $PSScriptRoot 'skill-packages'
$skillFolders = Get-ChildItem -LiteralPath $sourceRoot -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'SKILL.md') }
if ($skillFolders.Count -ne 28) { throw 'Expected 28 complete skills. Run validation before installing.' }
New-Item -ItemType Directory -Path $Destination -Force | Out-Null
$conflicts = @($skillFolders | Where-Object { Test-Path -LiteralPath (Join-Path $Destination $_.Name) })
if ($conflicts.Count) { throw ('Existing skills found; nothing was overwritten: ' + ($conflicts.Name -join ', ')) }
foreach ($folder in $skillFolders) {
    Copy-Item -LiteralPath $folder.FullName -Destination (Join-Path $Destination $folder.Name) -Recurse
    if (-not (Test-Path -LiteralPath (Join-Path $Destination ($folder.Name + '\SKILL.md')))) { throw ('Installation failed: ' + $folder.Name) }
    Write-Host ('Installed: ' + $folder.Name) -ForegroundColor Green
}
Write-Host ('Installed ' + $skillFolders.Count + ' skills. Available in the next Codex turn.')
