import { mountUsageMonitor } from './index.ts';
import '../../registry.ts';

globalThis.__AGT_SHELL__?.registerSlice('monitor', (ctx) =>
  mountUsageMonitor(ctx.config, {
    generation: ctx.generation,
    onBeforeOpen: () => ctx.getHandle('perf')?.close(),
  })
);
