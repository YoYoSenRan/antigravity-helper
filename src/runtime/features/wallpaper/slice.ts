import { mountWallpaper } from './index.ts';
import '../../registry.ts';

globalThis.__AGT_SHELL__?.registerSlice('wallpaper', (ctx) =>
  mountWallpaper(ctx.config, {
    generation: ctx.generation,
    initialMedia: ctx.initialWallpaperMedia,
  })
);
