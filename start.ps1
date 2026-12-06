$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
try {
    $nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
    $nodePath = if ($nodeCommand) { $nodeCommand.Source } else { $null }
    if (-not $nodePath) {
        $candidates = @(
            (Join-Path $PSScriptRoot '.tools\node\node.exe'),
            $env:CODEX_TASK_WORKSPACE_NODE
        )
        foreach ($candidate in $candidates) {
            if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) { $nodePath = $candidate; break }
        }
    }
    if (-not $nodePath) {
        $runtimeRoots = Get-ChildItem -LiteralPath 'C:\Program Files\WindowsApps' -Directory -Filter 'OpenAI.CodexPrimaryRuntime*' -ErrorAction SilentlyContinue
        foreach ($runtime in $runtimeRoots) {
            $candidate = Join-Path $runtime.FullName 'dependencies\node\bin\node.exe'
            if (Test-Path -LiteralPath $candidate -PathType Leaf) { $nodePath = $candidate; break }
        }
    }
    if (-not $nodePath) { throw 'Node.js 20+ was not found. Install Node.js from https://nodejs.org and run start.cmd again.' }
    $version = & $nodePath --version
    if ([int]($version.TrimStart('v').Split('.')[0]) -lt 20) { throw 'Node.js 20 or newer is required.' }
    Write-Host ('Using Node.js ' + $version)
    & $nodePath (Join-Path $PSScriptRoot 'server.mjs')
    exit $LASTEXITCODE
} catch {
    Write-Host ('Launch failed: ' + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
