param([switch]$Stop, [string]$PgBin)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$backend = Join-Path $repo 'backend'
$state = Join-Path $repo '.local-preview'
$data = Join-Path $state 'postgres'
$worker = Join-Path $backend 'scripts\serve-local.cjs'
$pidFile = Join-Path $state 'server.pid'
if (!$PgBin) {
  $pg = Get-Command pg_ctl.exe -ErrorAction SilentlyContinue
  if ($pg) { $PgBin = Split-Path $pg.Source }
  else {
    $version = Get-ChildItem "$env:ProgramFiles\PostgreSQL" -Directory | Sort-Object { [int]$_.Name } -Descending | Select-Object -First 1
    $PgBin = Join-Path $version.FullName 'bin'
  }
}
$pgCtl = Join-Path $PgBin 'pg_ctl.exe'
function Invoke-Checked([string]$File, [string[]]$Arguments) {
  & $File @Arguments
  if ($LASTEXITCODE) { throw "$File failed with exit code $LASTEXITCODE" }
}
function Test-PreviewDatabaseRunning {
  if (!(Test-Path (Join-Path $data 'PG_VERSION'))) { return $false }
  # A power loss can leave postmaster.pid behind. Let PostgreSQL check it.
  & $pgCtl -D $data status | Out-Null
  if ($LASTEXITCODE -eq 3) { return $false }
  if ($LASTEXITCODE) { throw 'Could not determine preview database status.' }
  return $true
}
$process = $null
if (Test-Path $pidFile) {
  $serverId = [int](Get-Content $pidFile -Raw)
  $process = Get-CimInstance Win32_Process -Filter "ProcessId=$serverId" |
    Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine.Contains($worker) }
}
if ($Stop) {
  if ($process) { Stop-Process -Id $process.ProcessId; Wait-Process -Id $process.ProcessId -ErrorAction SilentlyContinue }
  if (Test-PreviewDatabaseRunning) { Invoke-Checked $pgCtl @('-D',$data,'-m','fast','-w','stop') }
  return
}
if ($process) { Write-Output 'Local preview is already running on ports 8080 and 8081.'; return }
foreach ($file in @('build\web\index.html','..\tamarin_seller\build\web\index.html','backend\dist\index.js')) {
  if (!(Test-Path (Join-Path $repo $file))) { throw "Build the app first. Missing $file" }
}
$null = New-Item -ItemType Directory -Force -Path $state
function Read-LocalSecret($name) {
  $file = Join-Path $state $name
  if (!(Test-Path $file)) { [IO.File]::WriteAllText($file,[guid]::NewGuid().ToString('N')) }
  return [IO.File]::ReadAllText($file).Trim()
}
$env:PGPASSWORD = Read-LocalSecret 'db-password.txt'
$env:LOCAL_DEMO_PASSWORD = Read-LocalSecret 'demo-password.txt'
$env:JWT_SECRET = Read-LocalSecret 'session-secret.txt'
$env:NODE_ENV = 'development'
$env:DATABASE_URL = "postgresql://preview:$($env:PGPASSWORD)@127.0.0.1:55437/tamarin_preview"
$env:BIND_HOST = '127.0.0.1'
$env:PORT = '4000'
$env:CORS_ORIGIN = 'http://127.0.0.1:8080,http://127.0.0.1:8081,http://localhost:8080,http://localhost:8081'
$env:MEDIA_BASE_URL = 'http://127.0.0.1:4000'
$env:UPLOAD_DIR = Join-Path $state 'uploads'
$env:REQUIRE_ONLINE_PAYMENTS = 'false'
# Keep local preview independent of operator SMS, Redis, and payment accounts.
$env:DOTENV_CONFIG_PATH = Join-Path $state 'preview.env'
if (!(Test-Path (Join-Path $data 'PG_VERSION'))) {
  Invoke-Checked (Join-Path $PgBin 'initdb.exe') @('-D',$data,'-U','preview','-A','scram-sha-256',('--pwfile=' + (Join-Path $state 'db-password.txt')),'--no-locale','-E','UTF8')
}
if (!(Test-PreviewDatabaseRunning)) {
  Invoke-Checked $pgCtl @('-D',$data,'-l',(Join-Path $state 'postgres.log'),'-o','-h 127.0.0.1 -p 55437','-w','start')
}
$dbExists = & (Join-Path $PgBin 'psql.exe') -h 127.0.0.1 -p 55437 -U preview -d postgres -Atc "select 1 from pg_database where datname='tamarin_preview'"
if ($LASTEXITCODE) { throw 'Cannot connect to the preview cluster' }
if ($dbExists -ne '1') { Invoke-Checked (Join-Path $PgBin 'createdb.exe') @('-h','127.0.0.1','-p','55437','-U','preview','tamarin_preview') }
Push-Location $backend
try {
  Invoke-Checked 'node' @('node_modules/prisma/build/index.js','migrate','deploy')
  if (!(Test-Path (Join-Path $state 'seeded'))) {
    Invoke-Checked 'node' @('node_modules/tsx/dist/cli.mjs','prisma/seed.ts')
    Invoke-Checked 'node' @('node_modules/tsx/dist/cli.mjs','scripts/local-demo-data.ts')
    $null = New-Item -ItemType File -Path (Join-Path $state 'seeded')
  }
  $server = Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList ('"' + $worker + '"') -WorkingDirectory $backend -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $state 'server.log') -RedirectStandardError (Join-Path $state 'server-error.log')
  [IO.File]::WriteAllText($pidFile, [string]$server.Id)
  for ($attempt = 0; $attempt -lt 30; $attempt++) {
    if ($server.HasExited) { throw "Preview stopped. See $state\server-error.log" }
    try { $ready = Invoke-RestMethod http://127.0.0.1:4000/readyz -TimeoutSec 1; if ($ready.ok) { break } } catch {}
    Start-Sleep -Milliseconds 300
  }
  if (!$ready.ok) { throw 'Preview API did not become ready.' }
  Write-Output "Customer http://127.0.0.1:8080/   Partner http://127.0.0.1:8081/"
  Write-Output "Buyer buyer@tamarin.test   Seller seller@tamarin.test   Demo password file $state\demo-password.txt"
} finally { Pop-Location }
