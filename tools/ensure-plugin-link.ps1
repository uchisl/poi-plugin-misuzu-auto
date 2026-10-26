# Ensure the poi plugin junction exists.
#
# poi's plugin manager rebuilds `plugins/node_modules` from its own dependency list when a
# plugin is installed from the registry, and that drops the junction this workspace relies
# on.  Running this before restarting poi puts it back.
#
# Usage:  pwsh -File tools\ensure-plugin-link.ps1

$ErrorActionPreference = 'Stop'

$pluginsRoot = Join-Path $env:APPDATA 'poi\plugins\node_modules'
$source = 'D:\dsh-work\poi-plugin-kan-auto'
$link = Join-Path $pluginsRoot 'poi-plugin-kan-auto'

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
  Write-Output "fix  replacing stale entry ($($existing.LinkType) -> $target)"
  # Remove-Item on a junction removes the link, not the target, but be explicit about it.
  [System.IO.Directory]::Delete($link, $false)
}

New-Item -ItemType Junction -Path $link -Target $source | Out-Null
if (-not (Test-Path (Join-Path $link 'index.js'))) {
  throw "junction created but index.js is not visible through it"
}
Write-Output "ok   junction created -> $source"
