$ErrorActionPreference = "Stop"

# Windows Standard Edition bundler for Stoa (NSH + optional llama-server.exe).
# Usage: pwsh scripts/package-windows.ps1

Set-Location (Join-Path $PSScriptRoot "..")

Write-Host "==> Checking and testing Stoa"
nsh check
nsh test

if (Test-Path "assets/bin") {
  Remove-Item -Recurse -Force "assets/bin"
}

$llama = Get-Command "llama-server.exe" -ErrorAction SilentlyContinue
if ($llama) {
  Write-Host "==> Staging llama-server.exe into assets/bin/"
  New-Item -ItemType Directory -Force -Path "assets/bin" | Out-Null
  Copy-Item $llama.Source "assets/bin/llama-server.exe"
  $binDir = Split-Path $llama.Source
  Get-ChildItem -Path $binDir -Filter "*.dll" | ForEach-Object {
    Copy-Item $_.FullName "assets/bin/$($_.Name)"
  }
} else {
  Write-Host "==> llama-server.exe not on PATH; packaging UI shell without embedded server"
}

Write-Host "==> Packaging Stoa for Windows"
nsh package --target windows
