#!/usr/bin/env bash
# Premiere Claude Panel installer for macOS.
#
#   curl -fsSL https://github.com/rivalth/premiere-claude-panel/releases/latest/download/install.sh | bash
#
# 1. Installs the Premiere panel (.ccx) with Adobe's plugin installer.
# 2. Optionally installs the helper program: Node.js check, helper files,
#    npm install, start at login, pairing token. The helper is needed for
#    subscription mode (personal use only) and adds media tools in both modes.
# 3. Optionally installs ffmpeg (silence/shot detection, contact sheets) and
#    Whisper (local transcription) with Homebrew.
#
# Options (pass after "bash -s --" when piping):
#   --helper        install the helper without asking
#   --no-helper     skip the helper
#   --version X.Y.Z install a specific release
#   --uninstall     remove the helper and its login item
set -euo pipefail

REPO="rivalth/premiere-claude-panel"
INSTALL_DIR="$HOME/Library/Application Support/PremiereClaudePanel"
HELPER_DIR="$INSTALL_DIR/premiere-claude-panel/helper"
LOG_FILE="$INSTALL_DIR/helper.log"
LABEL="io.github.rivalth.premiere-claude-helper"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
CONFIG_DIR="$HOME/.premiere-claude-panel"
CONFIG_FILE="$CONFIG_DIR/helper.json"
WHISPER_MODEL="$CONFIG_DIR/models/ggml-large-v3-turbo-q5_0.bin"
WHISPER_MODEL_URL="https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin"
UPIA="/Library/Application Support/Adobe/Adobe Desktop Common/RemoteComponents/UPI/UnifiedPluginInstallerAgent/UnifiedPluginInstallerAgent.app/Contents/MacOS/UnifiedPluginInstallerAgent"

WANT_HELPER=""
VERSION=""
UNINSTALL=""
while [ $# -gt 0 ]; do
  case "$1" in
    --helper) WANT_HELPER="yes" ;;
    --no-helper) WANT_HELPER="no" ;;
    --version) VERSION="$2"; shift ;;
    --uninstall) UNINSTALL="yes" ;;
  esac
  shift
done

say() { printf '  %s\n' "$1"; }
step() { printf '\n\033[36m> %s\033[0m\n' "$1"; }
warn() { printf '  \033[33m! %s\033[0m\n' "$1"; }
ask() {
  # Reads from the terminal even when the script itself is piped into bash.
  local reply=""
  if [ -r /dev/tty ]; then read -r -p "  $1 " reply </dev/tty || true; fi
  printf '%s' "$reply"
}

yes_no() {
  # yes_no "Question?" default(y|n)
  local reply
  reply="$(ask "$1 $([ "$2" = y ] && echo '[Y/n]' || echo '[y/N]')")"
  [ -z "$reply" ] && reply="$2"
  case "$reply" in y|Y|yes|e|E|evet) return 0 ;; *) return 1 ;; esac
}

# set_config key value: adds or replaces a key in helper.json (needs node).
set_config() {
  mkdir -p "$CONFIG_DIR"
  node -e '
    const fs = require("fs"); const [file, key, value] = process.argv.slice(1);
    let c = {}; try { c = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
    c[key] = value; fs.writeFileSync(file, JSON.stringify(c, null, 2), { mode: 0o600 });
  ' "$CONFIG_FILE" "$1" "$2"
}

install_ffmpeg() {
  step "ffmpeg (silence and shot detection, contact sheets)"
  if ! command -v ffmpeg >/dev/null 2>&1; then
    if ! yes_no "ffmpeg is not installed. Install it now with Homebrew?" y; then say "Skipped. The panel works without it."; return; fi
    if ! command -v brew >/dev/null 2>&1; then warn "Homebrew is not installed (https://brew.sh). Install ffmpeg and run this installer again."; return; fi
    brew install ffmpeg || { warn "brew install ffmpeg failed."; return; }
  fi
  set_config ffmpegPath "$(command -v ffmpeg)"
  say "ffmpeg: $(command -v ffmpeg)"
}

install_whisper() {
  step "Whisper (local speech to text, optional)"
  say "Premiere's own transcript is used by default. Whisper runs on this Mac instead"
  say "and needs a one-time download of about 600 MB."
  if ! yes_no "Install Whisper?" n; then say "Skipped."; return; fi
  if ! command -v whisper-cli >/dev/null 2>&1; then
    if ! command -v brew >/dev/null 2>&1; then warn "Homebrew is not installed (https://brew.sh)."; return; fi
    brew install whisper-cpp || { warn "brew install whisper-cpp failed."; return; }
  fi
  if [ ! -f "$WHISPER_MODEL" ]; then
    mkdir -p "$(dirname "$WHISPER_MODEL")"
    say "Downloading the speech model (about 550 MB)..."
    curl -fL --progress-bar "$WHISPER_MODEL_URL" -o "$WHISPER_MODEL.part" && mv "$WHISPER_MODEL.part" "$WHISPER_MODEL"
  fi
  set_config whisperPath "$(command -v whisper-cli)"
  set_config whisperModel "$WHISPER_MODEL"
  say "Whisper: $(command -v whisper-cli)"
}

stop_helper() {
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
}

if [ -n "$UNINSTALL" ]; then
  step "Removing the helper"
  stop_helper
  rm -f "$PLIST"
  rm -rf "$INSTALL_DIR"
  say "Helper removed. Your token file stays in $CONFIG_FILE (delete it if you like)."
  say "To remove the panel: Creative Cloud > Stock & Marketplace > Plugins > Manage plugins."
  exit 0
fi

if [ -n "$VERSION" ]; then
  BASE="https://github.com/$REPO/releases/download/v$VERSION"
else
  BASE="https://github.com/$REPO/releases/latest/download"
fi
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

printf '\nPremiere Claude Panel installer\n'

# ---------------------------------------------------------------- panel
step "Installing the Premiere panel"
CCX="$TMP/premiere-claude-panel.ccx"
curl -fsSL "$BASE/premiere-claude-panel.ccx" -o "$CCX"
if [ -x "$UPIA" ]; then
  if "$UPIA" --install "$CCX"; then
    say "Panel installed. Restart Premiere and open Window > UXP Plugins > Claude Panel."
  else
    warn "Adobe's installer failed. Opening the file with Creative Cloud instead."
    open "$CCX"
  fi
else
  warn "Adobe's plugin installer was not found. Opening the file with Creative Cloud."
  open "$CCX"
fi

# ---------------------------------------------------------------- helper
if [ -z "$WANT_HELPER" ]; then
  echo
  say "The helper is a small program that runs on this Mac. It is needed to use your own"
  say "Claude subscription (PERSONAL USE ONLY), and in both modes it adds silence and shot"
  say "detection, contact sheets, titles and Whisper transcription."
  if yes_no "Install the helper?" y; then WANT_HELPER="yes"; else WANT_HELPER="no"; fi
fi

if [ "$WANT_HELPER" = "yes" ]; then
  step "Checking Node.js"
  NODE_OK=""
  if command -v node >/dev/null 2>&1; then
    MAJOR="$(node --version | sed 's/^v//' | cut -d. -f1)"
    [ "$MAJOR" -ge 20 ] && NODE_OK="yes"
  fi
  if [ -z "$NODE_OK" ]; then
    if command -v brew >/dev/null 2>&1; then
      say "Installing Node.js LTS with Homebrew..."
      brew install node@22
      brew link --overwrite --force node@22 || true
    else
      warn "Node.js 20 or later is required. Install the LTS version from https://nodejs.org and run this installer again."
      exit 1
    fi
  fi
  NODE_BIN="$(command -v node)"
  say "Node.js $(node --version) at $NODE_BIN"

  step "Installing the helper"
  stop_helper
  curl -fsSL "$BASE/premiere-claude-panel-helper.zip" -o "$TMP/helper.zip"
  rm -rf "$INSTALL_DIR/premiere-claude-panel"
  mkdir -p "$INSTALL_DIR"
  unzip -q -o "$TMP/helper.zip" -d "$INSTALL_DIR"
  (cd "$HELPER_DIR" && npm ci --omit=dev --no-audit --no-fund)

  install_ffmpeg
  install_whisper

  echo
  if yes_no "Will you use subscription mode (your own Claude plan, personal use only)?" n; then
    step "Checking the Claude login"
    if ! command -v claude >/dev/null 2>&1; then
      if yes_no "The 'claude' command is not installed. Install it now?" y; then
        curl -fsSL https://claude.ai/install.sh | bash
      fi
    fi
    say "If you have not signed in yet, open a new terminal, run 'claude' once and sign in"
    say "with your Claude account."
  fi

  step "Starting the helper at login"
  mkdir -p "$HOME/Library/LaunchAgents"
  cat >"$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$HELPER_DIR/src/index.js</string>
    <string>--log-file</string>
    <string>$LOG_FILE</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(dirname "$NODE_BIN"):$HOME/.local/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict>
</plist>
PLIST
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  sleep 3

  if [ -f "$CONFIG_FILE" ]; then
    TOKEN="$(sed -n 's/.*"token": *"\([0-9a-f]*\)".*/\1/p' "$CONFIG_FILE")"
    printf '%s' "$TOKEN" | pbcopy || true
    say "Helper is running and will start again when you log in."
    say "Pairing token (copied to the clipboard): $TOKEN"
    say "The panel normally finds it by itself: Settings > Find automatically > Save."
  else
    warn "The helper did not start. See $LOG_FILE"
  fi
fi

printf '\n\033[32mDone.\033[0m\n'
say "API key mode: open the panel, Settings > paste your Claude API key > Save."
echo
