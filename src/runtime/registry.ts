import type { ThemeConfig } from '../shared/core/config.ts';
import type { I18nDict, TextTranslator } from '../shared/features/i18n.ts';
import type { RuntimeSliceName } from '../shared/core/slices.ts';
import type { WallpaperMeta } from '../shared/features/wallpaper.ts';
import type { AmbientHandle } from './features/ambient/index.ts';
import type { MonitorHandle } from './features/monitor/index.ts';
import type { AppPerfHandle } from './features/perf/index.ts';
import type { PetHandle } from './features/pet/index.ts';
import type { WallpaperHandle } from './features/wallpaper/index.ts';

export interface DisposableSliceHandle {
  dispose: () => void;
}

export interface I18nSliceHandle extends DisposableSliceHandle {
  translator: TextTranslator;
}

export interface RuntimeSliceHandleMap {
  i18n: I18nSliceHandle;
  wallpaper: WallpaperHandle;
  pet: PetHandle;
  ambient: AmbientHandle;
  'input-assist': DisposableSliceHandle;
  'folder-drop': DisposableSliceHandle;
  activity: DisposableSliceHandle;
  'turn-metrics': DisposableSliceHandle;
  home: DisposableSliceHandle;
  monitor: MonitorHandle;
  perf: AppPerfHandle;
  settings: DisposableSliceHandle;
}

export interface RuntimeSliceMountContext {
  config: ThemeConfig;
  generation: number;
  i18nOverrides?: I18nDict;
  initialWallpaperMedia: WallpaperMeta | null;
  getHandle: <K extends RuntimeSliceName>(name: K) => RuntimeSliceHandleMap[K] | null;
  getSidebarTiming: (cascadeId: string) => {
    runningStartMs: number | null;
    completedDurationMs: number | null;
  };
  onSliceChange: (listener: (name: RuntimeSliceName, mounted: boolean) => void) => () => void;
  setI18nTranslator: (translator: TextTranslator | null) => void;
}

export type RuntimeSliceFactory<K extends RuntimeSliceName = RuntimeSliceName> = (
  ctx: RuntimeSliceMountContext
) => RuntimeSliceHandleMap[K] | null;

export interface RuntimeShellApi {
  readonly generation: number;
  registerSlice<K extends RuntimeSliceName>(name: K, factory: RuntimeSliceFactory<K>): void;
  hasSlice(name: RuntimeSliceName): boolean;
  isSliceMounted(name: RuntimeSliceName): boolean;
  getSliceHandle<K extends RuntimeSliceName>(name: K): RuntimeSliceHandleMap[K] | null;
  getI18nTranslator(): TextTranslator | null;
  mountSlice(name: RuntimeSliceName, nextConfig?: ThemeConfig, wallpaperMedia?: WallpaperMeta | null): boolean;
  unmountSlice(name: RuntimeSliceName): void;
  syncSlices(nextConfig: ThemeConfig, wallpaperMedia?: WallpaperMeta | null): void;
  onSliceChange(listener: (name: RuntimeSliceName, mounted: boolean) => void): () => void;
  boot(): void;
}

declare global {
  var __AGT_SHELL__: RuntimeShellApi | undefined;
}
