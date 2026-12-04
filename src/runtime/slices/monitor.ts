import { mountUsageMonitor } from '../features/monitor.ts';
import '../shell-registry.ts';

globalThis.__AGT_SHELL__?.registerSlice('monitor', (ctx) =>
  mountUsageMonitor(ctx.config, {
    generation: ctx.generation,
    onBeforeOpen: () => ctx.getHandle('perf')?.close(),
  })
);
