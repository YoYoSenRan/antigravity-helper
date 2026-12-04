import { mountAppPerf } from './index.ts';
import '../../registry.ts';

globalThis.__AGT_SHELL__?.registerSlice('perf', (ctx) =>
  mountAppPerf(ctx.config, {
    generation: ctx.generation,
    onBeforeOpen: () => ctx.getHandle('monitor')?.close(),
  })
);
