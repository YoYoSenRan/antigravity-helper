import fs from 'node:fs';
import path from 'node:path';
import {
  normalizeChangelogReleases,
  selectPendingChangelog,
  type ChangelogRelease,
} from '../shared/changelog.ts';
import {
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  type ThemeConfig,
  type UpdateCheckMode,
} from '../shared/config.ts';
import {
  APP_BUNDLE_FILES,
  APP_META,
  MANIFEST_FILE_NAME,
  type AppBundleFileName,
  type AppIdentity,
} from '../shared/meta.ts';
import type { UpdateStatusSnapshot } from '../shared/rpc.ts';
import {
  deployFromMemoryBuffers,
  isValidManifest,
  manifestsHaveSameFiles,
  readManifest,
  type AppManifest,
  type DeployResult,
} from './manifest.ts';
import { compareSemver, isNodeVersionSupported, type ResolvedPaths } from './paths.ts';

export type FetchLike = (
  input: string | URL,
  init?: RequestInit
) => Promise<{
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

export interface UpdateCheckResult {
  ok: boolean;
  currentVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  hashChanged: boolean;
  targetTag: string | null;
  releaseUrl: string;
  remoteManifest: AppManifest | null;
  releaseNotes: ChangelogRelease[];
  error?: string;
}

export interface UpdateApplyResult {
  ok: boolean;
  applied: boolean;
  currentVersion: string | null;
  version: string | null;
  previousVersion: string | null;
  backupCreated: boolean;
  releaseUrl: string;
  releaseNotes?: ChangelogRelease[];
  message: string;
  error?: string;
}

export function buildReleaseAssetUrl(
  fileName: string,
  options?: { tag?: string | null; meta?: AppIdentity }
): string {
  const meta = options?.meta ?? APP_META;
  const cleanFile = String(fileName || '').replace(/^\/+/, '');
  const cleanTag = options?.tag ? String(options.tag).trim() : '';
  if (cleanTag) {
    return `${meta.releaseDownloadBaseUrl}/download/${encodeURIComponent(cleanTag)}/${cleanFile}`;
  }
  return `${meta.releaseDownloadBaseUrl}/latest/download/${cleanFile}`;
}

const RE_RELEASE_TAG_PATH = /\/releases\/(?:download|tag)\/([^/?#]+)/i;
const RE_SEMVER_TAG = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

export function extractReleaseTagVersionFromLocation(
  location: string | null | undefined
): string | null {
  if (!location) return null;
  const match = location.match(RE_RELEASE_TAG_PATH);
  if (!match?.[1]) return null;
  let decoded = match[1];
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // Keep raw segment if percent-encoding is malformed.
  }
  const normalized = decoded.trim().replace(/^v/i, '');
  return RE_SEMVER_TAG.test(normalized) ? normalized : null;
}

export async function checkForUpdate(options: {
  paths: ResolvedPaths;
  tag?: string | null;
  preferLightweight?: boolean;
  meta?: AppIdentity;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}): Promise<UpdateCheckResult> {
  const meta = options.meta ?? APP_META;
  const fetchImpl: FetchLike = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const targetTag = options.tag ? String(options.tag).trim() : null;
  const releaseUrl = targetTag
    ? `${meta.releaseDownloadBaseUrl}/tag/${encodeURIComponent(targetTag)}`
    : `${meta.releaseDownloadBaseUrl}/latest`;

  const localManifest = readManifest(options.paths.runtimeDir);
  const currentVersion = localManifest?.version ?? null;

  try {
    const manifestUrl = buildReleaseAssetUrl(MANIFEST_FILE_NAME, { tag: targetTag, meta });

    if (options.preferLightweight && !targetTag && currentVersion !== null) {
      const headRes = await fetchImpl(manifestUrl, {
        method: 'HEAD',
        redirect: 'manual',
        headers: { 'User-Agent': `${meta.appId}-updater` },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (headRes.status >= 300 && headRes.status < 400) {
        const remoteVersion = extractReleaseTagVersionFromLocation(
          headRes.headers?.get('location')
        );
        if (remoteVersion && compareSemver(remoteVersion, currentVersion) <= 0) {
          return {
            ok: true,
            currentVersion,
            latestVersion: remoteVersion,
            updateAvailable: false,
            hashChanged: false,
            targetTag: null,
            releaseUrl,
            remoteManifest: null,
            releaseNotes: [],
          };
        }
      } else if (headRes.status === 404 || headRes.status === 429 || headRes.status >= 500) {
        return {
          ok: false,
          currentVersion,
          latestVersion: null,
          updateAvailable: false,
          hashChanged: false,
          targetTag,
          releaseUrl,
          remoteManifest: null,
          releaseNotes: [],
          error: `Failed to check release redirect (${manifestUrl}): HTTP ${headRes.status}`,
        };
      }
      // Fall through to full GET for higher versions, non-redirect 200 responses, or servers rejecting HEAD.
    }

    const res = await fetchImpl(manifestUrl, {
      headers: { 'User-Agent': `${meta.appId}-updater` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return {
        ok: false,
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        hashChanged: false,
        targetTag,
        releaseUrl,
        remoteManifest: null,
        releaseNotes: [],
        error: `Failed to fetch release manifest (${manifestUrl}): HTTP ${res.status}`,
      };
    }

    const raw = await res.json();
    if (!isValidManifest(raw)) {
      return {
        ok: false,
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        hashChanged: false,
        targetTag,
        releaseUrl,
        remoteManifest: null,
        releaseNotes: [],
        error: 'Remote manifest.json is invalid or missing required bundle hashes.',
      };
    }

    const remoteChangelog = normalizeChangelogReleases(raw.changelog);
    const normalizedManifest: AppManifest =
      remoteChangelog.length > 0
        ? { ...raw, changelog: remoteChangelog }
        : {
            name: raw.name,
            version: raw.version,
            minNodeVersion: raw.minNodeVersion,
            files: raw.files,
          };
    const latestVersion = normalizedManifest.version;
    const cmp = currentVersion ? compareSemver(latestVersion, currentVersion) : 1;
    const hashChanged = !manifestsHaveSameFiles(localManifest, normalizedManifest);
    const updateAvailable = currentVersion === null || cmp > 0;
    const releaseNotes =
      updateAvailable || hashChanged
        ? selectPendingChangelog(remoteChangelog, currentVersion, latestVersion)
        : [];

    return {
      ok: true,
      currentVersion,
      latestVersion,
      updateAvailable,
      hashChanged,
      targetTag,
      releaseUrl,
      remoteManifest: normalizedManifest,
      releaseNotes,
    };
  } catch (err) {
    return {
      ok: false,
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      hashChanged: false,
      targetTag,
      releaseUrl,
      remoteManifest: null,
      releaseNotes: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function applyReleaseUpdate(options: {
  paths: ResolvedPaths;
  tag?: string | null;
  force?: boolean;
  meta?: AppIdentity;
  fetchImpl?: FetchLike;
  nodeVersion?: string;
  timeoutMs?: number;
}): Promise<UpdateApplyResult> {
  const meta = options.meta ?? APP_META;
  const fetchImpl: FetchLike = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const check = await checkForUpdate({
    paths: options.paths,
    tag: options.tag,
    meta,
    fetchImpl,
    timeoutMs,
  });

  if (!check.ok || !check.remoteManifest) {
    return {
      ok: false,
      applied: false,
      currentVersion: check.currentVersion,
      version: null,
      previousVersion: null,
      backupCreated: false,
      releaseUrl: check.releaseUrl,
      message: 'Update check failed.',
      error: check.error || 'Unable to load remote manifest.',
    };
  }

  const remote = check.remoteManifest;
  if (!options.force && !check.updateAvailable && !check.hashChanged) {
    return {
      ok: true,
      applied: false,
      currentVersion: check.currentVersion,
      version: remote.version,
      previousVersion: check.currentVersion,
      backupCreated: false,
      releaseUrl: check.releaseUrl,
      message: `Already up to date (v${remote.version}).`,
    };
  }

  const nodeVer = options.nodeVersion ?? process.versions.node;
  if (!isNodeVersionSupported(nodeVer, remote.minNodeVersion)) {
    return {
      ok: false,
      applied: false,
      currentVersion: check.currentVersion,
      version: remote.version,
      previousVersion: check.currentVersion,
      backupCreated: false,
      releaseUrl: check.releaseUrl,
      message: 'Node.js version too old for this release.',
      error: `Release v${remote.version} requires Node.js >= ${remote.minNodeVersion} (current: v${nodeVer}).`,
    };
  }

  try {
    const pinnedTag =
      options.tag?.trim() ||
      (remote.version ? `v${remote.version.replace(/^v/i, '')}` : undefined);
    const entries = await Promise.all(
      APP_BUNDLE_FILES.map(async (name): Promise<[AppBundleFileName, Buffer]> => {
        const assetUrl = buildReleaseAssetUrl(name, { tag: pinnedTag, meta });
        const res = await fetchImpl(assetUrl, {
          headers: { 'User-Agent': `${meta.appId}-updater` },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) {
          throw new Error(`Failed to download ${name} (${assetUrl}): HTTP ${res.status}`);
        }
        return [name, Buffer.from(await res.arrayBuffer())];
      })
    );

    const buffers = Object.fromEntries(entries) as Record<AppBundleFileName, Buffer>;
    const deployRes: DeployResult = deployFromMemoryBuffers(
      remote,
      buffers,
      options.paths.runtimeDir,
      options.paths.backupDir
    );

    return {
      ok: true,
      applied: true,
      currentVersion: check.currentVersion,
      version: deployRes.version,
      previousVersion: deployRes.previousVersion,
      backupCreated: deployRes.backupCreated,
      releaseUrl: check.releaseUrl,
      ...(check.releaseNotes.length > 0 ? { releaseNotes: check.releaseNotes } : {}),
      message: `Updated to v${deployRes.version}${deployRes.backupCreated ? ' (previous version saved in backup/)' : ''}.`,
    };
  } catch (err) {
    return {
      ok: false,
      applied: false,
      currentVersion: check.currentVersion,
      version: remote.version,
      previousVersion: check.currentVersion,
      backupCreated: false,
      releaseUrl: check.releaseUrl,
      message: 'Update failed; existing installation was kept untouched.',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface PersistedUpdateState {
  lastCheckedAt: number | null;
  lastAttemptAt: number | null;
  currentVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  hashChanged: boolean;
  releaseUrl: string;
  dismissedVersion: string | null;
  releaseNotes?: ChangelogRelease[];
}

const DEFAULT_STARTUP_CHECK_DELAY_MS = 20_000;
const DEFAULT_ERROR_BACKOFF_MS = AUTO_UPDATE_CHECK_INTERVAL_MS;
const DEFAULT_SILENT_COOLDOWN_MS = 60 * 1000;
const DEFAULT_ATTACH_COOLDOWN_MS = 5 * 60 * 1000;
const DEFAULT_ATTACH_SETTLE_DELAY_MS = 2_000;
const MAX_SCHEDULER_SLEEP_MS = 30 * 60 * 1000;

function parseOptionalTimestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
}

function parseOptionalVersion(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function readUpdateState(filePath: string): PersistedUpdateState | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const releaseNotes = normalizeChangelogReleases(raw.releaseNotes);
    return {
      lastCheckedAt: parseOptionalTimestamp(raw.lastCheckedAt),
      lastAttemptAt: parseOptionalTimestamp(raw.lastAttemptAt),
      currentVersion: parseOptionalVersion(raw.currentVersion),
      latestVersion: parseOptionalVersion(raw.latestVersion),
      updateAvailable: raw.updateAvailable === true,
      hashChanged: raw.hashChanged === true,
      releaseUrl:
        typeof raw.releaseUrl === 'string' && raw.releaseUrl.trim()
          ? raw.releaseUrl.trim()
          : `${APP_META.releaseDownloadBaseUrl}/latest`,
      dismissedVersion: parseOptionalVersion(raw.dismissedVersion),
      ...(releaseNotes.length > 0 ? { releaseNotes } : {}),
    };
  } catch {
    return null;
  }
}

export function writeUpdateState(filePath: string, state: PersistedUpdateState): void {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(tmpPath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failures.
    }
    // Best-effort state persistence; never crash daemon on disk error.
  }
}

/**
 * Reconciles persisted check state against the live installed runtime version so CLI upgrades
 * or rollbacks never leave stale "update available" badges behind.
 */
export function toUpdateStatusSnapshot(
  state: PersistedUpdateState | null,
  installedVersion: string | null
): UpdateStatusSnapshot | null {
  if (!state || (!state.lastCheckedAt && !state.latestVersion)) return null;

  const currentVersion = installedVersion ?? state.currentVersion;
  let updateAvailable = state.updateAvailable;
  let hashChanged = state.hashChanged;
  let dismissedVersion = state.dismissedVersion;

  if (installedVersion && state.latestVersion) {
    const cmp = compareSemver(state.latestVersion, installedVersion);
    if (state.currentVersion !== installedVersion) {
      updateAvailable = cmp > 0;
      hashChanged = false;
    } else if (cmp <= 0) {
      updateAvailable = false;
    }
    if (!updateAvailable && !hashChanged) {
      dismissedVersion = null;
    }
  }

  const releaseNotes =
    updateAvailable || hashChanged
      ? selectPendingChangelog(state.releaseNotes, currentVersion, state.latestVersion)
      : [];

  return {
    currentVersion,
    latestVersion: state.latestVersion,
    updateAvailable,
    hashChanged,
    releaseUrl: state.releaseUrl,
    checkedAt: state.lastCheckedAt,
    dismissedVersion,
    ...(releaseNotes.length > 0 ? { releaseNotes } : {}),
  };
}

/**
 * Computes when the next automatic check is due (ms from nowMs), or null when mode is manual.
 * Enforces an error backoff floor after failed attempts to prevent retry storms.
 */
export function computeNextAutoCheckDelayMs(options: {
  mode: UpdateCheckMode;
  state: PersistedUpdateState | null;
  nowMs: number;
  isInitialSchedule?: boolean;
  intervalMs?: number;
  startupDelayMs?: number;
  errorBackoffMs?: number;
}): number | null {
  if (options.mode !== 'auto') return null;

  const intervalMs = options.intervalMs ?? AUTO_UPDATE_CHECK_INTERVAL_MS;
  const startupDelayMs = options.startupDelayMs ?? DEFAULT_STARTUP_CHECK_DELAY_MS;
  const errorBackoffMs = Math.min(intervalMs, options.errorBackoffMs ?? DEFAULT_ERROR_BACKOFF_MS);
  const { state, nowMs } = options;

  let nextDueAt: number;
  if (state?.lastCheckedAt) {
    nextDueAt = state.lastCheckedAt + intervalMs;
  } else {
    nextDueAt = nowMs + (options.isInitialSchedule ? startupDelayMs : 0);
  }

  if (state?.lastAttemptAt && (!state.lastCheckedAt || state.lastAttemptAt > state.lastCheckedAt)) {
    nextDueAt = Math.max(nextDueAt, state.lastAttemptAt + errorBackoffMs);
  }

  const remaining = nextDueAt - nowMs;
  if (remaining <= 0) {
    return options.isInitialSchedule ? startupDelayMs : 0;
  }
  return remaining;
}

export interface UpdateCoordinatorOptions {
  getConfig: () => ThemeConfig;
  getPaths: () => ResolvedPaths;
  onStatusChanged?: (status: UpdateStatusSnapshot | null) => void;
  log?: (message: string) => void;
  fetchImpl?: FetchLike;
  meta?: AppIdentity;
  now?: () => number;
  intervalMs?: number;
  startupDelayMs?: number;
  errorBackoffMs?: number;
  silentCooldownMs?: number;
  attachCooldownMs?: number;
  attachDelayMs?: number;
  maxSleepMs?: number;
}

export type UpdateCheckSource = 'manual' | 'auto' | 'silent';

export interface UpdateCoordinator {
  getSnapshot: () => UpdateStatusSnapshot | null;
  checkNow: (opts?: { tag?: string; source?: UpdateCheckSource }) => Promise<
    UpdateCheckResult & { checkedAt: number | null; dismissedVersion: string | null }
  >;
  notifyClientAttached: () => void;
  dismiss: (version?: string) => UpdateStatusSnapshot | null;
  recordApplied: (newVersion: string | null) => UpdateStatusSnapshot | null;
  recordRolledBack: (restoredVersion: string | null) => UpdateStatusSnapshot | null;
  start: () => void;
  reschedule: () => void;
  stop: () => void;
}

/**
 * Daemon-side single-flight update coordinator managing persisted state, scheduled checks,
 * attach-triggered checks, settings-open silent checks, version-scoped dismissal, and broadcasts.
 */
export function createUpdateCoordinator(options: UpdateCoordinatorOptions): UpdateCoordinator {
  const log = options.log ?? (() => {});
  const nowFn = options.now ?? (() => Date.now());
  const maxSleepMs = options.maxSleepMs ?? MAX_SCHEDULER_SLEEP_MS;
  const silentCooldownMs = options.silentCooldownMs ?? DEFAULT_SILENT_COOLDOWN_MS;
  const attachCooldownMs = options.attachCooldownMs ?? DEFAULT_ATTACH_COOLDOWN_MS;
  const attachDelayMs = options.attachDelayMs ?? DEFAULT_ATTACH_SETTLE_DELAY_MS;

  let stopped = false;
  let started = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let attachTimer: ReturnType<typeof setTimeout> | null = null;
  let lastMemCheckedAt: number | null = null;
  let lastMemAttemptAt: number | null = null;
  let inFlightLatest: Promise<
    UpdateCheckResult & { checkedAt: number | null; dismissedVersion: string | null }
  > | null = null;

  const readInstalledVersion = (paths: ResolvedPaths): string | null =>
    readManifest(paths.runtimeDir)?.version ?? null;

  const loadState = (): PersistedUpdateState | null =>
    readUpdateState(options.getPaths().updateStateFile);

  const readEffectiveState = (paths: ResolvedPaths): PersistedUpdateState | null => {
    const disk = readUpdateState(paths.updateStateFile);
    if (!disk && lastMemCheckedAt === null && lastMemAttemptAt === null) return null;
    const mergedCheckedAt = Math.max(disk?.lastCheckedAt ?? 0, lastMemCheckedAt ?? 0) || null;
    const mergedAttemptAt = Math.max(disk?.lastAttemptAt ?? 0, lastMemAttemptAt ?? 0) || null;
    if (disk) {
      return {
        ...disk,
        lastCheckedAt: mergedCheckedAt,
        lastAttemptAt: mergedAttemptAt,
      };
    }
    return {
      lastCheckedAt: mergedCheckedAt,
      lastAttemptAt: mergedAttemptAt,
      currentVersion: readInstalledVersion(paths),
      latestVersion: null,
      updateAvailable: false,
      hashChanged: false,
      releaseUrl: `${(options.meta ?? APP_META).releaseDownloadBaseUrl}/latest`,
      dismissedVersion: null,
    };
  };

  const getLastTouchAt = (state: PersistedUpdateState | null): number =>
    Math.max(state?.lastCheckedAt ?? 0, state?.lastAttemptAt ?? 0);

  const getSnapshot = (): UpdateStatusSnapshot | null => {
    const paths = options.getPaths();
    return toUpdateStatusSnapshot(readUpdateState(paths.updateStateFile), readInstalledVersion(paths));
  };

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const clearAttachTimer = () => {
    if (attachTimer !== null) {
      clearTimeout(attachTimer);
      attachTimer = null;
    }
  };

  const scheduleNext = (isInitialSchedule: boolean) => {
    clearTimer();
    if (stopped || !started) return;

    const config = options.getConfig();
    if (!config.enabled || config.updates.mode !== 'auto') {
      clearAttachTimer();
      return;
    }

    const paths = options.getPaths();
    // Only auto-check for real installed runtimes (skip un-installed local dev builds).
    if (!readInstalledVersion(paths)) return;

    const delay = computeNextAutoCheckDelayMs({
      mode: config.updates.mode,
      state: readEffectiveState(paths),
      nowMs: nowFn(),
      isInitialSchedule,
      intervalMs: options.intervalMs,
      startupDelayMs: options.startupDelayMs,
      errorBackoffMs: options.errorBackoffMs,
    });
    if (delay === null) return;

    // Cap single sleep so macOS sleep/wake stays accurate against wall-clock time.
    const sleepMs = Math.min(delay, maxSleepMs);
    timer = setTimeout(() => {
      timer = null;
      if (stopped || !started) return;

      const latestCfg = options.getConfig();
      const latestPaths = options.getPaths();
      if (!latestCfg.enabled || latestCfg.updates.mode !== 'auto') return;
      if (!readInstalledVersion(latestPaths)) return;

      const dueNow = computeNextAutoCheckDelayMs({
        mode: latestCfg.updates.mode,
        state: readEffectiveState(latestPaths),
        nowMs: nowFn(),
        isInitialSchedule: false,
        intervalMs: options.intervalMs,
        startupDelayMs: options.startupDelayMs,
        errorBackoffMs: options.errorBackoffMs,
      });
      if (dueNow === null) return;
      if (dueNow > 0) {
        scheduleNext(false);
        return;
      }

      void checkNow({ source: 'auto' }).finally(() => {
        if (!stopped && started) {
          scheduleNext(false);
        }
      });
    }, sleepMs);
  };

  const runCheck = async (
    tag: string | undefined,
    source: UpdateCheckSource
  ): Promise<UpdateCheckResult & { checkedAt: number | null; dismissedVersion: string | null }> => {
    const paths = options.getPaths();
    const prevBefore = readUpdateState(paths.updateStateFile);
    const hasSameVersionHashDiff = Boolean(prevBefore?.hashChanged && !prevBefore?.updateAvailable);
    const res = await checkForUpdate({
      paths,
      tag,
      preferLightweight: (source === 'auto' || source === 'silent') && !hasSameVersionHashDiff,
      meta: options.meta,
      fetchImpl: options.fetchImpl,
    });

    const prev = readUpdateState(paths.updateStateFile);
    const ts = nowFn();

    if (tag) {
      return {
        ...res,
        checkedAt: res.ok ? ts : (prev?.lastCheckedAt ?? null),
        dismissedVersion: prev?.dismissedVersion ?? null,
      };
    }

    if (res.ok) {
      lastMemCheckedAt = ts;
      lastMemAttemptAt = ts;
      const dismissedVersion =
        prev?.dismissedVersion && res.latestVersion && prev.dismissedVersion === res.latestVersion
          ? prev.dismissedVersion
          : null;
      const nextState: PersistedUpdateState = {
        lastCheckedAt: ts,
        lastAttemptAt: ts,
        currentVersion: res.currentVersion,
        latestVersion: res.latestVersion,
        updateAvailable: res.updateAvailable,
        hashChanged: res.hashChanged,
        releaseUrl: res.releaseUrl,
        dismissedVersion,
        ...(res.releaseNotes.length > 0 ? { releaseNotes: res.releaseNotes } : {}),
      };
      writeUpdateState(paths.updateStateFile, nextState);
      const snapshot = toUpdateStatusSnapshot(nextState, readInstalledVersion(paths));
      options.onStatusChanged?.(snapshot);
      if (source !== 'manual' && (res.updateAvailable || res.hashChanged)) {
        log(`Update available: v${res.latestVersion} (installed: ${res.currentVersion ?? 'none'})`);
      }
      if (started && !stopped) {
        scheduleNext(false);
      }
      return {
        ...res,
        checkedAt: ts,
        dismissedVersion,
      };
    }

    lastMemAttemptAt = ts;
    const failedState: PersistedUpdateState = {
      lastCheckedAt: prev?.lastCheckedAt ?? null,
      lastAttemptAt: ts,
      currentVersion: res.currentVersion ?? prev?.currentVersion ?? null,
      latestVersion: prev?.latestVersion ?? null,
      updateAvailable: prev?.updateAvailable ?? false,
      hashChanged: prev?.hashChanged ?? false,
      releaseUrl: prev?.releaseUrl ?? res.releaseUrl,
      dismissedVersion: prev?.dismissedVersion ?? null,
      ...(prev?.releaseNotes?.length ? { releaseNotes: prev.releaseNotes } : {}),
    };
    writeUpdateState(paths.updateStateFile, failedState);
    if (source !== 'manual') {
      log(`Background update check failed (will back off): ${res.error || 'unknown error'}`);
    }
    return {
      ...res,
      checkedAt: failedState.lastCheckedAt,
      dismissedVersion: failedState.dismissedVersion,
    };
  };

  const buildCachedResult = (
    paths: ResolvedPaths,
    installedVersion: string | null,
    effective: PersistedUpdateState | null
  ): UpdateCheckResult & { checkedAt: number | null; dismissedVersion: string | null } => {
    const disk = readUpdateState(paths.updateStateFile);
    const snap = toUpdateStatusSnapshot(disk, installedVersion);
    return {
      ok: true,
      currentVersion: snap?.currentVersion ?? installedVersion,
      latestVersion: snap?.latestVersion ?? installedVersion,
      updateAvailable: snap?.updateAvailable ?? false,
      hashChanged: snap?.hashChanged ?? false,
      targetTag: null,
      releaseUrl: snap?.releaseUrl ?? `${(options.meta ?? APP_META).releaseDownloadBaseUrl}/latest`,
      remoteManifest: null,
      releaseNotes: snap?.releaseNotes ?? [],
      checkedAt: snap?.checkedAt ?? effective?.lastCheckedAt ?? null,
      dismissedVersion: snap?.dismissedVersion ?? null,
    };
  };

  const checkNow: UpdateCoordinator['checkNow'] = async (opts) => {
    const tag = opts?.tag?.trim() || undefined;
    const source: UpdateCheckSource = opts?.source ?? 'manual';
    if (!tag) {
      if (inFlightLatest) return inFlightLatest;
      if (source === 'silent') {
        const paths = options.getPaths();
        const installedVersion = readInstalledVersion(paths);
        const effective = readEffectiveState(paths);
        if (!installedVersion) {
          return buildCachedResult(paths, null, effective);
        }
        const lastTouch = getLastTouchAt(effective);
        if (lastTouch > 0 && nowFn() - lastTouch < silentCooldownMs) {
          return buildCachedResult(paths, installedVersion, effective);
        }
      }
      const promise = runCheck(undefined, source).finally(() => {
        if (inFlightLatest === promise) inFlightLatest = null;
      });
      inFlightLatest = promise;
      return promise;
    }
    return runCheck(tag, source);
  };

  const notifyClientAttached: UpdateCoordinator['notifyClientAttached'] = () => {
    if (stopped || !started || inFlightLatest || attachTimer !== null) return;
    const config = options.getConfig();
    if (!config.enabled || config.updates.mode !== 'auto') return;
    const paths = options.getPaths();
    if (!readInstalledVersion(paths)) return;
    const lastTouch = getLastTouchAt(readEffectiveState(paths));
    if (lastTouch > 0 && nowFn() - lastTouch < attachCooldownMs) return;

    attachTimer = setTimeout(() => {
      attachTimer = null;
      if (stopped || !started || inFlightLatest) return;
      const latestCfg = options.getConfig();
      if (!latestCfg.enabled || latestCfg.updates.mode !== 'auto') return;
      const latestPaths = options.getPaths();
      if (!readInstalledVersion(latestPaths)) return;
      const latestTouch = getLastTouchAt(readEffectiveState(latestPaths));
      if (latestTouch > 0 && nowFn() - latestTouch < attachCooldownMs) return;
      void checkNow({ source: 'auto' }).finally(() => {
        if (!stopped && started) {
          scheduleNext(false);
        }
      });
    }, attachDelayMs);
  };

  const dismiss: UpdateCoordinator['dismiss'] = (version) => {
    const paths = options.getPaths();
    const prev = loadState();
    const targetVersion = parseOptionalVersion(version) ?? prev?.latestVersion ?? null;
    if (!prev || !targetVersion) {
      return getSnapshot();
    }
    const nextState: PersistedUpdateState = {
      ...prev,
      dismissedVersion: targetVersion,
    };
    writeUpdateState(paths.updateStateFile, nextState);
    const snapshot = toUpdateStatusSnapshot(nextState, readInstalledVersion(paths));
    options.onStatusChanged?.(snapshot);
    return snapshot;
  };

  const recordApplied: UpdateCoordinator['recordApplied'] = (newVersion) => {
    const paths = options.getPaths();
    const prev = loadState();
    const ts = nowFn();
    const installed = newVersion ?? readInstalledVersion(paths);
    const nextState: PersistedUpdateState = {
      lastCheckedAt: prev?.lastCheckedAt ?? ts,
      lastAttemptAt: ts,
      currentVersion: installed,
      latestVersion: installed ?? prev?.latestVersion ?? null,
      updateAvailable: false,
      hashChanged: false,
      releaseUrl: prev?.releaseUrl ?? `${(options.meta ?? APP_META).releaseDownloadBaseUrl}/latest`,
      dismissedVersion: null,
    };
    writeUpdateState(paths.updateStateFile, nextState);
    const snapshot = toUpdateStatusSnapshot(nextState, installed);
    options.onStatusChanged?.(snapshot);
    return snapshot;
  };

  const recordRolledBack: UpdateCoordinator['recordRolledBack'] = (restoredVersion) => {
    const paths = options.getPaths();
    const prev = loadState();
    const installed = restoredVersion ?? readInstalledVersion(paths);
    if (!prev) {
      options.onStatusChanged?.(null);
      return null;
    }
    const latestVersion = prev.latestVersion;
    const updateAvailable = Boolean(
      installed && latestVersion && compareSemver(latestVersion, installed) > 0
    );
    const nextState: PersistedUpdateState = {
      ...prev,
      currentVersion: installed,
      updateAvailable,
      hashChanged: false,
      dismissedVersion: updateAvailable ? prev.dismissedVersion : null,
    };
    writeUpdateState(paths.updateStateFile, nextState);
    const snapshot = toUpdateStatusSnapshot(nextState, installed);
    options.onStatusChanged?.(snapshot);
    return snapshot;
  };

  return {
    getSnapshot,
    checkNow,
    notifyClientAttached,
    dismiss,
    recordApplied,
    recordRolledBack,
    start() {
      if (stopped || started) return;
      started = true;
      scheduleNext(true);
    },
    reschedule() {
      if (stopped || !started) return;
      scheduleNext(false);
    },
    stop() {
      stopped = true;
      started = false;
      clearTimer();
      clearAttachTimer();
    },
  };
}
