import type { ThemeConfig } from './config.ts';

export const RUNTIME_SLICE_NAMES = [
  'i18n',
  'wallpaper',
  'pet',
  'ambient',
  'input-assist',
  'folder-drop',
  'activity',
  'turn-metrics',
  'home',
  'monitor',
  'perf',
  'settings',
] as const;

export type RuntimeSliceName = (typeof RUNTIME_SLICE_NAMES)[number];

/**
 * Slices loaded lazily on user interaction (e.g. opening the host Settings modal) rather than at
 * page boot. They remain mounted across config hot-syncs once loaded and reset on page navigation.
 */
export const ON_DEMAND_RUNTIME_SLICE_NAMES: ReadonlySet<RuntimeSliceName> = new Set<RuntimeSliceName>([
  'settings',
]);

const RUNTIME_SLICE_NAME_SET: ReadonlySet<string> = new Set<string>(RUNTIME_SLICE_NAMES);

export function isRuntimeSliceName(value: unknown): value is RuntimeSliceName {
  return typeof value === 'string' && RUNTIME_SLICE_NAME_SET.has(value);
}

export const RUNTIME_SLICE_INDEX_PREFIX = '// __AGT_SLICE_INDEX__:';
export const RUNTIME_BOOT_TRAILER = '\nglobalThis.__AGT_SHELL__?.boot?.();\n';

export interface RuntimeSliceSpan {
  start: number;
  len: number;
}

export interface RuntimeSliceIndexHeader {
  v: 1;
  core: [number, number];
  slices: Record<RuntimeSliceName, [number, number]>;
  trailer: [number, number];
}

export interface ParsedRuntimeBundle {
  indexed: boolean;
  core: string;
  slices: Partial<Record<RuntimeSliceName, string>>;
  trailer: string;
}

/**
 * Returns the ordered list of runtime feature slices required for the given normalized config.
 */
export function getActiveRuntimeSlices(config: ThemeConfig): RuntimeSliceName[] {
  if (!config.enabled) return [];
  const active: RuntimeSliceName[] = [];
  if (config.i18n.enabled) active.push('i18n');
  if (config.wallpaper.enabled) active.push('wallpaper');
  if (config.pet.enabled) active.push('pet');
  if (config.ambient.enabled || config.ambient.eventFx) active.push('ambient');
  if (config.inputAssist.enabled) active.push('input-assist');
  if (config.sidebar.folderDrop) active.push('folder-drop');
  if (config.sidebar.activityView) active.push('activity');
  if (config.turnMetrics.enabled) active.push('turn-metrics');
  if (config.home.enabled) active.push('home');
  if (config.monitor.enabled) active.push('monitor');
  if (config.perf.enabled) active.push('perf');
  return active;
}

/**
 * Packs the core micro-shell and individual esbuild IIFE feature slices into a single
 * self-describing JS artifact that stays 100% compatible with legacy 4-file release manifests.
 */
export function packRuntimeBundle(
  coreCode: string,
  sliceCodes: Readonly<Record<RuntimeSliceName, string>>
): string {
  const parts: string[] = [];
  let offset = 0;

  const pushPart = (code: string): [number, number] => {
    const start = offset;
    parts.push(code);
    offset += code.length;
    return [start, code.length];
  };

  const coreSpan = pushPart(coreCode);
  const sliceSpans = {} as Record<RuntimeSliceName, [number, number]>;
  for (const name of RUNTIME_SLICE_NAMES) {
    parts.push('\n');
    offset += 1;
    sliceSpans[name] = pushPart(sliceCodes[name] ?? '');
  }
  const trailerSpan = pushPart(RUNTIME_BOOT_TRAILER);

  const header: RuntimeSliceIndexHeader = {
    v: 1,
    core: coreSpan,
    slices: sliceSpans,
    trailer: trailerSpan,
  };
  return `${RUNTIME_SLICE_INDEX_PREFIX}${JSON.stringify(header)}\n${parts.join('')}`;
}

/**
 * Parses an indexed runtime bundle into its core shell and per-feature slice code strings.
 * Gracefully falls back to monolithic mode for non-indexed legacy/test scripts.
 */
export function parseRuntimeBundle(raw: string): ParsedRuntimeBundle {
  if (!raw || !raw.startsWith(RUNTIME_SLICE_INDEX_PREFIX)) {
    return {
      indexed: false,
      core: raw || '',
      slices: {},
      trailer: '',
    };
  }
  const nlIdx = raw.indexOf('\n');
  if (nlIdx < 0) {
    return {
      indexed: false,
      core: raw,
      slices: {},
      trailer: '',
    };
  }
  try {
    const headerJson = raw.slice(RUNTIME_SLICE_INDEX_PREFIX.length, nlIdx);
    const header = JSON.parse(headerJson) as Partial<RuntimeSliceIndexHeader>;
    if (
      !header ||
      header.v !== 1 ||
      !Array.isArray(header.core) ||
      header.core.length !== 2 ||
      !header.slices ||
      typeof header.slices !== 'object'
    ) {
      return { indexed: false, core: raw, slices: {}, trailer: '' };
    }
    const body = raw.slice(nlIdx + 1);
    const extract = (span: unknown): string => {
      if (!Array.isArray(span) || span.length !== 2) return '';
      const start = Number(span[0]);
      const len = Number(span[1]);
      if (!Number.isInteger(start) || !Number.isInteger(len) || start < 0 || len < 0) return '';
      return body.slice(start, start + len);
    };
    const slices: Partial<Record<RuntimeSliceName, string>> = {};
    for (const name of RUNTIME_SLICE_NAMES) {
      const span = (header.slices as Record<string, unknown>)[name];
      if (span) {
        slices[name] = extract(span);
      }
    }
    return {
      indexed: true,
      core: extract(header.core),
      slices,
      trailer: extract(header.trailer) || RUNTIME_BOOT_TRAILER,
    };
  } catch {
    return { indexed: false, core: raw, slices: {}, trailer: '' };
  }
}

/**
 * Assembles only the core shell and requested feature slices for CDP injection.
 */
export function assembleRuntimeScript(
  parsed: ParsedRuntimeBundle,
  activeSlices: readonly RuntimeSliceName[]
): string {
  if (!parsed.indexed) {
    return parsed.core;
  }
  const chunks: string[] = [parsed.core];
  for (const name of activeSlices) {
    const code = parsed.slices[name];
    if (code) {
      chunks.push(code);
    }
  }
  if (parsed.trailer) {
    chunks.push(parsed.trailer);
  }
  return chunks.join('\n');
}
