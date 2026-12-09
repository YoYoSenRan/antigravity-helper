import { mountActivity } from './index.ts';

globalThis.__AGT_SHELL__?.registerSlice('activity', (ctx) => {
  const dispose = mountActivity(ctx.config, {
    generation: ctx.generation,
    getSidebarTiming: ctx.getSidebarTiming,
  });
  return { dispose };
});
