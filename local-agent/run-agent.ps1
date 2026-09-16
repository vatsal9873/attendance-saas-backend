$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

Write-Host '=== Workforce Local QA Agent ===' -ForegroundColor Cyan
Write-Host 'Repository: attendance-saas-backend'
Write-Host 'Target: Render deployment'
Write-Host ''

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw 'Node.js is required. Install Node.js LTS, then run this script again.'
}

Write-Host '[1/4] Updating repository...' -ForegroundColor Yellow
git pull --ff-only

Write-Host '[2/4] Installing Node dependencies...' -ForegroundColor Yellow
Set-Location (Join-Path $repoRoot 'local-agent')
npm install

Write-Host '[3/4] Installing Playwright Chromium...' -ForegroundColor Yellow
npx playwright install chromium

Write-Host '[4/4] Starting local agent...' -ForegroundColor Yellow
Write-Host ''
Write-Host 'The browser will open when the agent needs it.' -ForegroundColor Green
Write-Host 'Keep this PowerShell window open while using the agent.' -ForegroundColor Green
Write-Host ''

if (-not $env:E2E_EMAIL) {
  $env:E2E_EMAIL = Read-Host 'E2E login email'
}
if (-not $env:E2E_PASSWORD) {
  $secure = Read-Host 'E2E login password' -AsSecureString
  $env:E2E_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
}

node src/server.js
