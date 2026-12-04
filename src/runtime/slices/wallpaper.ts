import { mountWallpaper } from '../features/wallpaper.ts';
import '../shell-registry.ts';

globalThis.__AGT_SHELL__?.registerSlice('wallpaper', (ctx) =>
  mountWallpaper(ctx.config, {
    generation: ctx.generation,
    initialMedia: ctx.initialWallpaperMedia,
  })
);
