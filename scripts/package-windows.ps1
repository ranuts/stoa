param(
  [switch]$Standalone,
  [switch]$SkipTests
)

$ErrorActionPreference = "Stop"

# Lightweight Windows bundler for Stoa (on-demand runtime install by default; pass -Standalone to embed llama-server.exe).
# Usage: pwsh scripts/package-windows.ps1 [-Standalone] [-SkipTests]

# `$ErrorActionPreference` does not cover native commands: a failed check would still be packaged.
function Invoke-Nsh {
  nsh @args
  if ($LASTEXITCODE -ne 0) { throw "nsh $args failed ($LASTEXITCODE)" }
}

Set-Location (Join-Path $PSScriptRoot "..\apps\stoa")

if ($SkipTests -or $env:STOA_SKIP_TESTS -eq "1" -or $env:STOA_SKIP_TESTS -eq "true") {
  Write-Host "==> Skipping nsh test (-SkipTests); running nsh check"
  Invoke-Nsh check
} else {
  Write-Host "==> Checking and testing Stoa"
  Invoke-Nsh check
  Invoke-Nsh test --release
}

if (Test-Path "assets/bin") {
  Remove-Item -Recurse -Force "assets/bin"
}

$outDir = ".nsh/out"
if (Test-Path $outDir) {
  Remove-Item -Recurse -Force $outDir
}

Write-Host "==> Packaging Stoa for Windows"
Invoke-Nsh package --target windows

$exe = Get-ChildItem -Path $outDir -Recurse -Filter "Stoa.exe" -ErrorAction SilentlyContinue |
  Where-Object { $_.DirectoryName -notmatch '[\\/]bin$' } |
  Select-Object -First 1
if (-not $exe) { throw "nsh package wrote no Stoa.exe to $outDir" }
$bundleRoot = Split-Path $exe.FullName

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
