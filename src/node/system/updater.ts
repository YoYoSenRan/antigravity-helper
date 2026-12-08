import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  normalizeChangelogReleases,
  selectPendingChangelog,
  type ChangelogRelease,
} from '../../shared/core/changelog.ts';
import {
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  type ThemeConfig,
  type UpdateCheckMode,
} from '../../shared/core/config.ts';
import {
  APP_BUNDLE_FILES,
  APP_META,
  MANIFEST_FILE_NAME,
  type AppBundleFileName,
  type AppIdentity,
} from '../../shared/core/meta.ts';
import type { UpdateProgressSnapshot, UpdateStatusSnapshot } from '../../shared/core/rpc.ts';
import {
  deployFromMemoryBuffers,
  isValidManifest,
  manifestsHaveSameFiles,
  readManifest,
  type AppManifest,
  type DeployResult,
} from './manifest.ts';
import { compareSemver, isNodeVersionSupported, type ResolvedPaths } from '../core/paths.ts';

export type FetchLikeResponse = {
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  body?: ReadableStream<Uint8Array> | null;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
};

export type FetchLike = (
  input: string | URL,
  init?: RequestInit
) => Promise<FetchLikeResponse>;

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

const DEFAULT_CHECK_TIMEOUT_MS = 15_000;
const DEFAULT_APPLY_TIMEOUT_MS = 60_000;
const MAX_MANIFEST_TIMEOUT_ON_APPLY_MS = 20_000;
const MAX_TAR_UNCOMPRESSED_BYTES = 16 * 1024 * 1024; // 16 MiB gzip bomb guard
const MAX_DOWNLOAD_ASSET_BYTES = 16 * 1024 * 1024; // 16 MiB stream download guard
const DOWNLOAD_PROGRESS_THROTTLE_MS = 100;
const DOWNLOAD_PROGRESS_MIN_BYTES = 32 * 1024;
const TAR_BLOCK_SIZE = 512;
const BUNDLE_FILE_SET: ReadonlySet<string> = new Set<string>(APP_BUNDLE_FILES);

function parseContentLength(headers?: { get(name: string): string | null }): number | null {
  const raw = headers?.get('content-length');
  if (!raw) return null;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function computeDownloadBarPct(receivedBytes: number, totalBytes: number | null): {
  barPct: number | null;
  downloadPct: number | null;
} {
  if (!totalBytes || totalBytes <= 0) {
    return { barPct: null, downloadPct: null };
  }
  const ratio = Math.max(0, Math.min(1, receivedBytes / totalBytes));
  const downloadPct = Math.round(ratio * 100);
  const barPct = Math.max(4, Math.min(82, Math.round(4 + ratio * 78)));
  return { barPct, downloadPct };
}

async function readResponseBufferWithProgress(
  res: FetchLikeResponse,
  options: {
    assetName: string;
    onChunk?: (receivedBytes: number, totalBytes: number | null, final: boolean) => void;
  }
): Promise<Buffer> {
  const totalBytes = parseContentLength(res.headers);
  if (totalBytes !== null && totalBytes > MAX_DOWNLOAD_ASSET_BYTES) {
    throw new Error(`Release asset "${options.assetName}" exceeds size limit (${totalBytes}B).`);
  }

  const stream = res.body;
  if (stream && typeof stream.getReader === 'function') {
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let receivedBytes = 0;
    let lastEmitAt = 0;
    let lastEmitBytes = 0;

    options.onChunk?.(0, totalBytes, false);
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        receivedBytes += value.byteLength;
        if (receivedBytes > MAX_DOWNLOAD_ASSET_BYTES) {
          await reader.cancel().catch(() => {});
          throw new Error(`Release asset "${options.assetName}" exceeded download size limit.`);
        }
        chunks.push(value);
        const now = Date.now();
        if (
          now - lastEmitAt >= DOWNLOAD_PROGRESS_THROTTLE_MS ||
          receivedBytes - lastEmitBytes >= DOWNLOAD_PROGRESS_MIN_BYTES
        ) {
          lastEmitAt = now;
          lastEmitBytes = receivedBytes;
          options.onChunk?.(receivedBytes, totalBytes, false);
        }
      }
      options.onChunk?.(receivedBytes, totalBytes ?? receivedBytes, true);
      return Buffer.concat(chunks, receivedBytes);
    } catch (err) {
      await reader.cancel().catch(() => {});
      throw err;
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Ignore if lock was already released.
      }
    }
  }

  options.onChunk?.(0, totalBytes, false);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength > MAX_DOWNLOAD_ASSET_BYTES) {
    throw new Error(`Release asset "${options.assetName}" exceeds size limit (${buf.byteLength}B).`);
  }
  options.onChunk?.(buf.byteLength, totalBytes ?? buf.byteLength, true);
  return buf;
}

function isTimeoutLikeError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = 'name' in err ? String((err as { name?: unknown }).name || '') : '';
  const msg = 'message' in err ? String((err as { message?: unknown }).message || '') : '';
  return name === 'TimeoutError' || /aborted due to timeout|timed out/i.test(msg);
}

function formatStageFetchError(err: unknown, stageLabel: string, timeoutMs: number): string {
  if (isTimeoutLikeError(err)) {
    const sec = Math.max(1, Math.round(timeoutMs / 1000));
    return `Request timed out after ${sec}s while ${stageLabel}.`;
  }
  return err instanceof Error ? err.message : String(err);
}

function readTarString(buf: Buffer, start: number, length: number): string {
  const slice = buf.subarray(start, start + length);
  const zeroIdx = slice.indexOf(0);
  const raw = zeroIdx >= 0 ? slice.subarray(0, zeroIdx) : slice;
  return raw.toString('utf8');
}

function parseTarOctalSize(buf: Buffer, start: number, length: number): number {
  const slice = buf.subarray(start, start + length);
  if (slice.length > 0 && (slice[0] & 0x80) !== 0) {
    // GNU tar base-256 big-endian length encoding
    let size = 0;
    for (let i = 1; i < slice.length; i += 1) {
      size = size * 256 + slice[i];
      if (!Number.isSafeInteger(size)) {
        throw new Error('Release archive entry size exceeds safe bounds.');
      }
    }
    return size;
  }
  const text = readTarString(buf, start, length).trim();
  if (!text) return 0;
  if (!/^[0-7]+$/.test(text)) {
    throw new Error(`Invalid tar entry size header: ${text}`);
  }
  const parsed = Number.parseInt(text, 8);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid tar entry size: ${text}`);
  }
  return parsed;
}

function isZeroTarBlock(buf: Buffer, offset: number): boolean {
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    if (buf[offset + i] !== 0) return false;
  }
  return true;
}

export function buildReleaseArchiveFileName(
  manifest: Pick<AppManifest, 'name' | 'version'>,
  meta: AppIdentity = APP_META
): string {
  const pkgName = String(manifest.name || meta.appId).trim() || meta.appId;
  const ver = String(manifest.version || '').trim().replace(/^v/i, '');
  return `${pkgName}-v${ver}.tar.gz`;
}

/**
 * Extracts only the allowlisted release bundle files from a gzipped POSIX tar archive in memory.
 * Rejects truncated/corrupt archives and oversized decompression payloads; SHA-256 verification
 * is still enforced downstream by deployFromMemoryBuffers.
 */
export function extractBundleFilesFromTarGz(
  gzBuffer: Buffer
): Record<AppBundleFileName, Buffer> {
  const tarBuf = zlib.gunzipSync(gzBuffer, { maxOutputLength: MAX_TAR_UNCOMPRESSED_BYTES });
  const extracted: Partial<Record<AppBundleFileName, Buffer>> = {};

  let offset = 0;
  while (offset + TAR_BLOCK_SIZE <= tarBuf.length) {
    if (isZeroTarBlock(tarBuf, offset)) break;

    const rawName = readTarString(tarBuf, offset, 100);
    const size = parseTarOctalSize(tarBuf, offset + 124, 12);
    const typeFlag = tarBuf[offset + 156];
    const magic = readTarString(tarBuf, offset + 257, 6);
    const prefix = magic.startsWith('ustar') ? readTarString(tarBuf, offset + 345, 155) : '';
    const fullName = prefix ? `${prefix}/${rawName}` : rawName;
    const normalized = fullName.replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');

    const dataStart = offset + TAR_BLOCK_SIZE;
    const dataEnd = dataStart + size;
    if (dataEnd > tarBuf.length) {
      throw new Error(`Release archive entry "${normalized || rawName}" is truncated.`);
    }

    const isRegularFile = typeFlag === 0 || typeFlag === 48; // '\0' or '0'
    if (isRegularFile && BUNDLE_FILE_SET.has(normalized)) {
      extracted[normalized as AppBundleFileName] = Buffer.from(tarBuf.subarray(dataStart, dataEnd));
    }

    const paddedSize = Math.ceil(size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
    offset = dataStart + paddedSize;
  }

  const missing = APP_BUNDLE_FILES.filter((name) => !extracted[name]);
  if (missing.length > 0) {
    throw new Error(`Release archive is missing required file(s): ${missing.join(', ')}`);
  }

  return extracted as Record<AppBundleFileName, Buffer>;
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
  const timeoutMs = options.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS;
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
      error: formatStageFetchError(err, 'checking for updates', timeoutMs),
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
  onProgress?: (progress: UpdateProgressSnapshot) => void;
  onBeforeRuntimeSwap?: () => void;
}): Promise<UpdateApplyResult> {
  const meta = options.meta ?? APP_META;
  const fetchImpl: FetchLike = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_APPLY_TIMEOUT_MS;
  const manifestTimeoutMs = Math.min(timeoutMs, MAX_MANIFEST_TIMEOUT_ON_APPLY_MS);

  let lastProgress: UpdateProgressSnapshot = {
    stage: 'manifest',
    stepIndex: 0,
    targetVersion: options.tag ? String(options.tag).trim().replace(/^v/i, '') : null,
    assetName: null,
    barPct: null,
    downloadPct: null,
    receivedBytes: 0,
    totalBytes: null,
    updatedAt: Date.now(),
  };

  const emitProgress = (patch: Partial<UpdateProgressSnapshot>): void => {
    lastProgress = {
      ...lastProgress,
      ...patch,
      updatedAt: Date.now(),
    };
    try {
      options.onProgress?.(lastProgress);
    } catch {
      // Isolate progress subscriber failures from update execution.
    }
  };

  emitProgress({ stage: 'manifest', stepIndex: 0, barPct: null, downloadPct: null });

  const check = await checkForUpdate({
    paths: options.paths,
    tag: options.tag,
    meta,
    fetchImpl,
    timeoutMs: manifestTimeoutMs,
  });

  if (!check.ok || !check.remoteManifest) {
    const errText = check.error || 'Unable to load remote manifest.';
    emitProgress({
      stage: 'error',
      stepIndex: 0,
      barPct: 16,
      error: errText,
    });
    return {
      ok: false,
      applied: false,
      currentVersion: check.currentVersion,
      version: null,
      previousVersion: null,
      backupCreated: false,
      releaseUrl: check.releaseUrl,
      message: 'Update check failed.',
      error: errText,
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
    const errText = `Release v${remote.version} requires Node.js >= ${remote.minNodeVersion} (current: v${nodeVer}).`;
    emitProgress({
      stage: 'error',
      stepIndex: 0,
      targetVersion: remote.version,
      barPct: 16,
      error: errText,
    });
    return {
      ok: false,
      applied: false,
      currentVersion: check.currentVersion,
      version: remote.version,
      previousVersion: check.currentVersion,
      backupCreated: false,
      releaseUrl: check.releaseUrl,
      message: 'Node.js version too old for this release.',
      error: errText,
    };
  }

  let activeStage = 'downloading release assets';
  let activeStepIndex: 1 | 2 | 3 = 1;
  try {
    const pinnedTag =
      options.tag?.trim() ||
      (remote.version ? `v${remote.version.replace(/^v/i, '')}` : undefined);

    let buffers: Record<AppBundleFileName, Buffer> | null = null;
    const archiveName = buildReleaseArchiveFileName(remote, meta);
    const archiveUrl = buildReleaseAssetUrl(archiveName, { tag: pinnedTag, meta });
    activeStage = `downloading ${archiveName}`;
    activeStepIndex = 1;
    emitProgress({
      stage: 'downloading',
      stepIndex: 1,
      targetVersion: remote.version,
      assetName: archiveName,
      barPct: null,
      downloadPct: null,
      receivedBytes: 0,
      totalBytes: null,
    });

    const archiveRes = await fetchImpl(archiveUrl, {
      headers: { 'User-Agent': `${meta.appId}-updater` },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (archiveRes.ok) {
      const archiveBytes = await readResponseBufferWithProgress(archiveRes, {
        assetName: archiveName,
        onChunk: (receivedBytes, totalBytes) => {
          const { barPct, downloadPct } = computeDownloadBarPct(receivedBytes, totalBytes);
          emitProgress({
            stage: 'downloading',
            stepIndex: 1,
            targetVersion: remote.version,
            assetName: archiveName,
            barPct,
            downloadPct,
            receivedBytes,
            totalBytes,
          });
        },
      });
      activeStage = `extracting ${archiveName}`;
      activeStepIndex = 2;
      emitProgress({
        stage: 'verifying',
        stepIndex: 2,
        targetVersion: remote.version,
        assetName: archiveName,
        barPct: 88,
        downloadPct: 100,
        receivedBytes: archiveBytes.byteLength,
        totalBytes: archiveBytes.byteLength,
      });
      buffers = extractBundleFilesFromTarGz(archiveBytes);
    } else if (archiveRes.status !== 404) {
      throw new Error(`Failed to download ${archiveName} (${archiveUrl}): HTTP ${archiveRes.status}`);
    }

    if (!buffers) {
      activeStage = 'downloading release bundles';
      activeStepIndex = 1;
      const expectedTotalBytes = APP_BUNDLE_FILES.reduce(
        (sum, name) => sum + (Number(remote.files[name]?.bytes) || 0),
        0
      );
      const fallbackTotal = expectedTotalBytes > 0 ? expectedTotalBytes : null;
      const perFileReceived: Record<string, number> = {};
      let lastFallbackEmitAt = 0;

      emitProgress({
        stage: 'downloading',
        stepIndex: 1,
        targetVersion: remote.version,
        assetName: null,
        barPct: fallbackTotal ? 4 : null,
        downloadPct: fallbackTotal ? 0 : null,
        receivedBytes: 0,
        totalBytes: fallbackTotal,
      });

      const entries = await Promise.all(
        APP_BUNDLE_FILES.map(async (name): Promise<[AppBundleFileName, Buffer]> => {
          const assetUrl = buildReleaseAssetUrl(name, { tag: pinnedTag, meta });
          try {
            const res = await fetchImpl(assetUrl, {
              headers: { 'User-Agent': `${meta.appId}-updater` },
              signal: AbortSignal.timeout(timeoutMs),
            });
            if (!res.ok) {
              throw new Error(`Failed to download ${name} (${assetUrl}): HTTP ${res.status}`);
            }
            const buf = await readResponseBufferWithProgress(res, {
              assetName: name,
              onChunk: (received, _fileTotal, final) => {
                perFileReceived[name] = received;
                const now = Date.now();
                if (!final && now - lastFallbackEmitAt < DOWNLOAD_PROGRESS_THROTTLE_MS) return;
                lastFallbackEmitAt = now;
                const totalReceived = Object.values(perFileReceived).reduce((a, b) => a + b, 0);
                const { barPct, downloadPct } = computeDownloadBarPct(totalReceived, fallbackTotal);
                emitProgress({
                  stage: 'downloading',
                  stepIndex: 1,
                  targetVersion: remote.version,
                  assetName: null,
                  barPct,
                  downloadPct,
                  receivedBytes: totalReceived,
                  totalBytes: fallbackTotal,
                });
              },
            });
            return [name, buf];
          } catch (err) {
            throw new Error(formatStageFetchError(err, `downloading ${name}`, timeoutMs));
          }
        })
      );
      buffers = Object.fromEntries(entries) as Record<AppBundleFileName, Buffer>;
      const totalReceived = Object.values(perFileReceived).reduce((a, b) => a + b, 0);
      activeStage = 'verifying release bundles';
      activeStepIndex = 2;
      emitProgress({
        stage: 'verifying',
        stepIndex: 2,
        targetVersion: remote.version,
        assetName: null,
        barPct: 88,
        downloadPct: 100,
        receivedBytes: totalReceived,
        totalBytes: fallbackTotal ?? totalReceived,
      });
    }

    activeStage = 'deploying update';
    activeStepIndex = 3;
    emitProgress({
      stage: 'deploying',
      stepIndex: 3,
      targetVersion: remote.version,
      barPct: 96,
    });

    options.onBeforeRuntimeSwap?.();
    const deployRes: DeployResult = deployFromMemoryBuffers(
      remote,
      buffers,
      options.paths.runtimeDir,
      options.paths.backupDir
    );

    emitProgress({
      stage: 'done',
      stepIndex: 4,
      targetVersion: deployRes.version,
      barPct: 100,
      downloadPct: 100,
    });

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
    const errText = formatStageFetchError(err, activeStage, timeoutMs);
    const failedStepIndex: 1 | 2 | 3 = /SHA-256 mismatch|Size mismatch/i.test(errText)
      ? 2
      : activeStepIndex;
    emitProgress({
      stage: 'error',
      stepIndex: failedStepIndex,
      targetVersion: remote.version,
      barPct: lastProgress.barPct ?? (failedStepIndex === 1 ? 35 : 88),
      error: errText,
    });
    return {
      ok: false,
      applied: false,
      currentVersion: check.currentVersion,
      version: remote.version,
      previousVersion: check.currentVersion,
      backupCreated: false,
      releaseUrl: check.releaseUrl,
      message: 'Update failed; existing installation was kept untouched.',
      error: errText,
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
      if (started) return;
      stopped = false;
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
