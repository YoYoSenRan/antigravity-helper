import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  normalizeChangelogReleases,
  type ChangelogRelease,
} from '../../shared/core/changelog.ts';
import {
  APP_BUNDLE_FILES,
  APP_META,
  MANIFEST_FILE_NAME,
  type AppBundleFileName,
} from '../../shared/core/meta.ts';

export interface BundleFileMeta {
  sha256: string;
  bytes: number;
}

export interface AppManifest {
  name: string;
  version: string;
  minNodeVersion: string;
  files: Record<string, BundleFileMeta>;
  changelog?: ChangelogRelease[];
}

export interface IntegrityIssue {
  file: string;
  status: 'missing' | 'size_mismatch' | 'hash_mismatch' | 'invalid_manifest';
  expected?: string;
  actual?: string;
}

export interface IntegrityReport {
  ok: boolean;
  manifest: AppManifest | null;
  issues: IntegrityIssue[];
}

export interface DeployResult {
  version: string;
  runtimeDir: string;
  backupCreated: boolean;
  previousVersion: string | null;
}

export interface RollbackResult {
  restoredVersion: string;
  replacedVersion: string | null;
  runtimeDir: string;
  backupDir: string;
}

const VALID_BUNDLE_SET: ReadonlySet<string> = new Set(APP_BUNDLE_FILES);
const WIN_RETRYABLE_FS_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RM_RETRY_OPTIONS = { recursive: true, force: true, maxRetries: 3, retryDelay: 100 } as const;

function sleepShortSync(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // Ignore when SharedArrayBuffer is unavailable.
  }
}

/**
 * Retries transient EPERM/EBUSY/EACCES directory rename errors on Windows NTFS (e.g. AV scans or recently closed watchers).
 */
function renameSyncWinSafe(from: string, to: string): void {
  if (process.platform !== 'win32') {
    fs.renameSync(from, to);
    return;
  }
  const maxAttempts = 5;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (attempt >= maxAttempts || !code || !WIN_RETRYABLE_FS_CODES.has(code)) {
        throw err;
      }
      sleepShortSync(attempt * 60);
    }
  }
}

export function sha256Buffer(buf: Uint8Array): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function sha256File(filePath: string): string {
  return sha256Buffer(fs.readFileSync(filePath));
}

export function isValidManifest(raw: unknown): raw is AppManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.name !== 'string' || !obj.name.trim()) return false;
  if (typeof obj.version !== 'string' || !obj.version.trim()) return false;
  if (typeof obj.minNodeVersion !== 'string' || !obj.minNodeVersion.trim()) return false;
  if (!obj.files || typeof obj.files !== 'object' || Array.isArray(obj.files)) return false;

  const files = obj.files as Record<string, unknown>;
  for (const name of APP_BUNDLE_FILES) {
    const entry = files[name];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const meta = entry as Record<string, unknown>;
    if (typeof meta.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(meta.sha256)) return false;
    if (typeof meta.bytes !== 'number' || !Number.isInteger(meta.bytes) || meta.bytes <= 0) {
      return false;
    }
  }
  for (const key of Object.keys(files)) {
    if (!VALID_BUNDLE_SET.has(key)) return false;
  }
  return true;
}

export function readManifest(dir: string): AppManifest | null {
  const manifestPath = path.join(dir, MANIFEST_FILE_NAME);
  if (!fs.existsSync(manifestPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as unknown;
    if (!isValidManifest(parsed)) return null;
    const changelog = normalizeChangelogReleases(parsed.changelog);
    return changelog.length > 0 ? { ...parsed, changelog } : {
      name: parsed.name,
      version: parsed.version,
      minNodeVersion: parsed.minNodeVersion,
      files: parsed.files,
    };
  } catch {
    return null;
  }
}

export function buildManifestFromDir(
  dir: string,
  meta?: {
    name?: string;
    version?: string;
    minNodeVersion?: string;
    changelog?: readonly ChangelogRelease[];
  }
): AppManifest {
  const files: Record<string, BundleFileMeta> = {};
  for (const name of APP_BUNDLE_FILES) {
    const fullPath = path.join(dir, name);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`Missing required bundle file: ${fullPath}`);
    }
    const buf = fs.readFileSync(fullPath);
    files[name] = {
      sha256: sha256Buffer(buf),
      bytes: buf.byteLength,
    };
  }

  const changelog = meta?.changelog ? normalizeChangelogReleases(meta.changelog) : [];
  return {
    name: meta?.name || APP_META.appId,
    version: meta?.version || '0.0.0',
    minNodeVersion: meta?.minNodeVersion || APP_META.minNodeVersion,
    files,
    ...(changelog.length > 0 ? { changelog } : {}),
  };
}

export function writeManifest(dir: string, manifest: AppManifest): string {
  const outPath = path.join(dir, MANIFEST_FILE_NAME);
  fs.writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return outPath;
}

export function verifyDirectoryIntegrity(dir: string): IntegrityReport {
  const manifest = readManifest(dir);
  if (!manifest) {
    return {
      ok: false,
      manifest: null,
      issues: [{ file: MANIFEST_FILE_NAME, status: 'invalid_manifest' }],
    };
  }

  const issues: IntegrityIssue[] = [];
  for (const name of APP_BUNDLE_FILES) {
    const expected = manifest.files[name];
    const fullPath = path.join(dir, name);
    if (!fs.existsSync(fullPath)) {
      issues.push({ file: name, status: 'missing' });
      continue;
    }
    const buf = fs.readFileSync(fullPath);
    if (buf.byteLength !== expected.bytes) {
      issues.push({
        file: name,
        status: 'size_mismatch',
        expected: String(expected.bytes),
        actual: String(buf.byteLength),
      });
      continue;
    }
    const actualHash = sha256Buffer(buf);
    if (actualHash !== expected.sha256) {
      issues.push({
        file: name,
        status: 'hash_mismatch',
        expected: expected.sha256,
        actual: actualHash,
      });
    }
  }

  return {
    ok: issues.length === 0,
    manifest,
    issues,
  };
}

export function manifestsHaveSameFiles(a: AppManifest | null, b: AppManifest | null): boolean {
  if (!a || !b) return false;
  if (a.version !== b.version) return false;
  for (const name of APP_BUNDLE_FILES) {
    if (a.files[name]?.sha256 !== b.files[name]?.sha256) return false;
    if (a.files[name]?.bytes !== b.files[name]?.bytes) return false;
  }
  return true;
}

function readPackageVersionFallback(sourceDir: string): string {
  const candidates = [path.join(sourceDir, '..', 'package.json'), path.join(sourceDir, 'package.json')];
  for (const pkgPath of candidates) {
    try {
      if (!fs.existsSync(pkgPath)) continue;
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: unknown };
      if (typeof pkg.version === 'string' && pkg.version.trim()) {
        return pkg.version.trim();
      }
    } catch {
      // Ignore unreadable package.json
    }
  }
  return '0.0.0';
}

function swapStagedDirectory(
  stagingDir: string,
  runtimeDir: string,
  backupDir: string,
  nextManifest: AppManifest
): DeployResult {
  const existingManifest = fs.existsSync(runtimeDir) ? readManifest(runtimeDir) : null;
  const shouldBackup =
    fs.existsSync(runtimeDir) && !manifestsHaveSameFiles(existingManifest, nextManifest);
  const previousVersion = existingManifest?.version ?? null;

  let backupCreated = false;
  const oldBackupTmp = `${backupDir}.old-${process.pid}-${Date.now()}`;
  const oldRuntimeTmp = `${runtimeDir}.old-${process.pid}-${Date.now()}`;
  let movedOldBackup = false;
  let movedOldRuntime = false;

  try {
    if (shouldBackup) {
      if (fs.existsSync(backupDir)) {
        renameSyncWinSafe(backupDir, oldBackupTmp);
        movedOldBackup = true;
      }
      renameSyncWinSafe(runtimeDir, backupDir);
      backupCreated = true;
    } else if (fs.existsSync(runtimeDir)) {
      renameSyncWinSafe(runtimeDir, oldRuntimeTmp);
      movedOldRuntime = true;
    }

    renameSyncWinSafe(stagingDir, runtimeDir);

    if (movedOldBackup) {
      fs.rmSync(oldBackupTmp, RM_RETRY_OPTIONS);
    }
    if (movedOldRuntime) {
      fs.rmSync(oldRuntimeTmp, RM_RETRY_OPTIONS);
    }
  } catch (err) {
    // Attempt rollback of partial directory swap if runtimeDir is missing.
    if (!fs.existsSync(runtimeDir)) {
      try {
        if (backupCreated && fs.existsSync(backupDir)) {
          renameSyncWinSafe(backupDir, runtimeDir);
          if (movedOldBackup && fs.existsSync(oldBackupTmp)) {
            renameSyncWinSafe(oldBackupTmp, backupDir);
          }
        } else if (movedOldRuntime && fs.existsSync(oldRuntimeTmp)) {
          renameSyncWinSafe(oldRuntimeTmp, runtimeDir);
        }
      } catch {
        // Best-effort restore.
      }
    }
    throw err;
  }

  return {
    version: nextManifest.version,
    runtimeDir,
    backupCreated,
    previousVersion,
  };
}

/**
 * Verifies in-memory bundle buffers against a manifest, writes them into a staging directory,
 * backs up any different existing runtimeDir to backupDir, and atomically swaps them in.
 */
export function deployFromMemoryBuffers(
  manifest: AppManifest,
  buffers: Record<AppBundleFileName, Buffer>,
  runtimeDir: string,
  backupDir: string
): DeployResult {
  if (!isValidManifest(manifest)) {
    throw new Error('Invalid manifest payload');
  }

  for (const name of APP_BUNDLE_FILES) {
    const buf = buffers[name];
    const expected = manifest.files[name];
    if (!buf) {
      throw new Error(`Missing bundle buffer: ${name}`);
    }
    if (buf.byteLength !== expected.bytes) {
      throw new Error(
        `Size mismatch for ${name}: expected ${expected.bytes}B, got ${buf.byteLength}B`
      );
    }
    const actualHash = sha256Buffer(buf);
    if (actualHash !== expected.sha256) {
      throw new Error(`SHA-256 mismatch for ${name}: expected ${expected.sha256}, got ${actualHash}`);
    }
  }

  const parentDir = path.dirname(runtimeDir);
  fs.mkdirSync(parentDir, { recursive: true });
  const stagingDir = path.join(parentDir, `.staging-${process.pid}-${Date.now()}`);

  try {
    fs.mkdirSync(stagingDir, { recursive: true });
    for (const name of APP_BUNDLE_FILES) {
      const dest = path.join(stagingDir, name);
      fs.writeFileSync(dest, buffers[name]);
      if (name === 'cli.mjs' && process.platform !== 'win32') {
        fs.chmodSync(dest, 0o755);
      }
    }
    writeManifest(stagingDir, manifest);

    const check = verifyDirectoryIntegrity(stagingDir);
    if (!check.ok) {
      throw new Error(`Staged bundle integrity verification failed: ${JSON.stringify(check.issues)}`);
    }

    return swapStagedDirectory(stagingDir, runtimeDir, backupDir, manifest);
  } finally {
    if (fs.existsSync(stagingDir)) {
      fs.rmSync(stagingDir, RM_RETRY_OPTIONS);
    }
  }
}

/**
 * Deploys prebuilt dist bundles from sourceDir into runtimeDir, backing up previous runtimeDir to backupDir.
 */
export function deployFromDirectory(
  sourceDir: string,
  runtimeDir: string,
  backupDir: string
): DeployResult {
  const absSource = path.resolve(sourceDir);
  const absRuntime = path.resolve(runtimeDir);

  const existingSourceManifest = readManifest(absSource);
  if (existingSourceManifest) {
    const check = verifyDirectoryIntegrity(absSource);
    if (!check.ok) {
      throw new Error(`Source bundle integrity check failed: ${JSON.stringify(check.issues)}`);
    }
  }

  const manifest =
    existingSourceManifest ??
    buildManifestFromDir(absSource, {
      name: APP_META.appId,
      version: readPackageVersionFallback(absSource),
      minNodeVersion: APP_META.minNodeVersion,
    });

  if (absSource === absRuntime) {
    if (!existingSourceManifest) {
      writeManifest(absRuntime, manifest);
    }
    return {
      version: manifest.version,
      runtimeDir: absRuntime,
      backupCreated: false,
      previousVersion: manifest.version,
    };
  }

  const buffers = {} as Record<AppBundleFileName, Buffer>;
  for (const name of APP_BUNDLE_FILES) {
    buffers[name] = fs.readFileSync(path.join(absSource, name));
  }

  return deployFromMemoryBuffers(manifest, buffers, absRuntime, path.resolve(backupDir));
}

/**
 * Restores runtimeDir from a verified backupDir, swapping the broken/newer runtime into backupDir.
 */
export function rollbackBundles(runtimeDir: string, backupDir: string): RollbackResult {
  const absRuntime = path.resolve(runtimeDir);
  const absBackup = path.resolve(backupDir);

  if (!fs.existsSync(absBackup)) {
    throw new Error(`No backup found at ${absBackup}`);
  }

  const backupCheck = verifyDirectoryIntegrity(absBackup);
  if (!backupCheck.ok || !backupCheck.manifest) {
    throw new Error(
      `Backup integrity verification failed (${absBackup}): ${JSON.stringify(backupCheck.issues)}`
    );
  }

  const currentManifest = fs.existsSync(absRuntime) ? readManifest(absRuntime) : null;
  const tempDir = `${absRuntime}.rollback-${process.pid}-${Date.now()}`;

  try {
    if (fs.existsSync(absRuntime)) {
      renameSyncWinSafe(absRuntime, tempDir);
    }
    renameSyncWinSafe(absBackup, absRuntime);
    if (fs.existsSync(tempDir)) {
      renameSyncWinSafe(tempDir, absBackup);
    }
  } catch (err) {
    if (!fs.existsSync(absRuntime) && fs.existsSync(tempDir)) {
      try {
        renameSyncWinSafe(tempDir, absRuntime);
      } catch {
        // Best-effort recovery.
      }
    }
    throw err;
  }

  return {
    restoredVersion: backupCheck.manifest.version,
    replacedVersion: currentManifest?.version ?? null,
    runtimeDir: absRuntime,
    backupDir: absBackup,
  };
}
