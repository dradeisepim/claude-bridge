# Claude Bridge - instalador para Windows
# Uso (PowerShell):  irm https://dradeisepim.github.io/claude-bridge/install.ps1 | iex
# Instala so para o usuario atual (nao precisa de administrador).
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Site = if ($env:CB_SITE) { $env:CB_SITE } else { 'https://dradeisepim.github.io/claude-bridge' }
$Root = Join-Path $env:LOCALAPPDATA 'ClaudeBridgeWeb'
$AppDir = Join-Path $Root 'app'
$BinDir = Join-Path $Root 'bin'

function Say($m) { Write-Host "  $m" -ForegroundColor Cyan }
function Ok($m) { Write-Host "  [ok] $m" -ForegroundColor Green }
function Warn($m) { Write-Host "  [aviso] $m" -ForegroundColor Yellow }

Write-Host "`n  Claude Bridge - instalacao`n" -ForegroundColor White
try {
  New-Item -ItemType Directory -Force $Root, $AppDir, $BinDir | Out-Null

  # 1. Node.js (usa o do sistema se for 18+; senao baixa uma copia so para o Claude Bridge)
  $node = $null
  $sys = Get-Command node -ErrorAction SilentlyContinue
  if ($sys) { try { $v = (& $sys.Source -v) -replace 'v', ''; if ([int]($v.Split('.')[0]) -ge 18) { $node = $sys.Source } } catch {} }
  if (-not $node) {
    Say 'Baixando o Node.js (so para o Claude Bridge)...'
    $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
    $sums = (Invoke-WebRequest 'https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt' -UseBasicParsing).Content
    $file = ([regex]::Match($sums, "node-v22[\d.]+-win-$arch\.zip")).Value
    if (-not $file) { throw 'Nao encontrei o Node.js para download.' }
    $zip = Join-Path $env:TEMP $file
    Invoke-WebRequest "https://nodejs.org/dist/latest-v22.x/$file" -OutFile $zip -UseBasicParsing
    $nd = Join-Path $Root 'node'
    if (Test-Path $nd) { Remove-Item $nd -Recurse -Force }
    Expand-Archive $zip $Root -Force
    Rename-Item (Join-Path $Root ($file -replace '\.zip$', '')) 'node'
    Remove-Item $zip -Force
    $node = Join-Path $nd 'node.exe'
  }
  Ok "Node.js: $node ($(& $node -v))"
  $npm = Join-Path (Split-Path $node) 'npm.cmd'
  if (-not (Test-Path $npm)) { $npm = (Get-Command npm -ErrorAction SilentlyContinue).Source }
  if (-not $npm) { throw 'npm nao encontrado junto do Node.js.' }

  # 2. Claude Code (precisa estar instalado e com login)
  if (Get-Command claude -ErrorAction SilentlyContinue) { Ok 'Claude Code encontrado' }
  else { Warn 'Nao encontrei o comando "claude". Instale o Claude Code e faca login antes de usar: https://claude.com/claude-code' }

  # 3. Claude Bridge
  Say 'Baixando o Claude Bridge...'
  $tgz = Join-Path $env:TEMP 'claude-bridge.tgz'
  Invoke-WebRequest "$Site/claude-bridge.tgz" -OutFile $tgz -UseBasicParsing
  Push-Location $AppDir
  if (-not (Test-Path package.json)) { '{"name":"claude-bridge-install","private":true}' | Set-Content package.json -Encoding ASCII }
  & $npm install --no-audit --no-fund --no-update-notifier --loglevel=error $tgz
  if ($LASTEXITCODE -ne 0) { throw 'Falha no npm install.' }
  Pop-Location
  Remove-Item $tgz -Force
  $entry = Join-Path $AppDir 'node_modules\claude-bridge\bin\claude-bridge.mjs'
  if (-not (Test-Path $entry)) { throw 'Arquivos do Claude Bridge nao encontrados apos a instalacao.' }
  Ok 'Claude Bridge instalado'

  # 4. Comando "claude-bridge" no terminal
  "@echo off`r`n`"$node`" `"$entry`" %*" | Set-Content (Join-Path $BinDir 'claude-bridge.cmd') -Encoding ASCII
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  if (($userPath -split ';') -notcontains $BinDir) { [Environment]::SetEnvironmentVariable('Path', ($userPath.TrimEnd(';') + ';' + $BinDir).TrimStart(';'), 'User') }
  $env:Path += ";$BinDir"

  # 5. Atalhos (abre sem janela preta)
  $vbs = Join-Path $BinDir 'Claude Bridge.vbs'
  "CreateObject(`"WScript.Shell`").Run `"`"`"$node`"`" `"`"$entry`"`"`", 0, False" | Set-Content $vbs -Encoding ASCII
  $icon = Join-Path $AppDir 'node_modules\claude-bridge\public\icon.ico'
  $sh = New-Object -ComObject WScript.Shell
  $desk = [Environment]::GetFolderPath('Desktop')
  # Se o app do Windows (ClaudeBridge.exe) ja estiver instalado, o atalho "Claude Bridge" continua sendo dele;
  # a versao web ganha um atalho separado, para nunca trocar o app por uma janela do navegador.
  $lnkName = 'Claude Bridge.lnk'
  if (Test-Path (Join-Path $env:ProgramFiles 'ClaudeBridge\Client\ClaudeBridge.exe')) { $lnkName = 'Claude Bridge (navegador).lnk' }
  $menu = Join-Path ([Environment]::GetFolderPath('Programs')) $lnkName
  foreach ($p in (Join-Path $desk $lnkName), $menu) {
    $l = $sh.CreateShortcut($p); $l.TargetPath = "$env:WINDIR\System32\wscript.exe"; $l.Arguments = "`"$vbs`""
    $l.WorkingDirectory = $Root; $l.Description = 'Claude Bridge - chat para o Claude Code'
    if (Test-Path $icon) { $l.IconLocation = $icon }
    $l.Save()
  }
  Ok 'Atalho "Claude Bridge" criado na area de trabalho e no Menu Iniciar'

  Write-Host "`n  Pronto! Abrindo o Claude Bridge no navegador..." -ForegroundColor Green
  Write-Host "  Depois, use o atalho 'Claude Bridge' ou digite: claude-bridge`n"
  Start-Process "$env:WINDIR\System32\wscript.exe" "`"$vbs`""
} catch {
  Write-Host "`n  [ERRO] $($_.Exception.Message)" -ForegroundColor Red
  Write-Host '  Tente de novo. Se continuar, mande esta mensagem para quem te passou o link.'
}

