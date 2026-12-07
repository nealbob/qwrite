# Rebuilds the unpacked desktop app from the working copy (whatever branch is checked out) and starts it:
# npm run build, stage, bundled git, electron-builder --dir for this machine's architecture.
# Output: packages/desktop/release/win-<arch>-unpacked/QWrite.exe (win-unpacked on x64).
# The "Rebuild QWrite" desktop shortcut runs this script.
$ErrorActionPreference = 'Stop'
$desktop = Split-Path -Parent $PSScriptRoot
$arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
$out = if ($arch -eq 'arm64') { 'win-arm64-unpacked' } else { 'win-unpacked' }
$exe = Join-Path $desktop "release\$out\QWrite.exe"

function Fail([string]$msg) {
  Write-Host ''
  Write-Host "Rebuild failed: $msg" -ForegroundColor Red
  Read-Host 'Press Enter to close'
  exit 1
}

Set-Location $desktop
$branch = (git -C $desktop rev-parse --abbrev-ref HEAD) 2>$null
Write-Host "Rebuilding QWrite ($arch) from branch '$branch'" -ForegroundColor Cyan

# The build replaces QWrite.exe, so this build must not be running (it keeps running in the tray when its window is closed).
while ($true) {
  $running = Get-Process QWrite -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }
  if (-not $running) { break }
  Write-Host ''
  Write-Host 'QWrite is running. Quit it from its tray icon (Quit QWrite), then press Enter.' -ForegroundColor Yellow
  $a = Read-Host 'Enter to check again, F to force it to stop (unsaved edits may be lost), Q to cancel'
  if ($a -match '^[Qq]') { exit 0 }
  if ($a -match '^[Ff]') { $running | Stop-Process -Force; Start-Sleep -Seconds 1 }
}

try {
  node scripts/stage.mjs
  if ($LASTEXITCODE -ne 0) { Fail 'building or staging the app (see above)' }
  node scripts/fetch-git.mjs $arch
  if ($LASTEXITCODE -ne 0) { Fail 'fetching the bundled git (see above)' }
  npx electron-builder --dir "--$arch"
  if ($LASTEXITCODE -ne 0) { Fail 'electron-builder (see above)' }
} catch {
  Fail $_.Exception.Message
}

Write-Host ''
Write-Host "Built $exe" -ForegroundColor Green
Start-Process $exe
Start-Sleep -Seconds 2
