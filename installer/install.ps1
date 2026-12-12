# Premiere Claude Panel installer for Windows.
#
#   irm https://github.com/rivalth/premiere-claude-panel/releases/latest/download/install.ps1 | iex
#
# 1. Installs the Premiere panel (.ccx) with Adobe's plugin installer.
# 2. Optionally installs the helper program: Node.js check, helper files,
#    npm install, start at login, pairing token. The helper is needed for
#    subscription mode (personal use only) and adds media tools in both modes.
# 3. Optionally installs ffmpeg (silence/shot detection, contact sheets) and
#    Whisper (local transcription) for the helper.
#
# Options when saved and run as a file:
#   .\install.ps1 -Helper        install the helper without asking
#   .\install.ps1 -NoHelper      skip the helper
#   .\install.ps1 -Version 0.2.0 install a specific release
#   .\install.ps1 -Uninstall     remove the helper and its login item

param(
  [switch]$Helper,
  [switch]$NoHelper,
  [string]$Version = "",
  [switch]$Uninstall
)

# Note: this script avoids `exit`, because with "irm | iex" it would close the
# user's PowerShell window.
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$Repo = "rivalth/premiere-claude-panel"
$InstallDir = Join-Path $env:LOCALAPPDATA "PremiereClaudePanel"
$HelperDir = Join-Path $InstallDir "premiere-claude-panel\helper"
$LogFile = Join-Path $InstallDir "helper.log"
$StartupDir = [Environment]::GetFolderPath("Startup")
$LauncherPath = Join-Path $StartupDir "PremiereClaudeHelper.vbs"
$ConfigDir = Join-Path $env:USERPROFILE ".premiere-claude-panel"
$ConfigFile = Join-Path $ConfigDir "helper.json"
$WhisperDir = Join-Path $InstallDir "whisper"
$WhisperModel = Join-Path $ConfigDir "models\ggml-large-v3-turbo-q5_0.bin"
$WhisperModelUrl = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin"

function Say($text) { Write-Host "  $text" }
function Step($text) { Write-Host ""; Write-Host "> $text" -ForegroundColor Cyan }
function Warn($text) { Write-Host "  ! $text" -ForegroundColor Yellow }
function Yes($question, $default) {
  $suffix = if ($default) { "[Y/n]" } else { "[y/N]" }
  $answer = Read-Host "  $question $suffix"
  if ([string]::IsNullOrWhiteSpace($answer)) { return $default }
  return $answer -match '^(y|yes|e|evet)$'
}
function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
}

# Adds or replaces keys in helper.json; the helper adds its token on first start.
function Set-HelperConfig($values) {
  New-Item -ItemType Directory -Path $ConfigDir -Force | Out-Null
  $config = @{}
  if (Test-Path $ConfigFile) {
    $json = Get-Content $ConfigFile -Raw | ConvertFrom-Json
    $json.PSObject.Properties | ForEach-Object { $config[$_.Name] = $_.Value }
  }
  foreach ($key in $values.Keys) { $config[$key] = $values[$key] }
  $config | ConvertTo-Json | Set-Content -Path $ConfigFile -Encoding UTF8
}

function Install-Ffmpeg {
  Step "ffmpeg (silence and shot detection, contact sheets)"
  $ff = Get-Command ffmpeg -ErrorAction SilentlyContinue
  if (-not $ff) {
    if (-not (Yes "ffmpeg is not installed. Install it now with winget?" $true)) { Say "Skipped. The panel works without it."; return }
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { Warn "winget is not available. Install ffmpeg from https://www.gyan.dev/ffmpeg/builds/ and run this installer again."; return }
    winget install --id Gyan.FFmpeg -e --accept-source-agreements --accept-package-agreements | Out-Host
    Refresh-Path
    $ff = Get-Command ffmpeg -ErrorAction SilentlyContinue
    if (-not $ff) {
      $ff = Get-ChildItem (Join-Path $env:LOCALAPPDATA "Microsoft\WinGet") -Recurse -Filter ffmpeg.exe -ErrorAction SilentlyContinue | Select-Object -First 1
    }
  }
  if (-not $ff) { Warn "ffmpeg was not found after installing. Open a new terminal and run the installer again."; return }
  $path = if ($ff.Source) { $ff.Source } else { $ff.FullName }
  Set-HelperConfig @{ ffmpegPath = $path }
  Say "ffmpeg: $path"
}

function Install-Whisper {
  Step "Whisper (local speech to text, optional)"
  Say "Premiere's own transcript is used by default. Whisper runs on this computer"
  Say "instead and needs a one-time download of about 600 MB."
  if (-not (Yes "Install Whisper?" $false)) { Say "Skipped."; return }
  $cli = Get-ChildItem $WhisperDir -Recurse -Filter whisper-cli.exe -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $cli) {
    $release = Invoke-RestMethod "https://api.github.com/repos/ggml-org/whisper.cpp/releases/latest" -Headers @{ "User-Agent" = "premiere-panel-installer" }
    $asset = $release.assets | Where-Object { $_.name -eq "whisper-bin-x64.zip" } | Select-Object -First 1
    if (-not $asset) {
      $asset = $release.assets | Where-Object { $_.name -match 'bin-x64.*\.zip$' -and $_.name -notmatch 'cuda|cublas|blas|vulkan' } | Select-Object -First 1
    }
    if (-not $asset) { Warn "Could not find a Windows build of whisper.cpp in the latest release."; return }
    $zip = Join-Path $Temp $asset.name
    Say "Downloading $($asset.name)..."
    Invoke-WebRequest $asset.browser_download_url -OutFile $zip
    if (Test-Path $WhisperDir) { Remove-Item $WhisperDir -Recurse -Force }
    Expand-Archive $zip -DestinationPath $WhisperDir -Force
    $cli = Get-ChildItem $WhisperDir -Recurse -Filter whisper-cli.exe -ErrorAction SilentlyContinue | Select-Object -First 1
  }
  if (-not $cli) { Warn "whisper-cli.exe was not found in the download."; return }
  if (-not (Test-Path $WhisperModel)) {
    New-Item -ItemType Directory -Path (Split-Path $WhisperModel) -Force | Out-Null
    Say "Downloading the speech model (about 550 MB)..."
    Invoke-WebRequest $WhisperModelUrl -OutFile "$WhisperModel.part"
    Move-Item "$WhisperModel.part" $WhisperModel -Force
  }
  Set-HelperConfig @{ whisperPath = $cli.FullName; whisperModel = $WhisperModel }
  Say "Whisper: $($cli.FullName)"
}

function Stop-Helper {
  Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine -like "*PremiereClaudePanel*index.js*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

if ($Uninstall) {
  Step "Removing the helper"
  Stop-Helper
  Remove-Item $LauncherPath -Force -ErrorAction SilentlyContinue
  Remove-Item $InstallDir -Recurse -Force -ErrorAction SilentlyContinue
  Say "Helper removed. Your token file stays in $ConfigFile (delete it if you like)."
  Say "To remove the panel: Creative Cloud > Stock & Marketplace > Plugins > Manage plugins."
  return
}

$Base = if ($Version) { "https://github.com/$Repo/releases/download/v$Version" } else { "https://github.com/$Repo/releases/latest/download" }
$Temp = Join-Path ([IO.Path]::GetTempPath()) ("pcp-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $Temp | Out-Null

Write-Host ""
Write-Host "Premiere Claude Panel installer" -ForegroundColor White

# ---------------------------------------------------------------- panel
Step "Installing the Premiere panel"
$Ccx = Join-Path $Temp "premiere-claude-panel.ccx"
Invoke-WebRequest "$Base/premiere-claude-panel.ccx" -OutFile $Ccx

$Upia = Join-Path ${env:CommonProgramFiles} "Adobe\Adobe Desktop Common\RemoteComponents\UPI\UnifiedPluginInstallerAgent\UnifiedPluginInstallerAgent.exe"
if (Test-Path $Upia) {
  & $Upia /install $Ccx | Out-Host
  if ($LASTEXITCODE -eq 0) {
    Say "Panel installed. Restart Premiere and open Window > UXP Plugins > Claude Panel."
  } else {
    Warn "Adobe's installer returned code $LASTEXITCODE. Opening the file with Creative Cloud instead."
    Start-Process $Ccx
  }
} else {
  Warn "Adobe's plugin installer was not found. Opening the file with Creative Cloud."
  Start-Process $Ccx
}

# ---------------------------------------------------------------- helper
$wantHelper = $Helper
if (-not $Helper -and -not $NoHelper) {
  Write-Host ""
  Say "The helper is a small program that runs on this computer. It is needed to use your"
  Say "own Claude subscription (PERSONAL USE ONLY), and in both modes it adds silence and"
  Say "shot detection, contact sheets, titles and Whisper transcription."
  $wantHelper = Yes "Install the helper?" $true
}

if ($wantHelper) {
  Step "Checking Node.js"
  $node = Get-Command node -ErrorAction SilentlyContinue
  $nodeOk = $false
  if ($node) {
    $major = [int]((& node --version).TrimStart("v").Split(".")[0])
    $nodeOk = $major -ge 20
  }
  if (-not $nodeOk) {
    if (Get-Command winget -ErrorAction SilentlyContinue) {
      Say "Installing Node.js LTS with winget..."
      winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements | Out-Host
      $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
      $node = Get-Command node -ErrorAction SilentlyContinue
    }
    if (-not $node) {
      Warn "Node.js 20 or later is required. Install the LTS version from https://nodejs.org and run this installer again."
      return
    }
  }
  $NodeExe = (Get-Command node).Source
  Say "Node.js $(& node --version) at $NodeExe"

  Step "Installing the helper"
  Stop-Helper
  $Zip = Join-Path $Temp "helper.zip"
  Invoke-WebRequest "$Base/premiere-claude-panel-helper.zip" -OutFile $Zip
  if (Test-Path (Join-Path $InstallDir "premiere-claude-panel")) {
    Remove-Item (Join-Path $InstallDir "premiere-claude-panel") -Recurse -Force
  }
  New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
  Expand-Archive $Zip -DestinationPath $InstallDir -Force
  Push-Location $HelperDir
  try {
    & npm ci --omit=dev --no-audit --no-fund | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "npm ci failed" }
  } finally {
    Pop-Location
  }

  Install-Ffmpeg
  Install-Whisper

  Write-Host ""
  if (Yes "Will you use subscription mode (your own Claude plan, personal use only)?" $false) {
    Step "Checking the Claude login"
    if (-not (Get-Command claude -ErrorAction SilentlyContinue)) {
      if (Yes "The 'claude' command is not installed. Install it now?" $true) {
        Invoke-RestMethod https://claude.ai/install.ps1 | Invoke-Expression
      }
    }
    Say "If you have not signed in yet, open a new terminal, run 'claude' once and sign in"
    Say "with your Claude account."
  }

  Step "Starting the helper at login"
  $IndexJs = Join-Path $HelperDir "src\index.js"
  $launcher = @"
' Starts the Premiere Claude Panel helper without a console window.
Set shell = CreateObject("WScript.Shell")
shell.Run """$NodeExe"" ""$IndexJs"" --log-file ""$LogFile""", 0, False
"@
  Set-Content -Path $LauncherPath -Value $launcher -Encoding ASCII
  Start-Process wscript.exe -ArgumentList "`"$LauncherPath`""
  Start-Sleep -Seconds 3

  if (Test-Path $ConfigFile) {
    $token = (Get-Content $ConfigFile -Raw | ConvertFrom-Json).token
    Set-Clipboard -Value $token -ErrorAction SilentlyContinue
    Say "Helper is running and will start again when you log in."
    Say "Pairing token (copied to the clipboard): $token"
    Say "The panel normally finds it by itself: Settings > Find automatically > Save."
  } else {
    Warn "The helper did not start. See $LogFile"
  }
}

Remove-Item $Temp -Recurse -Force -ErrorAction SilentlyContinue
Write-Host ""
Write-Host "Done." -ForegroundColor Green
Say "API key mode: open the panel, Settings > paste your Claude API key > Save."
Write-Host ""
