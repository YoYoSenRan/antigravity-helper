---
name: antigravity-theme
description: Install, diagnose, update, rollback, configure, or uninstall antigravity-theme (theme sync, Chinese localization, session context usage, quick actions, and 5h/7d quota monitor for Antigravity desktop via CDP) on macOS, Linux, and Windows.
---

# Agent Guide: antigravity-theme

Follow this guide when a user asks you to install, update, verify, rollback, configure, or uninstall `antigravity-theme`.

## 1. Requirements & Runtime Layout

- Minimum Node.js version: `>= 22.13.0`
- Real-device verified platform: macOS (`LaunchAgent`, single-icon cold-start CDP relay, optional `--with-launcher` `.app`)
- Implemented cross-platform support (unit-tested, pending real-device verification): Linux (`systemd --user`, `.desktop`) and Windows (`schtasks`, `.lnk`)
- Installed directory layout (single source of truth in `src/shared/app-meta.ts`):
  - Config: `~/.antigravity-theme/config.json` (controls `enabled`, `theme`, `i18n`, `toolbar`, `cdp`)
  - Optional i18n overrides: `~/.antigravity-theme/i18n.override.json`
  - Active bundles: `~/.antigravity-theme/runtime/` (`cli.mjs`, `daemon.mjs`, `runtime.bundle.js`, `styles.bundle.css`, `manifest.json`)
  - Previous version backup: `~/.antigravity-theme/backup/`
  - Internal state: `~/.antigravity-theme/state/` (`daemon.pid`, `relaunch-guard.json`)
  - Logs: `~/Library/Logs/antigravity-theme.log` on macOS, `~/.antigravity-theme/daemon.log` on Linux/Windows

## 2. Install Workflow

### Preferred: GitHub Release one-line installer (no repo clone or pnpm required)
Downloads `manifest.json` and the 4 prebuilt bundles from the latest GitHub Release, verifies SHA-256 checksums, and runs `cli.mjs install`:

```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/YoYoSenRan/antigravity-theme/main/install.mjs | node
node ~/.antigravity-theme/runtime/cli.mjs doctor
```

```powershell
# Windows PowerShell
irm https://raw.githubusercontent.com/YoYoSenRan/antigravity-theme/main/install.mjs | node
node "$HOME\.antigravity-theme\runtime\cli.mjs" doctor
```

Pass installer flags after `node -`:
```bash
curl -fsSL https://raw.githubusercontent.com/YoYoSenRan/antigravity-theme/main/install.mjs | node - --with-launcher --no-auto-relaunch
```

### Alternative: from GitHub source (when Release assets are unreachable or installing unreleased commits)
```bash
git clone --depth=1 https://github.com/YoYoSenRan/antigravity-theme.git
cd antigravity-theme
pnpm install
pnpm build
node dist/cli.mjs install
node ~/.antigravity-theme/runtime/cli.mjs doctor
```
After `install` succeeds, the cloned source directory can be removed because the background service runs from `~/.antigravity-theme/runtime/`.

Optional flags for `install`:
- `--tag <vX.Y.Z>`: (`install.mjs` only) install a specific GitHub Release tag
- `--with-launcher`: macOS only; creates `~/Applications/Antigravity (Antigravity Theme).app` instead of relying on single-icon cold-start relay
- `--no-auto-relaunch`: sets `cdp.autoRelaunch` to `false` in `~/.antigravity-theme/config.json`
- `--no-service`: deploys bundles without registering OS autostart

## 3. CDP Relaunch Safety Rule

Antigravity `2.33.0+` does not open `DevToolsActivePort` unless started with `--remote-debugging-port=0`.

- **When running inside Antigravity itself**: NEVER run `relaunch --force` during an active conversation turn, because it terminates your own Antigravity host window. Without `--force`, `relaunch` checks for `.db-wal` writes within the last 15 seconds and exits with code `2`. Instead, report that installation is complete and ask the user to quit and reopen Antigravity once after the reply finishes (the cold-start relay attaches `--remote-debugging-port=0` automatically).
- **When running in an external terminal with no active Antigravity turn**: run `node ~/.antigravity-theme/runtime/cli.mjs relaunch` and then re-run `doctor` to confirm `CDP status: reachable`.

## 4. Verification Checklist (`doctor`)

Run:
```bash
node ~/.antigravity-theme/runtime/cli.mjs doctor
```

Confirm:
1. `Node` is `>= 22.13.0` (if `Node warning` mentions `nvm` / `fnm`, inform the user to re-run `install` after switching or deleting that Node version).
2. `Installed app` reports `ok` with the expected version.
3. `Service` reports `installed` and `daemon running`.
4. `CDP status` reports `reachable` with `eligible page targets >= 1`.

## 5. Update, Rollback, and Uninstall

```bash
# Check or apply SHA-256 verified update from GitHub Releases
node ~/.antigravity-theme/runtime/cli.mjs update --check
node ~/.antigravity-theme/runtime/cli.mjs update

# Roll back to ~/.antigravity-theme/backup
node ~/.antigravity-theme/runtime/cli.mjs rollback

# Clean live UI, stop service, and remove runtime files (keeps config.json)
node ~/.antigravity-theme/runtime/cli.mjs uninstall

# Complete removal including config.json
node ~/.antigravity-theme/runtime/cli.mjs uninstall --purge
```
