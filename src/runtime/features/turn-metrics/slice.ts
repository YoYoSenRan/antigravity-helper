import { mountTurnMetrics } from './index.ts';

globalThis.__AGT_SHELL__?.registerSlice('turn-metrics', (ctx) => {
  const dispose = mountTurnMetrics(ctx.config, {
    generation: ctx.generation,
  });
  return { dispose };
});
