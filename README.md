# Premiere Claude Panel

An open-source **Adobe Premiere Pro UXP plugin** that adds a Claude chat panel inside Premiere. You write what you want in plain language, and Claude reads your timeline and applies the edit directly in your project: markers, importing media, inserting and removing clips, and cutting (on Premiere 27.1+). Every edit is a single undo step.

> 🇹🇷 Premiere Pro içinde Claude sohbet paneli açan açık kaynak bir UXP eklentisi. Panele yazdığın komutları Claude anlayıp doğrudan Premiere'de uygular; her düzenleme tek Ctrl+Z ile geri alınır.

## Status

**MVP (v0.1).** The panel, both connection modes and the tools below are implemented and covered by automated tests that run outside Premiere. Testing on a real Premiere 27.0 install (Windows first, then macOS) is in progress; see the [test checklist](#test-checklist).

## What it can do

| | Premiere feature | Panel | Notes |
|---|---|:---:|---|
| 👀 | Read the project, sequences, tracks, clips, markers, bins | ✅ | Claude inspects the timeline before it edits |
| 🖼️ | See the picture (export still frames) | ✅ | `look_at_frames`, up to 6 frames per call, ~450 tokens each |
| 💡 | Suggestion mode: flags real problems while you edit by hand | ✅ | Optional toggle; read-only, stays quiet when the edit is fine |
| 📍 | Add markers (name, comment, duration, color) | ✅ | Many markers in one undo step |
| 🗑️ | Delete markers | ✅ | Asks you to confirm first |
| 📥 | Import media into a bin | ✅ | Windows and macOS paths, bin created if missing |
| ➕ | Insert clip (ripple) | ✅ | |
| ⤵️ | Overwrite clip | ✅ | |
| ✂️ | Remove clips / ripple delete | ✅ | Asks you to confirm first |
| ⏯️ | Move the playhead | ✅ | |
| 🔪 | Razor cut at times, on all or some tracks | ⏳ 27.1+ | Turns on by itself when Premiere has the API. On 27.0 Claude puts "Cut" markers where you can press Ctrl+K / Cmd+K |
| ↩️ | Undo | ✅ | Each tool call is one Ctrl+Z / Cmd+Z step |
| 🎚️ | Trim clip in/out | 🗺️ | Next phase |
| 📝 | Transcript-based edits (remove silences, chapter markers) | 🗺️ | Premiere transcript API, next phase |
| 🎞️ | Shot detection, contact sheets, silence detection | 🗺️ | Needs ffmpeg through the helper |
| 🔤 | Titles and captions (MOGRT) | 🗺️ | |
| 🎛️ | Rename / mute tracks | 🗺️ | |

✅ available · ⏳ needs a newer Premiere · 🗺️ on the roadmap

## Connection modes

Choose the mode in the panel's **Settings**.

| | API key mode | Subscription mode |
|---|---|---|
| How it connects | The panel calls the Claude API directly | A small Node helper on your computer runs the Claude Agent SDK with your Claude login; the panel talks to it over `ws://127.0.0.1` |
| You need | A Claude API key | A Claude subscription and the `claude` command signed in |
| Billing | Pay per use on your API account | Counts against your subscription limits |
| Extra software | None | Node.js 20+ and the helper |
| Who may use it | Anyone, including distributed or commercial use | **Personal use only** |

> **⚠️ Subscription mode is for personal use only.** It runs on *your own* Claude subscription, on *your own* computer, for *your own* editing. Anthropic's terms require products and services built on the Agent SDK to use API keys, and they do not allow offering claude.ai login or subscription access to other people through a third-party app. If you distribute this plugin, ship it as part of a product or service, or use it commercially on behalf of others, use **API key mode**. The subscription rules have changed several times; check the current [Claude Code legal and compliance page](https://code.claude.com/docs/en/legal-and-compliance) before relying on this mode.

## Requirements

- Adobe Premiere Pro **27.0 or later** (Windows 10/11 or macOS). Razor cutting needs 27.1+.
- **UXP Developer Tools** 2.2+ (from the Creative Cloud app, under All apps) to load the panel.
- API key mode: a Claude API key from the [Claude Console](https://platform.claude.com/).
- Subscription mode: [Node.js](https://nodejs.org/) 20 or later (LTS) and the `claude` command, signed in.

## Installation

### Quick install (recommended)

The installer downloads the latest release, installs the panel with Adobe's plugin installer, and asks whether you also want the subscription helper (personal use). If you say yes, it checks Node.js (installs it with winget / Homebrew when missing), sets up the helper, starts it at login, and the panel finds the pairing token by itself.

**Windows** (PowerShell):

```powershell
irm https://github.com/rivalth/premiere-claude-panel/releases/latest/download/install.ps1 | iex
```

**macOS** (Terminal):

```bash
curl -fsSL https://github.com/rivalth/premiere-claude-panel/releases/latest/download/install.sh | bash
```

Then restart Premiere and open **Window > UXP Plugins > Claude Panel**. For API key mode, paste your key in **Settings**. For subscription mode, choose **Subscription** in Settings, press **Find automatically**, then **Save**.

Prefer to click? Download `premiere-claude-panel.ccx` from the [latest release](https://github.com/rivalth/premiere-claude-panel/releases/latest) and double-click it; Creative Cloud installs the panel.

Uninstall the helper: run the same script with `-Uninstall` (Windows: save it as `install.ps1`, then `.\install.ps1 -Uninstall`) or `bash -s -- --uninstall` (macOS). Remove the panel from Creative Cloud > Stock & Marketplace > Plugins.

### Manual install (developers)

Use this to run the code straight from the repository, for example to change it.

#### Windows

1. **Get the code.** Download this repository as a ZIP from GitHub (Code > Download ZIP) and unzip it, for example to `C:\Tools\premiere-claude-panel`.
2. **Enable developer mode.** Open Creative Cloud > All apps > install **UXP Developer Tools**. Start Premiere, then start UXP Developer Tools **as administrator** and accept "Enable Developer Mode". If it does not stick, create `%CommonProgramFiles%\Adobe\UXP\Developer\settings.json` with `{ "developer": true }`.
3. **Load the panel.** In UXP Developer Tools click **Add Plugin**, pick `plugin\manifest.json`, then **Load**. Open it in Premiere from **Window > UXP Plugins > Claude Panel**.
4. **API key mode:** open **Settings** in the panel, paste your API key, **Save**.
5. **Subscription mode (optional, personal use):**
   ```powershell
   # Install the claude command and sign in once
   irm https://claude.ai/install.ps1 | iex
   claude

   # Start the helper
   cd C:\Tools\premiere-claude-panel\helper
   npm install
   npm start
   ```
   The helper prints a **pairing token**. In the panel open **Settings**, choose **Subscription**, press **Find automatically** (or paste the token), **Save**. The status turns green. Leave the helper window open while you work. The helper only listens on `127.0.0.1`, so Windows Firewall should not prompt.

#### macOS

1. **Get the code.** Download the ZIP from GitHub and unzip it, for example to `~/Tools/premiere-claude-panel`.
2. **Enable developer mode.** Install **UXP Developer Tools** from Creative Cloud > All apps. Start Premiere, then UXP Developer Tools, and accept "Enable Developer Mode" (asks for your password).
3. **Load the panel.** **Add Plugin** > pick `plugin/manifest.json` > **Load**. Open it from **Window > UXP Plugins > Claude Panel**.
4. **API key mode:** **Settings** > paste your API key > **Save**.
5. **Subscription mode (optional, personal use):**
   ```bash
   # Install the claude command and sign in once
   curl -fsSL https://claude.ai/install.sh | bash
   claude

   # Start the helper
   cd ~/Tools/premiere-claude-panel/helper
   npm install
   npm start
   ```
   Paste the printed pairing token into **Settings > Subscription**, then **Save**.

Helper commands: `npm run token` prints the token again, `npm run rotate-token` makes a new one. The helper keeps its settings in `~/.premiere-claude-panel/helper.json` (Windows: `C:\Users\<you>\.premiere-claude-panel\helper.json`); set `PCP_PORT` to use another port than 8765.

## Using it

Open a sequence and write in the panel, for example:

- "Put a red marker every 30 seconds until the end."
- "Import `D:\Footage\broll.mp4` into a bin called B-roll and insert it on V2 at 1:05."
- "Remove the clip that starts at 12 seconds on V1 and close the gap."
- "Look at the first 10 seconds. Is the framing consistent?"
- "Mark the places where we should cut between the two speakers." (27.0: markers; 27.1+: real cuts)

Removing clips and deleting markers always shows a confirmation card first. Every edit is one undo step.

**Suggestion mode.** Tick **Suggestions** in the panel header. When you edit the timeline yourself and stop for a few seconds, Claude checks what changed. Staying quiet is the default: it only speaks up when it observed a concrete problem in the timeline data or the frames (a gap, a flash frame, a duplicated or disabled clip), with the time and track. Otherwise the status bar just shows "✓ Edit looks fine". It only uses read tools in this mode, runs at most once every 90 seconds, and each check is a separate, low-effort request.

## Privacy and security

- The API key is kept in UXP secure storage on your computer and is sent only to `api.anthropic.com`.
- The panel sends Claude only what the tools read: names, times, track layout, and still frames when Claude asks for them with `look_at_frames`. Your media files are never uploaded.
- The helper listens on `127.0.0.1` only, and every connection must present the pairing token. It runs Claude with **no built-in tools** (no shell, no file access); Claude can only call the Premiere tools listed above.

## Troubleshooting

- **"Helper not reachable"**: make sure `npm start` is running and the port in Settings matches the helper. On macOS, if Premiere blocks local WebSocket connections, change `requiredPermissions.network.domains` in `plugin/manifest.json` to `"all"` and reload the plugin.
- **"Claude is not signed in"** (subscription mode): run `claude` once in a terminal and sign in.
- **Razor tools missing**: you are on Premiere 27.0. Claude marks cut points instead; they appear automatically on 27.1+.
- **Debugging**: in UXP Developer Tools use **Debug** next to the plugin to open DevTools.

## Test checklist

Run on Windows first, then macOS:

- [ ] The panel opens, settings are saved, the API key is still there after restarting Premiere
- [ ] API key mode: "put a marker at the playhead" works and one Ctrl+Z / Cmd+Z undoes it
- [ ] Import works from a path with spaces and Turkish characters
- [ ] Insert, overwrite and remove land on the right tracks; razor on 27.1+
- [ ] `look_at_frames` returns a picture that matches the program monitor
- [ ] Subscription mode: the helper starts, the panel pairs, a wrong token is rejected
- [ ] Stopping the helper shows a clear error and the panel reconnects when it comes back
- [ ] Suggestion mode reacts to a manual edit and stays quiet while Claude itself edits

## Releases

Every merge to `main` runs the tests and publishes a GitHub release with the installers and the `.ccx`. The version is bumped automatically from the commit messages since the last release: `#major` or `BREAKING CHANGE` bumps the major version, `feat:` or `#minor` the minor version, anything else the patch version. Put `#skip-release` in the merge commit to skip a release, or start one by hand from the Actions tab with a chosen bump. The version in `plugin/manifest.json` and `helper/package.json` in the repository is only the starting point; the release files carry the released version.

## Development

```
plugin/              UXP panel (plain JavaScript, no build step)
  manifest.json
  index.html, styles.css
  src/tools.js       tool definitions and system prompt, shared with the helper
  src/premiere.js    every Premiere API call (lockedAccess + executeTransaction)
  src/anthropic.js   API key mode: Messages API tool loop
  src/bridge.js      subscription mode: WebSocket client
  src/main.js        chat UI, settings, suggestion mode
  src/i18n.js        English / Turkish UI strings
helper/              Node helper for subscription mode (Agent SDK + WebSocket)
installer/           install.ps1 (Windows) and install.sh (macOS)
scripts/             release packaging and automatic version numbers
tests/               panel smoke test (Chromium with a fake Premiere)
.github/workflows/   CI (tests on Windows, macOS, Linux) and releases
```

- Helper tests: `cd helper && npm test`
- Panel smoke test (needs Playwright): `node tests/panel-smoke.mjs`
- Edit the panel, then press **Reload** in UXP Developer Tools.

Design notes: edits are created inside `project.lockedAccess()` and applied with `project.executeTransaction()` (required since Premiere 26.3); large batches are split into transactions of 50 actions. API key mode uses Claude Opus 5.5 by default (Claude Sonnet 5.5 selectable), strict tool schemas, prompt caching and server-side refusal fallback.

## Contributing

Issues and pull requests are welcome.

## License

[MIT](LICENSE). Not affiliated with or endorsed by Adobe or Anthropic. Premiere Pro is a trademark of Adobe; Claude is a trademark of Anthropic.
