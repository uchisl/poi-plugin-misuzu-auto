# Ensure the poi plugin junction exists.
#
# poi's plugin manager rebuilds `plugins/node_modules` from its own dependency list when a
# plugin is installed from the registry, and that drops the junction this workspace relies
# on.  Running this before restarting poi puts it back.
#
# Usage:  pwsh -File tools\ensure-plugin-link.ps1

$ErrorActionPreference = 'Stop'

$pluginsRoot = Join-Path $env:APPDATA 'poi\plugins-extra\node_modules'
$source = Split-Path -Parent $PSScriptRoot
$link = Join-Path $pluginsRoot 'poi-plugin-misuzu-auto'

if (-not (Test-Path $pluginsRoot)) {
  throw "poi plugin directory not found: $pluginsRoot"
}
if (-not (Test-Path (Join-Path $source 'index.js'))) {
  throw "plugin source looks wrong (no index.js): $source"
}

$existing = Get-Item $link -Force -ErrorAction SilentlyContinue
if ($existing) {
  $target = @($existing.Target)[0]
  if ($existing.LinkType -eq 'Junction' -and $target -eq $source) {
    Write-Output "ok   junction already correct -> $source"
    exit 0
  }
  throw "Unexpected existing entry at $link"
}

New-Item -ItemType Junction -Path $link -Target $source | Out-Null
if (-not (Test-Path (Join-Path $link 'index.js'))) {
  throw "junction created but index.js is not visible through it"
}
Write-Output "ok   junction created -> $source"
