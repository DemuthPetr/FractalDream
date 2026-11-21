# Builds FractalDream into .\dist (FractalDream.exe + web\). Needs the .NET 8 SDK.
#   .\build.ps1          build to dist
#   .\build.ps1 -Run     build, stop a running copy, start the new one
param([switch]$Run)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
Get-Process FractalDream -ErrorAction SilentlyContinue | Stop-Process -Force
dotnet publish "$root\host\FractalDream.csproj" -c Release -r win-x64 --self-contained false -o "$root\dist" | Out-Host
if ($LASTEXITCODE) { throw "build failed" }
Write-Host "Built: $root\dist\FractalDream.exe"
if ($Run) { Start-Process "$root\dist\FractalDream.exe" }
