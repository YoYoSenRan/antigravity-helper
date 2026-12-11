import type {
  ActivityPreviewsRequest,
  ActivityPreviewsResponse,
} from '../features/activity.ts';
import { normalizeAmbientConfig, type AmbientConfig } from '../features/ambient.ts';
import type { ChangelogRelease } from './changelog.ts';
import { normalizeConfig, type ThemeConfig } from './config.ts';
import type { CurrencyConfig } from '../features/currency.ts';
import { normalizePetConfig, type PetConfig } from '../features/pet.ts';
import type {
  EditorDiscoveryResult,
  FileInspectResult,
  FileOpenEditorRequest,
  FileOpenEditorResult,
  FileReadForSaveResult,
  FileRevealResult,
  FileSaveAsResult,
  ProjectDirsInspectResult,
} from '../features/file-menu.ts';
import {
  normalizeInputAssistConfig,
  type InputAssistConfig,
  type InputSaveFileRequest,
  type InputSaveFileResult,
  type InputSaveTextRequest,
  type InputSaveTextResult,
} from '../features/input-assist.ts';
import type { HomeAnalyticsRequest, HomeAnalyticsResponse } from '../features/home.ts';
import type {
  MonitorOverviewRequest,
  MonitorOverviewResponse,
  MonitorRequestsQuery,
  MonitorRequestsResponse,
} from '../features/monitor.ts';
import type {
  PerfBackendSnapshot,
  PerfGcRequest,
  PerfGcResult,
  PerfReloadUiRequest,
  PerfReloadUiResult,
} from '../features/perf.ts';
import type {
  QuotaUsageQueryOptions,
  QuotaUsageQueryWindow,
  QuotaUsageSnapshot,
} from '../features/quota.ts';
import type { SubagentProgressSnapshot } from '../features/progress.ts';
import type { RuntimeSliceName } from './slices.ts';
import type { ConversationTelemetrySnapshot } from '../features/telemetry.ts';
import type { TurnMetricsReadResult } from '../features/turn-metrics.ts';
import type {
  WallpaperConfig,
  WallpaperErrorCode,
  WallpaperMeta,
  WallpaperStateSnapshot,
} from '../features/wallpaper.ts';

export const RPC_SEND_BINDING = '__AGT_BRIDGE_SEND__';
export const RPC_RECV_CALLBACK = '__AGT_BRIDGE_RECV__';
export const RPC_UPDATE_EVENT_CALLBACK = '__AGT_UPDATE_RECV__';
export const RPC_UPDATE_PROGRESS_EVENT_CALLBACK = '__AGT_UPDATE_PROGRESS_RECV__';
export const RPC_WALLPAPER_EVENT_CALLBACK = '__AGT_WALLPAPER_RECV__';
export const RPC_PERF_EVENT_CALLBACK = '__AGT_PERF_RECV__';
export const RPC_LIVE_CONFIG_EVENT_CALLBACK = '__AGT_LIVE_CONFIG_RECV__';

export interface LiveConfigSnapshot {
  ambient: AmbientConfig;
  pet: PetConfig;
  inputAssist: InputAssistConfig;
  privacyMask: {
    maskProjectNames: boolean;
    maskConversationTitles: boolean;
  };
  updates: ThemeConfig['updates'];
  cdp: ThemeConfig['cdp'];
}

export function extractLiveConfigSnapshot(config: ThemeConfig): LiveConfigSnapshot {
  return {
    ambient: normalizeAmbientConfig(config.ambient),
    pet: normalizePetConfig(config.pet),
    inputAssist: normalizeInputAssistConfig(config.inputAssist),
    privacyMask: {
      maskProjectNames: Boolean(config.sidebar.maskProjectNames),
      maskConversationTitles: Boolean(config.sidebar.maskConversationTitles),
    },
    updates: {
      mode: config.updates.mode,
    },
    cdp: {
      portFile: config.cdp.portFile,
      fallbackPort: config.cdp.fallbackPort,
      autoRelaunch: Boolean(config.cdp.autoRelaunch),
      goMemLimitGb: config.cdp.goMemLimitGb,
    },
  };
}

/**
 * Chromium caps single CDP Runtime.bindingCalled frames at ~4 MB; chunk above 512 KB for headroom.
 */
export const RPC_MAX_BINDING_CHUNK_CHARS = 512 * 1024;
/**
 * Chunk large daemon -> renderer Runtime.evaluate responses (e.g. wallpaper base64) into small
 * frames so V8 never double-escapes multi-MB JSON strings or fragments Malloc Large pages.
 */
export const RPC_MAX_RESPONSE_CHUNK_CHARS = 256 * 1024;
export const RPC_MAX_RESPONSE_CHUNK_COUNT = 128;
export const RPC_MAX_REASSEMBLED_CHARS = 20 * 1024 * 1024;
export const RPC_MAX_CHUNK_COUNT = 64;

export interface RpcChunkEnvelope {
  __agtChunk: true;
  id: number;
  seq: number;
  total: number;
  data: string;
}

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object
    ? T[K] extends readonly unknown[]
      ? T[K]
      : DeepPartial<T[K]>
    : T[K];
};

export type ConfigPatch = DeepPartial<ThemeConfig>;

export interface UpdateStatusSnapshot {
  currentVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  hashChanged: boolean;
  releaseUrl: string;
  checkedAt: number | null;
  dismissedVersion: string | null;
  releaseNotes?: ChangelogRelease[];
}

export function hasPendingUpdate(status: UpdateStatusSnapshot | null | undefined): boolean {
  if (!status) return false;
  return Boolean(status.updateAvailable || status.hashChanged);
}

export function shouldShowToolbarUpdateNotice(
  status: UpdateStatusSnapshot | null | undefined
): boolean {
  if (!status || !hasPendingUpdate(status)) return false;
  if (status.latestVersion && status.dismissedVersion === status.latestVersion) return false;
  return true;
}

export type UpdateProgressStage =
  | 'manifest'
  | 'downloading'
  | 'verifying'
  | 'deploying'
  | 'done'
  | 'error';

export interface UpdateProgressSnapshot {
  stage: UpdateProgressStage;
  stepIndex: 0 | 1 | 2 | 3 | 4;
  targetVersion: string | null;
  assetName: string | null;
  barPct: number | null;
  downloadPct: number | null;
  receivedBytes: number;
  totalBytes: number | null;
  error?: string;
  updatedAt: number;
}

export function formatUpdateBytes(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? Math.floor(bytes) : 0;
  if (safe >= 1024 * 1024) {
    return `${(safe / (1024 * 1024)).toFixed(2)} MB`;
  }
  if (safe >= 1024) {
    return `${Math.round(safe / 1024)} KB`;
  }
  return `${safe} B`;
}

export type UpdateErrorStage = 'check' | 'apply' | 'rollback';

const RE_UPDATE_TIMEOUT_ERR =
  /aborted due to timeout|timed out|timeouterror|daemon rpc timeout/i;
const RE_UPDATE_NETWORK_ERR =
  /fetch failed|enotfound|eai_again|econnreset|econnrefused|etimedout|socket hang up/i;

/**
 * Translates raw fetch/AbortSignal/RPC timeout and network errors into clear user-facing copy,
 * while preserving specific actionable failures (HTTP status, SHA-256 mismatch, Node version).
 */
export function formatUpdateErrorMessage(
  rawError: string | null | undefined,
  locale: 'zh' | 'en',
  stage: UpdateErrorStage = 'apply'
): string {
  const msg = String(rawError || '').trim();
  const isZh = locale === 'zh';

  if (msg && RE_UPDATE_TIMEOUT_ERR.test(msg)) {
    if (stage === 'check') {
      return isZh
        ? '检查更新超时，请检查网络连接或代理设置后重试。'
        : 'Update check timed out. Check your network or proxy settings and try again.';
    }
    if (stage === 'rollback') {
      return isZh
        ? '回滚版本超时，请稍后重试。'
        : 'Rollback timed out. Please try again.';
    }
    return isZh
      ? '下载更新包超时，请检查网络连接或代理设置后重试。'
      : 'Downloading update package timed out. Check your network or proxy settings and try again.';
  }

  if (msg && RE_UPDATE_NETWORK_ERR.test(msg)) {
    return isZh
      ? '无法连接到 GitHub Releases，请检查网络或代理设置后重试。'
      : 'Unable to reach GitHub Releases. Check your network or proxy settings and try again.';
  }

  if (msg) return msg;

  if (stage === 'check') return isZh ? '检查更新失败。' : 'Update check failed.';
  if (stage === 'rollback') return isZh ? '回滚版本失败。' : 'Rollback failed.';
  return isZh ? '更新失败，请稍后重试。' : 'Update failed. Please try again.';
}

export interface RpcUpdateCheckSummary {
  ok: boolean;
  currentVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  hashChanged: boolean;
  releaseUrl: string;
  checkedAt: number | null;
  dismissedVersion: string | null;
  releaseNotes?: ChangelogRelease[];
  error?: string;
}

export interface RpcUpdateApplySummary {
  ok: boolean;
  applied: boolean;
  currentVersion: string | null;
  version: string | null;
  previousVersion: string | null;
  backupCreated: boolean;
  restarting: boolean;
  message: string;
  error?: string;
}

export interface RpcRollbackSummary {
  ok: boolean;
  restoredVersion: string | null;
  replacedVersion: string | null;
  restarting: boolean;
  error?: string;
}

export interface RpcWallpaperUploadRequest {
  filename: string;
  mimeType?: string;
  width?: number | null;
  height?: number | null;
  base64: string;
}

export type RpcWallpaperUploadResult =
  | {
      ok: true;
      snapshot: WallpaperStateSnapshot;
    }
  | {
      ok: false;
      code: WallpaperErrorCode;
      error: string;
    };

export type RpcWallpaperGetMediaResult =
  | {
      ok: true;
      unchanged?: boolean;
      mimeType?: string;
      hash?: string;
      base64?: string;
    }
  | {
      ok: false;
      code: WallpaperErrorCode;
      error: string;
    };

export type RpcPetGetAtlasResult =
  | {
      ok: true;
      unchanged?: boolean;
      mimeType?: string;
      hash?: string;
      base64?: string;
    }
  | {
      ok: false;
      error: string;
    };

export interface RpcCurrencyRefreshResult {
  ok: boolean;
  currency: CurrencyConfig;
  provider: 'er-api' | 'frankfurter' | null;
  changed: boolean;
  error?: string;
}

export interface RpcContract {
  'config.get': {
    req: undefined;
    res: {
      config: ThemeConfig;
      version: string | null;
      backupVersion: string | null;
      updateStatus: UpdateStatusSnapshot | null;
      changelog?: ChangelogRelease[];
      wallpaperMedia: WallpaperMeta | null;
    };
  };
  'config.update': {
    req: ConfigPatch;
    res: {
      config: ThemeConfig;
    };
  };
  'currency.refreshRate': {
    req: undefined;
    res: RpcCurrencyRefreshResult;
  };
  'wallpaper.update': {
    req: Partial<WallpaperConfig>;
    res: WallpaperStateSnapshot;
  };
  'wallpaper.upload': {
    req: RpcWallpaperUploadRequest;
    res: RpcWallpaperUploadResult;
  };
  'wallpaper.clear': {
    req: undefined;
    res: WallpaperStateSnapshot;
  };
  'wallpaper.getMedia': {
    req: { expectedHash?: string } | undefined;
    res: RpcWallpaperGetMediaResult;
  };
  'pet.getAtlas': {
    req: { expectedHash?: string } | undefined;
    res: RpcPetGetAtlasResult;
  };
  'update.check': {
    req: { tag?: string; silent?: boolean } | undefined;
    res: RpcUpdateCheckSummary;
  };
  'update.apply': {
    req: { tag?: string; force?: boolean } | undefined;
    res: RpcUpdateApplySummary;
  };
  'update.rollback': {
    req: undefined;
    res: RpcRollbackSummary;
  };
  'update.dismiss': {
    req: { version?: string } | undefined;
    res: {
      updateStatus: UpdateStatusSnapshot | null;
    };
  };
  'telemetry.get': {
    req: { cascadeId: string };
    res: {
      ok: boolean;
      snapshot: ConversationTelemetrySnapshot | null;
      error?: string;
    };
  };
  'telemetry.getTurns': {
    req: { cascadeId: string };
    res: TurnMetricsReadResult;
  };
  'telemetry.quotaUsage': {
    req: { windows: QuotaUsageQueryWindow[] } & QuotaUsageQueryOptions;
    res: {
      ok: boolean;
      snapshot: QuotaUsageSnapshot | null;
      error?: string;
    };
  };
  'progress.subagent': {
    req: { cascadeId: string; locale?: 'zh' | 'en'; activeHint?: boolean };
    res: {
      ok: boolean;
      snapshot: SubagentProgressSnapshot | null;
      error?: string;
    };
  };
  'activity.previews': {
    req: ActivityPreviewsRequest;
    res: ActivityPreviewsResponse;
  };
  'analytics.getHome': {
    req: HomeAnalyticsRequest | undefined;
    res: HomeAnalyticsResponse;
  };
  'monitor.queryRequests': {
    req: (MonitorRequestsQuery & { force?: boolean }) | undefined;
    res: MonitorRequestsResponse;
  };
  'monitor.getOverview': {
    req: (MonitorOverviewRequest & { force?: boolean }) | undefined;
    res: MonitorOverviewResponse;
  };
  'perf.snapshot': {
    req: undefined;
    res: PerfBackendSnapshot;
  };
  'perf.stop': {
    req: undefined;
    res: { ok: boolean };
  };
  'perf.gc': {
    req: PerfGcRequest | undefined;
    res: PerfGcResult;
  };
  'perf.reloadUi': {
    req: PerfReloadUiRequest | undefined;
    res: PerfReloadUiResult;
  };
  'input.saveTextAttachment': {
    req: InputSaveTextRequest;
    res: InputSaveTextResult;
  };
  'input.saveFileAttachment': {
    req: InputSaveFileRequest;
    res: InputSaveFileResult;
  };
  'runtime.loadSlice': {
    req: { name: RuntimeSliceName };
    res: { ok: boolean; loaded: boolean; error?: string };
  };
  'file.listEditors': {
    req: { force?: boolean } | undefined;
    res: EditorDiscoveryResult;
  };
  'file.inspect': {
    req: { path: string };
    res: FileInspectResult;
  };
  'file.inspectDirs': {
    req: { paths: string[] };
    res: ProjectDirsInspectResult;
  };
  'file.openInEditor': {
    req: FileOpenEditorRequest;
    res: FileOpenEditorResult;
  };
  'file.reveal': {
    req: { path: string };
    res: FileRevealResult;
  };
  'file.readForSave': {
    req: { path: string };
    res: FileReadForSaveResult;
  };
  'file.saveAsNative': {
    req: { path: string; suggestedName?: string };
    res: FileSaveAsResult;
  };
}

export type RpcMethod = keyof RpcContract;

export const RPC_METHODS: ReadonlySet<RpcMethod> = new Set<RpcMethod>([
  'config.get',
  'config.update',
  'currency.refreshRate',
  'wallpaper.update',
  'wallpaper.upload',
  'wallpaper.clear',
  'wallpaper.getMedia',
  'pet.getAtlas',
  'update.check',
  'update.apply',
  'update.rollback',
  'update.dismiss',
  'telemetry.get',
  'telemetry.getTurns',
  'telemetry.quotaUsage',
  'progress.subagent',
  'activity.previews',
  'analytics.getHome',
  'monitor.queryRequests',
  'monitor.getOverview',
  'perf.snapshot',
  'perf.stop',
  'perf.gc',
  'perf.reloadUi',
  'input.saveTextAttachment',
  'input.saveFileAttachment',
  'runtime.loadSlice',
  'file.listEditors',
  'file.inspect',
  'file.inspectDirs',
  'file.openInEditor',
  'file.reveal',
  'file.readForSave',
  'file.saveAsNative',
]);

export const RPC_DEFAULT_TIMEOUT_MS: Readonly<Record<RpcMethod, number>> = {
  'config.get': 5_000,
  'config.update': 5_000,
  'currency.refreshRate': 12_000,
  'wallpaper.update': 5_000,
  'wallpaper.upload': 15_000,
  'wallpaper.clear': 5_000,
  'wallpaper.getMedia': 15_000,
  'pet.getAtlas': 10_000,
  'update.check': 20_000,
  'update.apply': 90_000,
  'update.rollback': 10_000,
  'update.dismiss': 5_000,
  'telemetry.get': 5_000,
  'telemetry.getTurns': 5_000,
  'telemetry.quotaUsage': 10_000,
  'progress.subagent': 4_000,
  'activity.previews': 4_500,
  'analytics.getHome': 15_000,
  'monitor.queryRequests': 15_000,
  'monitor.getOverview': 15_000,
  'perf.snapshot': 6_000,
  'perf.stop': 3_000,
  'perf.gc': 15_000,
  'perf.reloadUi': 12_000,
  'input.saveTextAttachment': 8_000,
  'input.saveFileAttachment': 15_000,
  'runtime.loadSlice': 6_000,
  'file.listEditors': 6_000,
  'file.inspect': 3_000,
  'file.inspectDirs': 5_000,
  'file.openInEditor': 6_000,
  'file.reveal': 5_000,
  'file.readForSave': 15_000,
  'file.saveAsNative': 180_000,
};

export interface RpcRequestEnvelope {
  id: number;
  method: RpcMethod;
  params?: unknown;
}

export interface RpcResponseEnvelope {
  id: number;
  ok: boolean;
  data?: unknown;
  error?: string;
}

export interface RpcDispatchMeta {
  targetId?: string;
}

export type RpcHandlerMap = {
  [M in RpcMethod]: (
    params: RpcContract[M]['req'],
    meta?: RpcDispatchMeta
  ) => Promise<RpcContract[M]['res']> | RpcContract[M]['res'];
};

export function isRpcMethod(value: unknown): value is RpcMethod {
  return typeof value === 'string' && RPC_METHODS.has(value as RpcMethod);
}

export function parseRpcRequest(raw: string): RpcRequestEnvelope | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (typeof parsed.id !== 'number' || !Number.isInteger(parsed.id) || parsed.id <= 0) {
      return null;
    }
    if (!isRpcMethod(parsed.method)) return null;
    return {
      id: parsed.id,
      method: parsed.method,
      params: parsed.params,
    };
  } catch {
    return null;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function deepMergeObjects(
  base: Record<string, unknown>,
  patch: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, val] of Object.entries(patch)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (val === undefined) continue;
    const prev = out[key];
    if (isPlainObject(prev) && isPlainObject(val)) {
      out[key] = deepMergeObjects(prev, val);
    } else {
      out[key] = val;
    }
  }
  return out;
}

/**
 * Merges a partial untrusted config patch onto an existing ThemeConfig and normalizes the result.
 */
export function mergeConfigPatch(current: ThemeConfig, patch: unknown): ThemeConfig {
  if (!isPlainObject(patch)) return normalizeConfig(current);
  const merged = deepMergeObjects(
    current as unknown as Record<string, unknown>,
    patch
  );
  return normalizeConfig(merged);
}
