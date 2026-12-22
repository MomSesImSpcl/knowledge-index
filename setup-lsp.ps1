<#
.SYNOPSIS
Installs the language servers a repo enables from the knowledge-index marketplace.
.DESCRIPTION
Reads <RepoPath>/.claude/settings.json enabledPlugins, keeps "<plugin>@knowledge-index" entries set to true
(and "<plugin>@code-intel", the marketplace these plugins came from),
and runs each plugin's install command when its server is not on PATH. -Check only reports.
#>
param([string]$RepoPath = (Get-Location).Path, [switch]$Check)
$ErrorActionPreference = 'Stop'
$settings = Join-Path $RepoPath '.claude/settings.json'
if (-not (Test-Path $settings)) { throw "No settings file: $settings" }
$enabled = (Get-Content $settings -Raw | ConvertFrom-Json).enabledPlugins
if (-not $enabled) { Write-Host 'No enabledPlugins.'; exit 0 }
$os = if ($IsMacOS) { 'macos' } elseif ($IsLinux) { 'linux' } else { 'windows' }
$missing = 0
foreach ($p in $enabled.PSObject.Properties) {
    if ($p.Name -notmatch '@(knowledge-index|code-intel)$' -or -not $p.Value) { continue }
    $name = $p.Name -replace '@(knowledge-index|code-intel)$', ''
    if ($name -eq 'knowledge-index') { continue } # Needs only Node.js, no server to install.
    $reqFile = Join-Path $PSScriptRoot "plugins/$name/requirements.json"
    if (-not (Test-Path $reqFile)) { Write-Warning "Unknown plugin: $name"; continue }
    $req = Get-Content $reqFile -Raw | ConvertFrom-Json
    if (Get-Command $req.command -ErrorAction SilentlyContinue) { Write-Host "ok       $name ($($req.command))"; continue }
    $missing++
    $cmd = $req.install.$os
    if ($Check) { Write-Host "missing  $name -> $cmd"; continue }
    Write-Host "install  $name -> $cmd"
    if ($os -eq 'windows') { Invoke-Expression $cmd } else { bash -c $cmd }
    if ($LASTEXITCODE) { throw "Install failed for $name" }
}
if ($Check -and $missing) { exit 1 }
