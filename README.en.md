# antigravity-helper

[简体中文](README.md) | **English**

A native-styled desktop companion for Antigravity, adding context and quota monitoring, local usage analytics, live task progress, themes, wallpapers, Chinese localization, and quick actions.

![antigravity-helper overview: composer context & 5h/7d quota card, live task progress, and session stats](docs/assets/en/toolbar-card.png)

Every injected component inherits the host app's typography, color tokens, icon proportions, and interaction patterns. Under the hood, a local Node.js daemon connects over Chrome DevTools Protocol (CDP) with zero runtime dependencies. It never modifies the installed Antigravity app bundle and never intercepts or alters backend requests.

## Highlights

1. **Native look and feel**: Reuses Antigravity host CSS tokens, font scales, light/dark themes, and micro-interactions so injected modules blend naturally into the interface.
2. **Non-invasive and reversible**: Reads only frontend in-memory state and local read-only conversation databases without patching `Antigravity.app`. Turning off the master switch or uninstalling immediately cleans up all injected styles and DOM nodes.
3. **Built-in settings and self-healing daemon**: Feature toggles, wallpaper uploads, pixel companion styles, and updates live inside Antigravity's native Settings modal and take effect live, backed by a daemon that automatically recovers from disconnects.

## Features

### Composer Toolbar, Context & Quota Monitor

- **Compact status pill**: Sits beside the composer permission button to display context usage, 5h / 7d remaining model quota, output throughput (`tok/s`), and cache hit rate. Automatically highlights high usage, low balance, or low cache hit rates, and collapses gracefully on narrow windows.
- **Hover details card**: Expands to match the composer width with click-to-pin and manual refresh. Shows context occupancy, remaining tokens, 4-bucket token breakdown, TTFT, and per-pool pace markers, reset countdowns, local reset times, and shared model lists.
- **Quick actions**: One-click actions such as `/compact` directly inside the toolbar card.

### Home Activity Panel & Session Call Logs

- **Home intensity panel**: Displays recent local activity, active streaks, a 52-week calendar and hourly rhythm heatmap, and model reliability directly on the new-conversation Home screen.
- **Session Call Logs**: Adds a dedicated **Session Call Logs** view below Customizations in the sidebar, backed by an incremental local SQLite cache. Includes a cross-session request table, cache-drop diagnostics, a 12-week activity heatmap, speed trend, and model breakdown. Clicking any row opens a token breakdown drawer with a one-click jump to the source session.

![Home intensity panel and 52-week activity heatmap](docs/assets/en/home.png)

![Session Call Logs overview: 12-week activity heatmap, speed trend, and model breakdown](docs/assets/en/monitor-overview.png)

<details>
<summary>Expand to view cross-session request table and cache-drop breakdown drawer</summary>

![Session Call Logs request list and cache-drop breakdown drawer](docs/assets/en/monitor-requests.png)

</details>

### Sidebar, Overview Panel & Live Task Progress

- **Live task progress**: Mounts inside the right-hand Overview panel to show current-turn tool calls, status indicators, per-step durations, and optional localized step labels. Can be toggled from the Overview **Customize Sections** menu.
- **Session stats & subagent badges**: Adds a collapsible session stats section at the bottom of the Overview panel and enriches the native sidebar hover card with total tokens, cache hit rate, estimated cost, average speed, TTFT, thinking/answer split, model name, and latest user prompt. Subagent rows in Overview also display context occupancy and compact model badges.
- **Working timer & project name blur**: Shows live elapsed time beside running conversations in the sidebar and freezes the duration beside the unread dot until viewed. Also provides a one-click toggle to blur project names (sidebar, breadcrumb, and Settings) along with the Settings account badge for screenshots or screen sharing.

### Appearance, Wallpaper, Pixel Companion & Localization

- **Theme sync**: Supports `auto`, `light`, and `dark` modes, following the host client and OS appearance while inheriting native theme tokens.
- **Custom background image**: Supports local `JPG`, `PNG`, `WebP`, `GIF`, and `AVIF` uploads (up to 10 MB; 8 MB for GIF) with **Conversation** or **Full window** scope, adjustable fit, opacity, blur, readability scrim, and hold-to-peek preview.
- **Composer pixel companion**: Disabled by default. Renders a low-chroma matte pixel companion along the composer top border reflecting thinking, streaming, tool execution, and approval states, with 4 palettes, solo/duo/trio squads, dock or patrol movement, subtle active glow, mini skits, gaze/click/drag interactions, and a late-night coffee easter egg.
- **Simplified Chinese interface**: Disabled by default and toggleable from Settings. Bundles 2,400+ dictionary entries and dynamic templates, automatically skipping code blocks, terminals, conversation prose, and file paths. Supports live-reloaded overrides via `~/.antigravity-helper/i18n.override.json` and restores English immediately when turned off.

![Composer pixel companion squad and status pill](docs/assets/en/pet.gif)

### Context Menu, Built-in Settings & Online Updates

- **Right-click quick menu**: Right-click the toolbar pill or safe conversation areas to trigger 10 common slash commands (`/compact`, `/learn`, `/btw`, `/plan`, `/grill-me`, `/boost`, `/goal`, `/teamwork`, `/browser`, `/schedule`). Hold `Shift + Right-click` for the native menu.
- **Native Settings integration**: Adds an **Antigravity Helper** entry in Antigravity's Settings sidebar with automatic English/Chinese copy switching and live persistence.
- **Scheduled checks, verified updates & rollback**: Checks GitHub Releases on an `off` / `6h` / `24h` / `7d` schedule, verifies downloads with SHA-256, backs up the previous bundle automatically, and supports one-click rollback from Settings or the CLI.

![Built-in plugin settings integrated into Antigravity's native Settings modal](docs/assets/en/settings.png)

## Requirements

1. Node.js `>= 22.13.0`
2. Antigravity desktop app
3. pnpm `>= 10` (only when building from source)

> Platform status: macOS is real-device verified (`LaunchAgent`, cold-start CDP relay, optional `.app` launcher). Linux (`systemd --user`, `.desktop`) and Windows (`schtasks`, `.lnk`) service and launcher support are implemented and unit-tested, pending real-device verification.

## Quick Install

### Option 1: One-line installer (Recommended)

Downloads prebuilt bundles from the latest GitHub Release, verifies SHA-256 checksums, and installs without cloning the repository or installing pnpm:

```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/YoYoSenRan/antigravity-helper/main/install.mjs | node
node ~/.antigravity-helper/runtime/cli.mjs doctor
```

```powershell
# Windows PowerShell
irm https://raw.githubusercontent.com/YoYoSenRan/antigravity-helper/main/install.mjs | node
node "$HOME\.antigravity-helper\runtime\cli.mjs" doctor
```

Pass installer flags after `node -` (for example, to create a standalone macOS `.app` launcher):

```bash
curl -fsSL https://raw.githubusercontent.com/YoYoSenRan/antigravity-helper/main/install.mjs | node - --with-launcher --no-auto-relaunch
```

### Option 2: Install with an AI Agent

Send this prompt to Antigravity, Claude Code, Codex, or Cursor:

> Follow `SKILL.md` in `https://github.com/YoYoSenRan/antigravity-helper` to install `antigravity-helper` via `install.mjs` from GitHub Releases (fall back to building from source if Releases are unreachable), verify with `doctor`, and do not force-relaunch the host window if you are running inside Antigravity.

### Option 3: Build from source

```bash
git clone https://github.com/YoYoSenRan/antigravity-helper.git
cd antigravity-helper
pnpm install
pnpm build
node dist/cli.mjs install
node ~/.antigravity-helper/runtime/cli.mjs doctor
```

Installed bundles are copied to `~/.antigravity-helper/runtime/`, so the cloned repository can be removed afterward.

## Startup & CDP Debug Port

Antigravity `2.33.0+` disables `DevToolsActivePort` by default and must be started with `--remote-debugging-port=0`:

1. **macOS single-icon mode (default)**: `cdp.autoRelaunch` is enabled by default. When Antigravity cold-starts without a debugging flag within a 12-second window (25 seconds after an app update) and has no active conversation writes in the past 15 seconds, the daemon relaunches it once with `--remote-debugging-port=0`. Active sessions are always exempted.
2. **macOS standalone launcher**: Run `install --with-launcher --no-auto-relaunch` to create `~/Applications/Antigravity (Antigravity Helper).app` without modifying the original `Antigravity.app`.
3. **First-time activation**: If Antigravity is already running without CDP when you install, quit and reopen it once, or run `node ~/.antigravity-helper/runtime/cli.mjs relaunch` when idle.
4. **Linux / Windows**: `install` patches `.desktop` entries or `.lnk` shortcuts automatically and restores them on `uninstall`.

## Runtime Directory Layout

```text
~/.antigravity-helper/
  config.json         # User configuration (preserved across upgrades and default uninstall)
  i18n.override.json  # Optional Chinese dictionary overrides (hot-reloaded on save)
  wallpaper/          # Uploaded wallpaper asset and meta.json
  runtime/            # Active 4 prebuilt bundles and manifest.json
  backup/             # Previous release backup for rollback
  state/              # daemon.pid, relaunch-guard.json, update-state.json, and local analytics caches
```

To customize the default identifier or directory name, update `APP_ID` in [src/shared/meta.ts](src/shared/meta.ts) and [package.json](package.json) to keep paths, service labels, and log filenames aligned.

## Update, Rollback & Uninstall

```bash
# Check for updates or upgrade from GitHub Releases (SHA-256 verified, preserves config.json, backs up previous version)
node ~/.antigravity-helper/runtime/cli.mjs update --check
node ~/.antigravity-helper/runtime/cli.mjs update

# Roll back to the previous version
node ~/.antigravity-helper/runtime/cli.mjs rollback

# Uninstall: clean live UI, stop daemon, and remove runtime / backup / state (preserves config.json)
node ~/.antigravity-helper/runtime/cli.mjs uninstall

# Full uninstall including config.json
node ~/.antigravity-helper/runtime/cli.mjs uninstall --purge
```

## Configuration

Configuration lives at `~/.antigravity-helper/config.json`, is created automatically on first run, and can be edited live from Antigravity's Settings modal:

```json
{
  "enabled": true,
  "theme": {
    "enabled": true,
    "mode": "auto"
  },
  "wallpaper": {
    "enabled": false,
    "scope": "chat",
    "fit": "cover",
    "opacity": 0.28,
    "blurPx": 2,
    "scrim": 0.45
  },
  "pet": {
    "enabled": false,
    "preset": "clay",
    "motion": "dock",
    "companions": "trio",
    "glow": true,
    "toast": true,
    "interact": true,
    "nightEaster": true
  },
  "i18n": {
    "enabled": false
  },
  "toolbar": {
    "enabled": true,
    "context": true,
    "quota": true,
    "showOtherPools": true,
    "actions": true
  },
  "menu": {
    "enabled": true
  },
  "sidebar": {
    "enabled": true,
    "overviewStats": true,
    "hoverStats": true,
    "maskProjectNames": false
  },
  "overview": {
    "progress": true
  },
  "home": {
    "enabled": true
  },
  "monitor": {
    "enabled": true
  },
  "updates": {
    "checkInterval": "24h"
  },
  "cdp": {
    "portFile": "",
    "fallbackPort": 9222,
    "autoRelaunch": true
  }
}
```

1. `enabled`: Master switch. Setting it to `false` stops injection and restores live pages.
2. `theme`: Theme sync toggle and color mode (`auto`, `light`, `dark`).
3. `wallpaper`: Custom background image toggle, display scope (`chat` / `window`), fit mode (`cover` / `contain` / `fill` / `tile` / `none`), opacity, blur, and readability scrim.
4. `pet`: Composer pixel companion toggle, palette preset (`clay` / `oat` / `mist` / `slate`), movement (`dock` / `walk`), squad size (`solo` / `duo` / `trio`), glow, toasts, interactions, and late-night easter egg.
5. `i18n.enabled`: Simplified Chinese UI translation toggle (off by default); customize terms in `i18n.override.json` using `{ "English": "中文" }`.
6. `toolbar`: Composer pill and hover card toggles for context usage, quota, secondary pools, and quick actions.
7. `menu.enabled`: Right-click slash command quick menu toggle.
8. `sidebar`: Sidebar working timer, Overview session stats (`overviewStats`), sidebar hover card stats (`hoverStats`), and project name blur (`maskProjectNames`).
9. `overview.progress`: Live Task Progress section inside the Overview panel (also toggleable in **Customize Sections** alongside `sidebar.overviewStats`).
10. `home.enabled`: Home screen activity intensity panel toggle.
11. `monitor.enabled`: Sidebar Session Call Logs view toggle.
12. `updates.checkInterval`: Automatic GitHub Release check cadence (`off`, `6h`, `24h`, `7d`).
13. `cdp`: Custom `DevToolsActivePort` path, fallback port, and cold-start auto-relaunch switch.

## Local Development

```bash
pnpm typecheck      # Run TypeScript type checking
pnpm build          # Bundle dist/ and generate dist/manifest.json
pnpm test           # Run unit tests
pnpm dev            # Watch runtime and daemon sources with live reload and daemon restarts
pnpm doctor         # Check Node version, bundle integrity, background service, and CDP status
pnpm i18n:extract   # Extract UI strings via AST from local Antigravity frontend assets
pnpm pack:release   # Build release/ assets and offline .tar.gz archive
pnpm release        # Infer semver bump from commits, run checks, and tag a GitHub Release
```

## Source Structure

```text
src/
  i18n/       Built-in Simplified Chinese dictionary (zh-CN.json)
  shared/     Cross-target pure logic & contracts: meta, config, rpc, i18n, context, quota, actions, sidebar, subagents, telemetry, progress, home, monitor, pet, wallpaper, settings
  runtime/    Injected UI layer: entry index.ts, host adapters host/, feature modules features/, and composer toolbar/
  styles/     Stylesheet entry index.css, theme tokens themes/, and component styles components/
  node/       Daemon services: bridge, runner, telemetry, analytics, monitor, wallpaper, updater, relaunch, service, store, manifest, paths
  cli/        CLI commands (install / update / rollback / uninstall / relaunch / doctor / config / start / dev)
scripts/      build.mjs, dev.mjs, extract-i18n.mjs, pack.mjs, and release.mjs
install.mjs   Zero-dependency GitHub Release bootstrap installer
tests/        Unit test suite using node --test
```

## Notes

1. Avoid running other CDP-based UI injectors simultaneously to prevent DOM or CSS conflicts.
2. On macOS 13+, installing the `LaunchAgent` triggers a standard system "Background Items Added" notification.
3. If you manage Node with `nvm` or `fnm` and later remove the version bound during installation, re-run `install` to update the background service binary path.
