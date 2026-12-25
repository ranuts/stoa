param(
  [switch]$Standalone
)

$ErrorActionPreference = "Stop"

# Lightweight Windows bundler for Stoa (on-demand runtime install by default; pass -Standalone to embed llama-server.exe).
# Usage: pwsh scripts/package-windows.ps1 [-Standalone]

Set-Location (Join-Path $PSScriptRoot "..")

Write-Host "==> Checking and testing Stoa"
nsh check
nsh test

if (Test-Path "assets/bin") {
  Remove-Item -Recurse -Force "assets/bin"
}

Write-Host "==> Packaging Stoa for Windows"
nsh package --target windows

$outDir = ".nsh/out"
$exe = Get-ChildItem -Path $outDir -Recurse -Filter "*.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
$bundleRoot = if ($exe) { Split-Path $exe.FullName } else { $outDir }

if ($Standalone) {
  $llama = Get-Command "llama-server.exe" -ErrorAction SilentlyContinue
  if ($llama) {
    $binDir = Join-Path $bundleRoot "bin"
    Write-Host "==> Embedding llama-server.exe and runtime DLLs into $binDir"
    New-Item -ItemType Directory -Force -Path $binDir | Out-Null
    Copy-Item $llama.Source (Join-Path $binDir "llama-server.exe") -Force
    $srcDir = Split-Path $llama.Source
    Get-ChildItem -Path $srcDir -Filter "*.dll" | ForEach-Object {
      Copy-Item $_.FullName (Join-Path $binDir $_.Name) -Force
    }
  }
} else {
  Write-Host "==> Packaged lightweight Windows shell (users install llama-server on demand via Settings -> Runtime)"
}

$zipPath = Join-Path $outDir "Stoa-windows-x64.zip"
if (Test-Path $zipPath) { Remove-Item -Force $zipPath }
Compress-Archive -Path (Join-Path $bundleRoot "*") -DestinationPath $zipPath -Force
Write-Host "==> Ready: $zipPath"
