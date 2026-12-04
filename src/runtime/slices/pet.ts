import { mountPet } from '../features/pet.ts';
import '../shell-registry.ts';

globalThis.__AGT_SHELL__?.registerSlice('pet', (ctx) =>
  mountPet(ctx.config, { generation: ctx.generation })
);
