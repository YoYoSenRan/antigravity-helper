import { mountSettings } from './index.ts';
import '../../registry.ts';

globalThis.__AGT_SHELL__?.registerSlice('settings', (ctx) => {
  const dispose = mountSettings(ctx.config, {
    generation: ctx.generation,
    getWallpaper: () => ctx.getHandle('wallpaper'),
    getAmbient: () => ctx.getHandle('ambient'),
    getPet: () => ctx.getHandle('pet'),
    onSliceChange: ctx.onSliceChange,
  });
  return { dispose };
});
