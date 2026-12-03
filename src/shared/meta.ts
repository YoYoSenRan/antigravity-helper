export const APP_ID = 'antigravity-helper';
export const APP_DISPLAY_NAME = 'Antigravity Helper';
export const MIN_NODE_VERSION = '22.13.0';
export const GITHUB_OWNER = 'YoYoSenRan';
export const GITHUB_REPO = 'antigravity-helper';

export const APP_BUNDLE_FILES = [
  'cli.mjs',
  'daemon.mjs',
  'runtime.bundle.js',
  'styles.bundle.css',
] as const;

export type AppBundleFileName = (typeof APP_BUNDLE_FILES)[number];

export const MANIFEST_FILE_NAME = 'manifest.json';

export function toPascalCase(slug: string): string {
  return String(slug || '')
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join('');
}

export function parseSemverTuple(raw: string): [number, number, number] | null {
  const m = String(raw || '')
    .trim()
    .replace(/^v/i, '')
    .match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemverTuple(a);
  const pb = parseSemverTuple(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

export interface AppIdentity {
  appId: string;
  displayName: string;
  pascalName: string;
  minNodeVersion: string;
  homeDirName: string;
  runtimeDirName: string;
  backupDirName: string;
  stateDirName: string;
  launchAgentLabel: string;
  launchAgentPlistName: string;
  macLauncherBundleId: string;
  macLauncherAppName: string;
  macLogFileName: string;
  linuxServiceName: string;
  linuxDesktopMarker: string;
  winTaskName: string;
  winVbsName: string;
  logPrefix: string;
  githubOwner: string;
  githubRepo: string;
  repoUrl: string;
  releaseApiUrl: string;
  releaseDownloadBaseUrl: string;
}

export function deriveAppIdentity(options?: {
  appId?: string;
  displayName?: string;
  githubOwner?: string;
  githubRepo?: string;
  minNodeVersion?: string;
}): AppIdentity {
  const appId = (options?.appId || APP_ID).trim();
  const displayName = (options?.displayName || APP_DISPLAY_NAME).trim();
  const githubOwner = (options?.githubOwner || GITHUB_OWNER).trim();
  const githubRepo = (options?.githubRepo || GITHUB_REPO).trim();
  const minNodeVersion = (options?.minNodeVersion || MIN_NODE_VERSION).trim();
  const pascalName = toPascalCase(appId) || 'AntigravityHelper';
  const repoUrl = `https://github.com/${githubOwner}/${githubRepo}`;

  return {
    appId,
    displayName,
    pascalName,
    minNodeVersion,
    homeDirName: `.${appId}`,
    runtimeDirName: 'runtime',
    backupDirName: 'backup',
    stateDirName: 'state',
    launchAgentLabel: `com.${appId}.daemon`,
    launchAgentPlistName: `com.${appId}.daemon.plist`,
    macLauncherBundleId: `com.${appId}.launcher`,
    macLauncherAppName: `Antigravity (${displayName}).app`,
    macLogFileName: `${appId}.log`,
    linuxServiceName: `${appId}.service`,
    linuxDesktopMarker: `# X-${pascalName}=1`,
    winTaskName: `${pascalName}Daemon`,
    winVbsName: `${pascalName}Daemon.vbs`,
    logPrefix: `[${appId}]`,
    githubOwner,
    githubRepo,
    repoUrl,
    releaseApiUrl: `https://api.github.com/repos/${githubOwner}/${githubRepo}/releases/latest`,
    releaseDownloadBaseUrl: `${repoUrl}/releases`,
  };
}

export const APP_META: Readonly<AppIdentity> = Object.freeze(deriveAppIdentity());
