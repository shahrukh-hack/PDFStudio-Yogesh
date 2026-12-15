$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Backend = Join-Path $Root "backend"
$Frontend = Join-Path $Root "frontend"
$ReleaseDir = Join-Path $Root "release"
$BuildDir = Join-Path $Root "build_pyinstaller"
$DistDir = Join-Path $ReleaseDir "YogeshPDFStudio"
$ZipPath = Join-Path $ReleaseDir "YogeshPDFStudio-Portable-Win64.zip"

Write-Host "1/4 Building React frontend..." -ForegroundColor Cyan
Push-Location $Frontend
npm run build
Pop-Location

Write-Host "2/4 Packaging YogeshPDFStudio.exe (portable folder)..." -ForegroundColor Cyan
if (Test-Path $DistDir) { Remove-Item -Recurse -Force $DistDir }
if (Test-Path $BuildDir) { Remove-Item -Recurse -Force $BuildDir }
New-Item -ItemType Directory -Force -Path $ReleaseDir | Out-Null

$PyInstaller = Join-Path $Backend ".venv\Scripts\pyinstaller.exe"
$IconPath = Join-Path $Backend "app_icon.ico"
$FrontendDist = Join-Path $Frontend "dist"

Push-Location $Backend
& $PyInstaller `
    --noconfirm `
    --onedir `
    --windowed `
    --name "YogeshPDFStudio" `
    --icon "$IconPath" `
    --distpath "$ReleaseDir" `
    --workpath "$BuildDir" `
    --specpath "$BuildDir" `
    --add-data "$FrontendDist;frontend_dist" `
    --add-data "$IconPath;." `
    --hidden-import "uvicorn.logging" `
    --hidden-import "uvicorn.loops" `
    --hidden-import "uvicorn.loops.auto" `
    --hidden-import "uvicorn.protocols" `
    --hidden-import "uvicorn.protocols.http" `
    --hidden-import "uvicorn.protocols.http.auto" `
    --hidden-import "uvicorn.protocols.websockets" `
    --hidden-import "uvicorn.protocols.websockets.auto" `
    --hidden-import "uvicorn.lifespan" `
    --hidden-import "uvicorn.lifespan.on" `
    --hidden-import "multipart" `
    --exclude-module "pytest" `
    --exclude-module "httpx" `
    --exclude-module "onnxruntime" `
    --exclude-module "numpy" `
    --exclude-module "networkx" `
    desktop_launcher.py
Pop-Location

Write-Host "3/4 Adding parent-friendly HOW_TO_RUN.txt..." -ForegroundColor Cyan
$HowTo = @"
============================================================
  Yogesh's PDF Studio PRO — Portable Windows Edition
============================================================

HOW TO RUN (No Installation Needed):
1. Right-click the ZIP file and choose "Extract All..."
   (Put the folder anywhere, e.g. on your Desktop or Documents).
2. Open the extracted "YogeshPDFStudio" folder.
3. Double-click "YogeshPDFStudio.exe".

FIRST TIME ONLY (Windows Security Popup):
- If Windows shows "Windows protected your PC", click:
  "More info"  ->  "Run anyway"
  (Windows only asks this once.)

USING THE APP:
- Yogesh's PDF Studio will automatically open in your web browser.
- Everything runs 100% offline on your own computer.
- When you are finished, click "Quit App" in the small control window.
"@
Set-Content -Path (Join-Path $DistDir "HOW_TO_RUN.txt") -Value $HowTo -Encoding UTF8

Write-Host "4/4 Creating portable ZIP archive..." -ForegroundColor Cyan
if (Test-Path $ZipPath) { Remove-Item -Force $ZipPath }
Compress-Archive -Path $DistDir -DestinationPath $ZipPath -CompressionLevel Optimal

$zipSizeMB = [math]::Round((Get-Item $ZipPath).Length / 1MB, 1)
Write-Host "DONE! Portable package ready: $ZipPath ($zipSizeMB MB)" -ForegroundColor Green
