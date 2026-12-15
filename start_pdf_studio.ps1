param(
    [int]$Port = 8765,
    [string]$BindHost = "0.0.0.0"
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Backend = Join-Path $Root "backend"
$FrontendDist = Join-Path $Root "frontend\dist"

if (-not (Test-Path $FrontendDist)) {
    Write-Host "Building frontend first..." -ForegroundColor Cyan
    Push-Location (Join-Path $Root "frontend")
    npm run build
    Pop-Location
}

Write-Host "Starting PDF Studio on http://localhost:$Port (LAN: http://${BindHost}:$Port)" -ForegroundColor Green
Start-Process "http://localhost:$Port"

Push-Location $Backend
& ".\.venv\Scripts\uvicorn.exe" main:app --host $BindHost --port $Port
Pop-Location
