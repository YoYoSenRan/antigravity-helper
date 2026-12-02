import {
  APP_BUNDLE_FILES,
  APP_META,
  MANIFEST_FILE_NAME,
  type AppBundleFileName,
  type AppIdentity,
} from '../shared/app-meta.ts';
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

export async function checkForUpdate(options: {
  paths: ResolvedPaths;
  tag?: string | null;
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
        error: 'Remote manifest.json is invalid or missing required bundle hashes.',
      };
    }

    const latestVersion = raw.version;
    const cmp = currentVersion ? compareSemver(latestVersion, currentVersion) : 1;
    const hashChanged = !manifestsHaveSameFiles(localManifest, raw);
    const updateAvailable = currentVersion === null || cmp > 0;

    return {
      ok: true,
      currentVersion,
      latestVersion,
      updateAvailable,
      hashChanged,
      targetTag,
      releaseUrl,
      remoteManifest: raw,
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
    const entries = await Promise.all(
      APP_BUNDLE_FILES.map(async (name): Promise<[AppBundleFileName, Buffer]> => {
        const assetUrl = buildReleaseAssetUrl(name, { tag: options.tag, meta });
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
