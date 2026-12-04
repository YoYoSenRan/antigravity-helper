import { mountPet } from './index.ts';
import '../../registry.ts';

globalThis.__AGT_SHELL__?.registerSlice('pet', (ctx) =>
  mountPet(ctx.config, { generation: ctx.generation })
);
