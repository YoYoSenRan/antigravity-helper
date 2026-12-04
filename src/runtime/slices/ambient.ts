import { mountAmbient } from '../features/ambient.ts';
import '../shell-registry.ts';

globalThis.__AGT_SHELL__?.registerSlice('ambient', (ctx) =>
  mountAmbient(ctx.config, {
    generation: ctx.generation,
    getPet: () => ctx.getHandle('pet'),
  })
);
