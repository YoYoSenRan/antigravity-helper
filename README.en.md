# Antigravity Helper

[简体中文](README.md) | **English**

A local desktop companion for Antigravity that adds live context and quota tracking, task progress, local usage analytics, Simplified Chinese localization, and custom appearance tools.

> No app-bundle patching · No request interception · Zero runtime dependencies · Native Settings integration · Clean one-command uninstall

![Antigravity Helper overview: composer context & 5h/7d quota hover card, live task progress, and session stats](docs/assets/en/toolbar-card.png)

## Why Install It

If you use Antigravity heavily every day, a few small blind spots add up fast: you cannot see how close context is to full, checking 5-hour or 7-day quota means leaving your chat, long tool runs give little visibility into step timings, sudden slowdowns are hard to trace back to cache drops, and taking a clean screenshot requires manually hiding project names.

Antigravity Helper addresses those day-to-day gaps without getting in the way:

1. **Know where you stand before sending**: A compact status pill in the composer bar shows context usage, 5h / 7d remaining quota, speed (`tok/s`), and cache hit rate, with hover details for reset countdowns and USD / CNY cost estimates.
2. **Track long turns and subagents**: A live Task Progress block in the Overview panel lists current-turn tool steps and durations alongside session totals and a live sidebar timer.
3. **Review usage and diagnose slowdowns**: Inspect a 52-week activity heatmap on Home, browse cross-session requests and cache drops in Session Call Logs, and check rendering overhead in App Performance.
4. **Customize when you want**: Toggle Simplified Chinese UI, upload a custom wallpaper, blur project and account names for screenshots, or right-click for quick slash commands—all styled to match Antigravity's native light and dark themes.

## Safety & Reversibility

- **Leaves the app untouched**: A local Node.js daemon attaches over Chrome DevTools Protocol (CDP). It never modifies `Antigravity.app` or `Antigravity.exe`.
- **Read-only local telemetry**: Analytics read only in-memory UI state and local read-only SQLite conversation databases. Model requests are never proxied or altered.
- **Clean removal**: Flip off the master toggle in Settings or run `uninstall` to immediately strip injected DOM/CSS, stop the daemon, and restore any patched shortcuts.

## Quick Install

Requires **Node.js `>= 22.13.0`** and the **Antigravity desktop app**.

> Platform status: macOS is real-device verified. Windows and Linux background services and shortcut patching are implemented and verified in GitHub Actions CI; real-device feedback is welcome.

### One-line Install (Recommended)

Downloads prebuilt bundles from GitHub Releases, verifies SHA-256 checksums, and displays step-by-step progress with guided error recovery—no git clone or pnpm needed:

```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/YoYoSenRan/antigravity-helper/main/install.mjs | node
```

```powershell
# Windows PowerShell
irm https://raw.githubusercontent.com/YoYoSenRan/antigravity-helper/main/install.mjs | node
```

Run `doctor` afterward to verify installation and CDP connectivity:

```bash
# macOS / Linux
node ~/.antigravity-helper/runtime/cli.mjs doctor

# Windows PowerShell
node "$HOME\.antigravity-helper\runtime\cli.mjs" doctor
```

**Activating after first install**: Antigravity `2.33.0+` disables its debugging port by default and needs `--remote-debugging-port=0`. If Antigravity was already open during install, quit and reopen it once (or run `cli.mjs relaunch` when idle). After that, normal launches attach automatically:

- **macOS**: By default, the daemon adds the debug flag automatically during cold starts with no extra icon needed. Prefer a standalone launcher with zero relaunch flash? Pass `--with-launcher --no-auto-relaunch` to generate `Antigravity (Antigravity Helper).app` in `~/Applications/`.
- **Windows / Linux**: `install` patches existing Antigravity shortcuts (`.lnk` / `.desktop`) with `--remote-debugging-port=0` and restores them cleanly on `uninstall`.

<details>
<summary>More install options: AI agent install / build from source / installer flags</summary>

#### Install with an AI Agent

Send this prompt to Antigravity, Claude Code, Codex, or Cursor:

> Follow `SKILL.md` in `https://github.com/YoYoSenRan/antigravity-helper` to install `antigravity-helper` via `install.mjs` from GitHub Releases (fall back to building from source if Releases are unreachable), verify with `doctor`, and do not force-relaunch the host window if you are running inside Antigravity.

#### Build from Source (requires pnpm `>= 10`)

```bash
git clone https://github.com/YoYoSenRan/antigravity-helper.git
cd antigravity-helper
pnpm install
pnpm build
node dist/cli.mjs install
```

Bundles are copied to `~/.antigravity-helper/runtime/` to run independently, so the cloned repository can be deleted afterward.

#### Passing Installer Flags (e.g. standalone macOS `.app` launcher)

```bash
curl -fsSL https://raw.githubusercontent.com/YoYoSenRan/antigravity-helper/main/install.mjs | node - --with-launcher --no-auto-relaunch
```

</details>

## Features

Every module has its own live toggle inside Antigravity's native **Settings** dialog.

### 1. Composer Context, Quota & Cost

- **Status pill**: Sits in the composer bar showing context occupancy, 5h / 7d remaining quota, cache hit rate, and output speed (`tok/s`). Highlights warnings automatically and folds cleanly on narrow windows.
- **Hover details card**: Expands to match the composer width (click to pin) with a 4-bucket token breakdown, TTFT, per-pool usage markers, reset countdowns, local reset timestamps, and quick actions like `/compact`.
- **USD / CNY display**: Estimated costs can be shown in USD or CNY with automatic daily rate sync or a manual fixed rate.

### 2. Task Progress, Session Stats & Privacy Blur

- **Live Task Progress**: Appears inside the right-hand Overview panel with current-turn tool calls, statuses, and per-step timings; toggleable from **Customize Sections**.
- **Session stats & subagent metrics**: Collapsible session totals in Overview plus enriched sidebar hover cards showing cumulative tokens, cache hit rate, estimated cost, speed, TTFT, and thinking/response split; subagent rows display context occupancy and model badges.
- **Live timer & privacy masking**: Tracks elapsed run time beside active chats in the sidebar (frozen on the unread dot until viewed), and lets you independently blur project names (with account info) and conversation titles before taking screenshots.

### 3. Home Activity, Call Logs & App Performance

- **Home activity panel**: Shows recent local intensity, streaks, a 52-week calendar, hourly rhythm heatmap, and model stability right on the Home screen.
- **Session Call Logs**: A dedicated sidebar view powered by incremental local SQLite caching with cross-session request history, cache-drop detection, a 12-week heatmap, speed trends, and a token breakdown drawer that jumps straight to the source session.
- **App Performance**: Inspects renderer memory and frame overhead with an optional **Reduce Visual Effects** toggle for long conversations (zero background polling while closed).

![Home activity panel and 52-week calendar heatmap](docs/assets/en/home.png)

![Session Call Logs overview: 12-week heatmap, speed trend, and model breakdown](docs/assets/en/monitor-overview.png)

<details>
<summary>Expand to view: cross-session request table and cache-drop breakdown drawer</summary>

![Session Call Logs request table and cache-drop breakdown drawer](docs/assets/en/monitor-requests.png)

</details>

### 4. Localization, Appearance, Companion & Shortcuts

- **Simplified Chinese UI (on by default)**: Enabled out of the box with 2,400+ dictionary entries and dynamic templates while automatically skipping code blocks, terminals, chat prose, and file paths; toggle off in Settings to switch back to English, or override entries via `~/.antigravity-helper/i18n.override.json`.
- **Theme sync & wallpapers**: Follows `auto` / `light` / `dark` appearance; supports local `JPG`, `PNG`, `WebP`, `GIF`, and `AVIF` wallpapers for the chat area or full window with opacity, blur, scrim, fit mode, and hold-to-peek preview.
- **Composer pixel companion (on by default)**: Low-chroma pixel companion along the composer top edge reacting to thinking, streaming, tool execution, and approval states, with 4 palettes, 1–3 squad members, dock/patrol movement, click/drag interactions, and a late-night coffee easter egg (can be turned off in Settings).
- **Right-click slash menu**: Right-click the status pill or empty conversation areas to trigger 10 common slash commands (`/compact`, `/plan`, `/learn`, `/boost`, `/goal`, etc.). Hold `Shift + Right-click` for the native menu.

![Composer pixel companion and status pill](docs/assets/en/pet.gif)

![Plugin settings integrated into Antigravity's native Settings dialog](docs/assets/en/settings.png)

## Update, Rollback & Uninstall

You can check for updates, upgrade, or roll back directly inside Antigravity Settings, or use the CLI (on Windows PowerShell, use `"$HOME\.antigravity-helper\runtime\cli.mjs"`):

```bash
# Check or apply a SHA-256 verified update (preserves config.json, backs up previous version)
node ~/.antigravity-helper/runtime/cli.mjs update --check
node ~/.antigravity-helper/runtime/cli.mjs update

# Restore the previous version
node ~/.antigravity-helper/runtime/cli.mjs rollback

# Uninstall (cleans live pages, stops service, restores shortcuts, keeps config.json)
node ~/.antigravity-helper/runtime/cli.mjs uninstall

# Full uninstall including config.json and uploaded wallpapers
node ~/.antigravity-helper/runtime/cli.mjs uninstall --purge
```

## Reference & Development

Most settings can be changed directly in the UI. Expand the sections below if you want to edit `config.json` manually or develop locally.

<details>
<summary>Full config.json reference</summary>

Stored at `~/.antigravity-helper/config.json` (auto-created on first run, hot-reloaded on save):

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
    "scrim": 0.45,
    "replyCard": true,
    "surfaceOpacity": 0.68
  },
  "pet": {
    "enabled": true,
    "preset": "clay",
    "motion": "dock",
    "companions": "trio",
    "glow": true,
    "toast": true,
    "interact": true,
    "nightEaster": true
  },
  "i18n": {
    "enabled": true
  },
  "currency": {
    "code": "usd",
    "cnyRate": 7.2,
    "rateSource": "auto",
    "rateUpdatedAt": null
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
    "maskProjectNames": false,
    "maskConversationTitles": false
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
  "perf": {
    "enabled": true,
    "reduceVisualEffects": false
  },
  "updates": {
    "mode": "auto"
  },
  "cdp": {
    "portFile": "",
    "fallbackPort": 9222,
    "autoRelaunch": true
  }
}
```

1. `enabled`: Master toggle. Setting to `false` stops injection and restores live pages.
2. `theme`: Theme sync toggle and mode (`auto`, `light`, `dark`).
3. `wallpaper`: Background image scope (`chat` / `window`), fit (`cover` / `contain` / `fill` / `tile` / `none`), opacity, blur, scrim, AI reply cards toggle (`replyCard`), and panel opacity (`surfaceOpacity`).
4. `pet`: Companion toggle, palette (`clay` / `oat` / `mist` / `slate`), movement (`dock` / `walk`), squad size (`solo` / `duo` / `trio`), glow, toasts, interactions, and late-night easter egg.
5. `i18n.enabled`: Simplified Chinese UI toggle; override entries in `~/.antigravity-helper/i18n.override.json` as `{ "English": "中文" }`.
6. `currency`: Cost currency (`usd` / `cny`), exchange rate, and rate sync mode (`auto` / `manual`).
7. `toolbar`: Composer status pill and hover card sub-toggles.
8. `menu.enabled`: Right-click slash command menu toggle.
9. `sidebar`: Sidebar working timer, Overview session stats (`overviewStats`), hover stats (`hoverStats`), project name blur (`maskProjectNames`), and conversation title blur (`maskConversationTitles`).
10. `overview.progress`: Live Task Progress section inside Overview.
11. `home.enabled` / `monitor.enabled`: Home intensity panel and Session Call Logs view toggles.
12. `perf`: App Performance view (`enabled`) and lightweight rendering reduction (`reduceVisualEffects`).
13. `updates.mode`: Release update check mode (`auto` / `manual`).
14. `cdp`: Custom `DevToolsActivePort` path, fallback port, and cold-start auto-relaunch toggle.

</details>

<details>
<summary>Runtime directory layout & notes</summary>

```text
~/.antigravity-helper/
  config.json         # User configuration (preserved across upgrades and default uninstall)
  i18n.override.json  # Optional Chinese dictionary overrides (hot-reloaded on save)
  daemon.log          # Windows / Linux daemon log (macOS uses ~/Library/Logs/antigravity-helper.log)
  wallpaper/          # Uploaded wallpaper asset and meta.json
  runtime/            # Active 4 prebuilt bundles and manifest.json
  backup/             # Previous release backup for rollback
  state/              # daemon.pid, Windows .vbs launcher, update state, and local caches
```

Notes:

1. Avoid running multiple CDP UI injectors at the same time to prevent DOM or CSS conflicts.
2. On macOS 13+, registering the `LaunchAgent` triggers the standard "Background Items Added" system notification.
3. If you manage Node with `nvm` or `fnm` and later delete the version bound during install, re-run `install` to refresh the background service path.
4. On Windows, if security software blocks `.vbs` execution or scheduled tasks, run `doctor` to inspect registration status and allow `state\AntigravityHelperDaemon.vbs`.

</details>

<details>
<summary>Local development scripts & source layout</summary>

```bash
pnpm typecheck      # Run TypeScript type checking
pnpm build          # Bundle dist/ and generate dist/manifest.json
pnpm test           # Run all unit tests
pnpm dev            # Watch runtime and daemon sources with live reload and daemon restarts
pnpm doctor         # Check Node version, bundle integrity, service registration, and CDP status
pnpm i18n:extract   # Extract UI strings via AST from local Antigravity frontend assets
pnpm pack:release   # Build release/ assets and offline .tar.gz archive
pnpm release        # Infer semver bump from commits, run checks, and tag a GitHub Release
```

```text
src/
  i18n/       Built-in Simplified Chinese dictionary (zh-CN.json)
  shared/     Cross-target pure logic & contracts (config, rpc, i18n, context, quota, currency, telemetry, progress, home, monitor, perf, pet, wallpaper, settings, etc.)
  runtime/    Injected UI layer (index.ts, host/, features/, toolbar/)
  styles/     Stylesheet entry index.css, theme tokens themes/, and component styles components/
  node/       Daemon services & OS integration (bridge, runner, telemetry, analytics, monitor, perf, currency, wallpaper, updater, relaunch, service, cli-ui, paths, etc.)
  cli/        CLI commands (install / update / rollback / uninstall / relaunch / doctor / config / start / dev)
scripts/      Build, dev watch, AST extraction, packaging, and release scripts
install.mjs   Zero-dependency GitHub Release bootstrap installer (pure ASCII for PowerShell 5.1)
tests/        Cross-platform unit tests and Windows integration tests via node --test
```

To customize the app identifier or home directory name, update `APP_ID` in [src/shared/meta.ts](src/shared/meta.ts) and [package.json](package.json).

</details>
